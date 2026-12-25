import { randomBytes } from 'node:crypto';
import {
  ANNOTATION_COMMENT_MAX_CHARS,
  ANNOTATION_MAX_TARGETS,
  type AnnotationLabels,
  type AnnotationMode,
  type AnnotationOffReason,
  type AnnotationState,
  type AnnotationTheme,
  annotationRectSchema,
  type BrowserAnnotationAttachment,
  type BrowserControlMode,
  browserAnnotationAttachmentSchema,
  type ResolvedDomTarget,
  resolvedDomTargetSchema,
} from '@usagii/shared';
import { z } from 'zod';
import type { BrowserCdp, IsolatedWorld } from '../preview/isolated-world';
import { redactSensitiveText } from '../preview/trace-redaction';
import {
  ANNOTATION_OVERLAY_SOURCE,
  ANNOTATION_RESOLVER_SOURCE,
} from './annotation-bundle.generated';

export interface AnnotationPage {
  readonly host: BrowserCdp;
  readonly world: IsolatedWorld;
}

export interface AnnotationImage {
  readonly format: 'png' | 'jpeg';
  readonly data: string;
}

export interface StoredAnnotationImage {
  readonly digest: string;
}

/** What the controller needs from the service that owns the tab connections. */
export interface AnnotationPorts {
  /** Connects to the tab; rejects when it is not open. */
  page(tabId: string): Promise<AnnotationPage>;
  controlMode(tabId: string): BrowserControlMode;
  /** Viewport capture with filled credentials masked; rejects while one is shown elsewhere. */
  capture(
    tabId: string,
    page: AnnotationPage,
    format: 'png' | 'jpeg',
    quality?: number,
  ): Promise<string>;
  /** Removes secrets that were filled into the tab from page text. */
  scrub(tabId: string, text: string): string;
  /** The tab has no armed tool left. */
  idle(tabId: string): void;
  store(image: {
    readonly mediaType: 'image/png' | 'image/jpeg';
    readonly width: number;
    readonly height: number;
    readonly contentBase64: string;
  }): StoredAnnotationImage;
  onState(state: AnnotationState): void;
  onCreated(tabId: string, annotation: BrowserAnnotationAttachment): void;
}

export interface AnnotationRequest {
  readonly mode: AnnotationMode;
  readonly pinned: boolean;
  readonly theme: AnnotationTheme;
  readonly labels: AnnotationLabels;
}

interface ArmedTab {
  request: AnnotationRequest;
  editing: boolean;
  /** The overlay lives in the current document. */
  injected: boolean;
  /** An injection is currently in flight. */
  injecting: boolean;
  /** `Page.loadEventFired` arrived while an injection was in flight; retry if it does not succeed. */
  retryOnFinish: boolean;
}

/** Vision APIs reject single images above about 5 MB. */
const MAX_IMAGE_BASE64 = 4_500_000;
const RESOLVE_TIMEOUT_MS = 1500;

const commitSchema = z.object({
  type: z.literal('commit'),
  seq: z.int().positive(),
  mode: z.enum(['element', 'area', 'draw']),
  pinned: z.boolean(),
  comment: z.string().max(ANNOTATION_COMMENT_MAX_CHARS),
  url: z.string().max(8192),
  viewport: browserAnnotationAttachmentSchema.shape.viewport,
  region: annotationRectSchema,
  targets: z.array(resolvedDomTargetSchema).max(ANNOTATION_MAX_TARGETS),
});
const overlayMessageSchema = z.discriminatedUnion('type', [
  commitSchema,
  z.object({ type: z.literal('off') }),
  z.object({ type: z.literal('editing'), editing: z.boolean() }),
  z.object({ type: z.literal('pinned'), pinned: z.boolean() }),
  z.object({ type: z.literal('mode'), mode: z.enum(['element', 'area', 'draw']) }),
  z.object({ type: z.literal('palette'), x: z.number(), y: z.number() }),
]);
type Commit = z.infer<typeof commitSchema>;

/** The resolver ran in the page's own world, so its answer is untrusted. */
const resolvedSourceSchema = z.object({
  componentName: z.string().nullable(),
  componentStack: z.array(z.string()).max(5),
  sourceFile: z.string().nullable(),
  line: z.int().positive().nullable().catch(null),
  column: z.int().nonnegative().nullable().catch(null),
});

const isAgentHeld = (mode: BrowserControlMode): boolean =>
  mode === 'agent' || mode === 'credential_fill';

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(resolve, () => resolve(undefined)).finally(() => clearTimeout(timer));
  });
}

