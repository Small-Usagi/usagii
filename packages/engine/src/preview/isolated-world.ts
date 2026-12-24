import { randomBytes } from 'node:crypto';
import { BrokerClientError } from './broker-client';
import { BrowserControlError } from './control-lease';
import { installHumanInputListener } from './page-functions';

function isStaleNodeError(error: unknown): boolean {
  if (error instanceof BrowserControlError) return false;
  if (error instanceof BrokerClientError && error.code !== 'cdp_failed') return false;
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError') return false;
  return /no node|no frame|could not find node|cannot find context|execution context was destroyed|frame.*not found/i.test(
    error.message,
  );
}

/** Minimal CDP port; `BrokerClient` satisfies it. */
export interface BrowserCdp {
  callCdp<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
}

export interface PageFrame {
  readonly frameId: string;
  readonly parentId?: string;
  readonly origin: string;
  readonly url: string;
}

interface FrameTree {
  readonly frame: {
    readonly id: string;
    readonly parentId?: string;
    readonly url: string;
    readonly securityOrigin?: string;
  };
  readonly childFrames?: readonly FrameTree[];
}

export interface NodeAddress {
  readonly frameId: string;
  readonly backendNodeId: number;
}

const WORLD_NAME = 'usagii-agent';

/**
 * @primitive IsolatedWorld
 * @invariants
 * - Every page-side helper runs in a dedicated CDP isolated world: page script cannot see, replace or
 *   call it, and the human-input binding exists only there.
 * - A node is addressed by `(frameId, backendNodeId)` and resolved in that frame's current document
 *   on every call, so a navigated or replaced node fails instead of matching another one.
 * - `agentKeyDispatchDepth` and the pointer depth are separate, live in the page's isolated world,
 *   and are raised only while the engine dispatches that kind of input.
 * - Frames in another renderer process are not in this session's frame tree and are not reachable.
 * @consumers `BrowserAgentService`, `AnnotationController`, `credential-fill.ts`
 */
export class IsolatedWorld {
  private scriptId: string | undefined;

  /**
   * `bindingName` must stay the same for every connection to one tab: the listener a page already
   * carries reports through the name it was installed with.
   */
  constructor(
    private readonly session: BrowserCdp,
    readonly bindingName: string = IsolatedWorld.newBindingName(),
  ) {}

  static newBindingName(): string {
    return `__usagii_${randomBytes(8).toString('hex')}`;
  }

  /** Installs the human-input listener in the current document and in every later one. */
  async install(): Promise<void> {
    await this.session.callCdp('Page.enable');
    await this.session.callCdp('Runtime.enable');
    await this.addBinding(this.bindingName);
    const source = `(${installHumanInputListener.toString()})(${JSON.stringify(this.bindingName)})`;
    const { identifier } = await this.session.callCdp<{ identifier?: string }>(
      'Page.addScriptToEvaluateOnNewDocument',
      { source, worldName: WORLD_NAME },
    );
    this.scriptId = identifier;
    for (const frame of await this.frames(this.session)) {
      await this.evaluate(this.session, frame.frameId, source).catch(() => undefined);
    }
  }

  /** Keeps the per-document script from piling up when the same tab is connected again later. */
  async uninstall(): Promise<void> {
    if (this.scriptId === undefined) return;
    await this.session.callCdp('Page.removeScriptToEvaluateOnNewDocument', {
      identifier: this.scriptId,
    });
    this.scriptId = undefined;
  }

  /** Exposes one more engine callback, to this world only. */
  async addBinding(name: string): Promise<void> {
    await this.session.callCdp('Runtime.addBinding', { name, executionContextName: WORLD_NAME });
  }

  async frames(cdp: BrowserCdp): Promise<readonly PageFrame[]> {
    const { frameTree } = await cdp.callCdp<{ frameTree: FrameTree }>('Page.getFrameTree');
    const frames: PageFrame[] = [];
    const walk = (tree: FrameTree): void => {
      const { id, parentId, url, securityOrigin } = tree.frame;
      frames.push({
        frameId: id,
        ...(parentId !== undefined ? { parentId } : {}),
        url,
        origin: securityOrigin ?? 'null',
      });
      for (const child of tree.childFrames ?? []) walk(child);
    };
    walk(frameTree);
    return frames;
  }

  async evaluate<T>(cdp: BrowserCdp, frameId: string, expression: string): Promise<T | undefined> {
    const reply = await cdp.callCdp<{ result?: { value?: T } }>('Runtime.evaluate', {
      expression,
      contextId: await this.contextFor(cdp, frameId),
      returnByValue: true,
    });
    return reply.result?.value;
  }

  /** Like `evaluate`, but keeps the object in the page; the caller releases it. */
  async evaluateHandle(
    cdp: BrowserCdp,
    frameId: string,
    expression: string,
  ): Promise<string | undefined> {
    const reply = await cdp.callCdp<{ result?: { objectId?: string } }>('Runtime.evaluate', {
      expression,
      contextId: await this.contextFor(cdp, frameId),
    });
    return reply.result?.objectId;
  }

  /** Calls a self-contained page function with the addressed element as `this`. */
  async callOn<A extends readonly unknown[], R>(
    cdp: BrowserCdp,
    node: NodeAddress,
    fn: (this: Element, ...args: A) => R,
    ...args: A
  ): Promise<Awaited<R>> {
    let objectId: string | undefined;
    try {
      const contextId = await this.contextFor(cdp, node.frameId);
      const reply = await cdp.callCdp<{ object?: { objectId?: string } }>('DOM.resolveNode', {
        backendNodeId: node.backendNodeId,
        executionContextId: contextId,
      });
      objectId = reply.object?.objectId;
    } catch (error) {
      if (!isStaleNodeError(error)) throw error;
    }
    if (objectId === undefined) {
      throw new BrowserControlError('STALE_REF', 'That element is no longer on the page.');
    }
    try {
      const reply = await cdp.callCdp<{
        result?: { value?: Awaited<R> };
        exceptionDetails?: unknown;
      }>('Runtime.callFunctionOn', {
        functionDeclaration: fn.toString(),
        objectId,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
      });
      if (reply.exceptionDetails !== undefined) {
        // Never forward the page's exception: it may quote field values.
        throw new BrowserControlError('ELEMENT_NOT_ACTIONABLE', 'The page rejected that action.');
      }
      return reply.result?.value as Awaited<R>;
    } finally {
      void this.session.callCdp('Runtime.releaseObject', { objectId }).catch(() => undefined);
    }
  }

  /** Runs one engine input dispatch with the matching listener suppressed in every frame. */
  async dispatching<T>(cdp: BrowserCdp, kind: 'pointer' | 'key', fn: () => Promise<T>): Promise<T> {
    const field = kind === 'key' ? 'keyDepth' : 'pointerDepth';
    const frames = await this.frames(cdp);
    const shift = (delta: 1 | -1): Promise<unknown> =>
      Promise.all(
        frames.map((frame) =>
          // Through the raw session: the depth must drop again even after a takeover abort.
          this.evaluate(
            this.session,
            frame.frameId,
            `globalThis.__usagiiInput && (__usagiiInput.${field} = Math.max(0, __usagiiInput.${field} + (${delta})))`,
          ).catch(() => undefined),
        ),
      );
    await shift(1);
    try {
      return await fn();
    } finally {
      await shift(-1);
    }
  }

  private async contextFor(cdp: BrowserCdp, frameId: string): Promise<number> {
    const { executionContextId } = await cdp.callCdp<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId, worldName: WORLD_NAME },
    );
    return executionContextId;
  }
}