/** Dev servers report module URLs; only the path means anything to an agent. */
export function sourcePath(raw: string): string | undefined {
  const path = raw
    .replace(/^(?:webpack(?:-internal)?|https?|file|rsc|about):\/\/(?:\/?\([^)]*\)|[^/]*)\/?/i, '')
    .replace(/[?#].*$/, '')
    .replace(/^\/?@fs\//, '')
    .trim();
  return path ? path.slice(-512) : undefined;
}

export function pngSize(base64: string): { width: number; height: number } {
  const head = Buffer.from(base64.slice(0, 64), 'base64');
  if (head.length < 24 || head.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('not a png');
  }
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/**
 * @primitive AnnotationController
 * @invariants
 * - The overlay runs in the tab's CDP isolated world: page script cannot see, call or forge it. Only
 *   the source resolver runs in the page's world; its reply is validated, bounded and scrubbed.
 * - The page is never frozen. One annotation is one screenshot, taken after the comment bar has been
 *   hidden and with the highlight still drawn.
 * - A tool can be armed only while no agent holds the tab. An agent that takes the tab disarms it,
 *   except while the user is writing a note: `isEditing` makes the agent wait.
 * - A navigation drops an unfinished note; a pinned tool is armed again on the new page.
 * - An annotation is published only after its image is stored and the overlay confirmed the commit, so
 *   a note the overlay already reported as failed can never also arrive.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-annotation.test.ts`
 */
export class AnnotationController {
  readonly bindingName = `__usagii_note_${randomBytes(8).toString('hex')}`;
  private readonly tabs = new Map<string, ArmedTab>();
  /** Where the user last put the palette; kept for this run of the app, for every tab. */
  private palette: { readonly x: number; readonly y: number } | undefined;
  private readonly bound = new WeakSet<IsolatedWorld>();

  constructor(private readonly ports: AnnotationPorts) {}

  isArmed(tabId: string): boolean {
    return this.tabs.has(tabId);
  }

  isEditing(tabId: string): boolean {
    return this.tabs.get(tabId)?.editing ?? false;
  }

  async set(tabId: string, request: AnnotationRequest): Promise<AnnotationState> {
    if (request.mode === 'off') return this.turnOff(tabId, 'user');
    const mode = this.ports.controlMode(tabId);
    if (isAgentHeld(mode)) {
      return this.turnOff(
        tabId,
        mode === 'credential_fill' ? 'credential_prompt' : 'agent_in_control',
      );
    }
    const armed: ArmedTab = {
      request,
      editing: false,
      injected: false,
      injecting: false,
      retryOnFinish: false,
    };
    this.tabs.set(tabId, armed);
    try {
      if (!(await this.inject(tabId, armed))) return this.turnOff(tabId, 'failed');
    } catch {
      // A newer request, navigation or takeover already decided what happens next.
      if (this.tabs.get(tabId) !== armed) return this.state(tabId);
      return this.turnOff(tabId, 'tab_unavailable');
    }
    const state = this.state(tabId);
    this.ports.onState(state);
    return state;
  }

  /** An agent or a credential prompt now holds the tab. */
  onAgentControl(tabId: string, mode: BrowserControlMode): void {
    if (!this.tabs.has(tabId) || !isAgentHeld(mode)) return;
    this.turnOff(tabId, mode === 'credential_fill' ? 'credential_prompt' : 'agent_in_control');
  }

  onNavigated(tabId: string): void {
    const armed = this.tabs.get(tabId);
    if (!armed) return;
    if (armed.request.pinned) {
      const next: ArmedTab = {
        request: armed.request,
        editing: false,
        injected: false,
        injecting: false,
        retryOnFinish: false,
      };
      this.tabs.set(tabId, next);
      void this.inject(tabId, next).catch(() => undefined);
    } else {
      armed.editing = false;
      armed.injected = false;
      this.turnOff(tabId, 'navigated');
    }
  }

  /** Second chance for a page whose document was not ready right after the navigation. */
  onLoaded(tabId: string): void {
    const armed = this.tabs.get(tabId);
    if (!armed || armed.injected) return;
    if (armed.injecting) {
      armed.retryOnFinish = true;
      return;
    }
    this.retryInject(tabId, armed);
  }

  private retryInject(tabId: string, armed: ArmedTab): void {
    void this.inject(tabId, armed)
      .catch(() => false)
      .then((ok) => {
        if (!ok && !armed.injecting && !armed.retryOnFinish && this.tabs.get(tabId) === armed) {
          this.turnOff(tabId, 'failed');
        }
      });
  }

  onTabClosed(tabId: string): void {
    if (this.tabs.has(tabId)) this.turnOff(tabId, 'tab_closed');
  }

  /** The connection dropped: whatever was on the page can no longer talk to us. */
  onDisconnected(tabId: string): void {
    if (this.tabs.has(tabId)) this.turnOff(tabId, 'tab_unavailable');
  }

  onBinding(tabId: string, payload: unknown): void {
    const armed = this.tabs.get(tabId);
    if (!armed || typeof payload !== 'string') return;
    let raw: unknown;
    try {
      raw = JSON.parse(payload);
    } catch {
      return;
    }
    const parsed = overlayMessageSchema.safeParse(raw);
    if (!parsed.success) {
      const seq = (raw as { seq?: unknown } | null)?.seq;
      if (Number.isSafeInteger(seq)) void this.finish(tabId, seq as number, false);
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case 'off':
        this.turnOff(tabId, 'user');
        return;
      case 'editing':
        armed.editing = message.editing;
        return;
      case 'pinned':
        armed.request = { ...armed.request, pinned: message.pinned };
        this.ports.onState(this.state(tabId));
        return;
      case 'mode':
        armed.request = { ...armed.request, mode: message.mode };
        this.ports.onState(this.state(tabId));
        return;
      case 'palette':
        this.palette = { x: message.x, y: message.y };
        return;
      case 'commit':
        void this.commit(tabId, armed, message);
    }
  }

  private state(tabId: string, reason?: AnnotationOffReason): AnnotationState {
    const request = this.tabs.get(tabId)?.request;
    if (request) return { tabId, mode: request.mode, pinned: request.pinned };
    return { tabId, mode: 'off', pinned: false, ...(reason ? { reason } : {}) };
  }

  private turnOff(tabId: string, reason: AnnotationOffReason): AnnotationState {
    const armed = this.tabs.delete(tabId);
    const state = this.state(tabId, reason);
    if (armed) {
      // `committed` was confirmed by the overlay first, so removing it here loses nothing.
      if (reason === 'tab_closed' || reason === 'tab_unavailable') this.ports.idle(tabId);
      else {
        void this.run(tabId, 'globalThis.__usagiiAnnotate?.disarm()')
          .catch(() => undefined)
          .then(() => {
            if (!this.tabs.has(tabId)) this.ports.idle(tabId);
          });
      }
    }
    this.ports.onState(state);
    return state;
  }

  private async run<T>(tabId: string, expression: string): Promise<T | undefined> {
    const page = await this.ports.page(tabId);
    const [main] = await page.world.frames(page.host);
    if (!main) return undefined;
    return page.world.evaluate<T>(page.host, main.frameId, expression);
  }

  private async inject(tabId: string, armed: ArmedTab): Promise<boolean> {
    armed.injecting = true;
    try {
      const { world } = await this.ports.page(tabId);
      if (!this.bound.has(world)) {
        await world.addBinding(this.bindingName);
        this.bound.add(world);
      }
      if (this.tabs.get(tabId) !== armed) throw new Error('superseded');
      const { mode, pinned, theme, labels } = armed.request;
      const config = {
        binding: this.bindingName,
        mode,
        pinned,
        ...(this.palette ? { palette: this.palette } : {}),
        theme,
        labels,
        maxComment: ANNOTATION_COMMENT_MAX_CHARS,
      };
      const ok = await this.run<boolean>(
        tabId,
        `${ANNOTATION_OVERLAY_SOURCE};globalThis.__usagiiAnnotate.arm(${JSON.stringify(config)})`,
      );
      if (this.tabs.get(tabId) !== armed) {
        // Turned off, or replaced, while the script was on its way.
        if (!this.tabs.has(tabId)) {
          await this.run(tabId, 'globalThis.__usagiiAnnotate?.disarm()').catch(() => undefined);
        }
        throw new Error('superseded');
      }
      armed.injected = ok === true;
      return armed.injected;
    } finally {
      armed.injecting = false;
      if (armed.retryOnFinish) {
        armed.retryOnFinish = false;
        if (!armed.injected && this.tabs.get(tabId) === armed) {
          queueMicrotask(() => {
            if (!armed.injected && !armed.injecting && this.tabs.get(tabId) === armed) {
              this.retryInject(tabId, armed);
            }
          });
        }
      }
    }
  }

  /** True when the overlay still had this commit open. */
  private async finish(tabId: string, seq: number, ok: boolean): Promise<boolean> {
    const done = await this.run<boolean>(
      tabId,
      `globalThis.__usagiiAnnotate?.finish(${seq},${ok})??false`,
    ).catch(() => false);
    return done === true;
  }

  private async commit(tabId: string, armed: ArmedTab, commit: Commit): Promise<void> {
    let annotation: BrowserAnnotationAttachment;
    try {
      if (isAgentHeld(this.ports.controlMode(tabId))) throw new Error('agent holds the tab');
      const page = await this.ports.page(tabId);
      const [screenshot, targets] = await Promise.all([
        this.capture(tabId, page),
        this.resolveTargets(tabId, page, commit.targets),
      ]);
      annotation = browserAnnotationAttachmentSchema.parse({
        id: `ann-${randomBytes(8).toString('hex')}`,
        kind: 'browser_annotation',
        mode: commit.mode,
        url: this.clean(tabId, commit.url).slice(0, 2048),
        viewport: commit.viewport,
        region: commit.region,
        comment: commit.comment,
        screenshot,
        targets,
        createdAt: Date.now(),
      } satisfies BrowserAnnotationAttachment);
    } catch {
      await this.finish(tabId, commit.seq, false);
      return;
    }
    if (this.tabs.get(tabId) !== armed || !(await this.finish(tabId, commit.seq, true))) return;
    this.ports.onCreated(tabId, annotation);
    if (this.tabs.get(tabId) === armed && !armed.request.pinned) this.turnOff(tabId, 'committed');
  }

  private async capture(
    tabId: string,
    page: AnnotationPage,
  ): Promise<BrowserAnnotationAttachment['screenshot']> {
    let mediaType: 'image/png' | 'image/jpeg' = 'image/png';
    let data = await this.ports.capture(tabId, page, 'png');
    const size = pngSize(data);
    for (const quality of [85, 50]) {
      if (data.length <= MAX_IMAGE_BASE64) break;
      mediaType = 'image/jpeg';
      data = await this.ports.capture(tabId, page, 'jpeg', quality);
    }
    if (data.length > MAX_IMAGE_BASE64) throw new Error('screenshot too large');
    const { digest } = this.ports.store({ mediaType, ...size, contentBase64: data });
    return { digest, mediaType, ...size };
  }

  private clean(tabId: string, text: string): string {
    return redactSensitiveText(this.ports.scrub(tabId, text));
  }

  private async resolveTargets(
    tabId: string,
    page: AnnotationPage,
    targets: readonly ResolvedDomTarget[],
  ): Promise<ResolvedDomTarget[]> {
    const text = (value: string | null | undefined, max: number): string | undefined =>
      value ? this.clean(tabId, value).trim().slice(0, max) || undefined : undefined;
    return Promise.all(
      targets.map(async (target, index) => {
        const reply = await within(this.resolveSource(page, index), RESOLVE_TIMEOUT_MS + 500);
        const parsed = resolvedSourceSchema.safeParse(reply);
        const found = parsed.success ? parsed.data : undefined;
        const stack = (found?.componentStack ?? [])
          .map((name) => text(name, 128))
          .filter((name) => name !== undefined);
        const file = text(found?.sourceFile && sourcePath(found.sourceFile), 512);
        const name = text(found?.componentName, 128);
        const snippet = text(target.textSnippet, 160);
        const { textSnippet: _raw, ...rest } = target;
        return {
          ...rest,
          selector: text(target.selector, 512) ?? target.tag,
          ...(snippet ? { textSnippet: snippet } : {}),
          ...(name ? { componentName: name } : {}),
          ...(stack.length > 0 ? { componentStack: stack } : {}),
          ...(file ? { sourceFile: file } : {}),
          ...(file && found?.line ? { line: found.line } : {}),
          ...(file && found?.line && found.column !== null ? { column: found.column } : {}),
        };
      }),
    );
  }

  /** Framework data lives on page objects, so the node is handed to the page's own world. */
  private async resolveSource({ host, world }: AnnotationPage, index: number): Promise<unknown> {
    const [main] = await world.frames(host);
    if (!main) return undefined;
    const held: string[] = [];
    try {
      const isolated = await world.evaluateHandle(
        host,
        main.frameId,
        `globalThis.__usagiiAnnotate?.node(${index})`,
      );
      if (!isolated) return undefined;
      held.push(isolated);
      const { node } = await host.callCdp<{ node: { backendNodeId: number } }>('DOM.describeNode', {
        objectId: isolated,
      });
      const { object } = await host.callCdp<{ object?: { objectId?: string } }>('DOM.resolveNode', {
        backendNodeId: node.backendNodeId,
      });
      if (!object?.objectId) return undefined;
      held.push(object.objectId);
      const reply = await host.callCdp<{ result?: { value?: unknown } }>('Runtime.callFunctionOn', {
        functionDeclaration: ANNOTATION_RESOLVER_SOURCE,
        objectId: object.objectId,
        arguments: [{ value: RESOLVE_TIMEOUT_MS }],
        returnByValue: true,
        awaitPromise: true,
      });
      return reply.result?.value;
    } finally {
      for (const objectId of held) {
        void host.callCdp('Runtime.releaseObject', { objectId }).catch(() => undefined);
      }
    }
  }
}
