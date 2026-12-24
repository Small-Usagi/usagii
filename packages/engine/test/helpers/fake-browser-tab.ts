import { compileFunction } from 'node:vm';
import type { DeviceSnapshot, DeviceState } from '@usagii/shared';
import type {
  BrowserAgentCaller,
  BrowserHostSession,
} from '../../src/preview/browser-agent-service';

/** Element stand-in: just the DOM surface the isolated-world functions touch. */
export class FakeElement {
  isConnected = true;
  readOnly = false;
  disabled = false;
  opacity = '1';
  topmost: FakeElement | null = null;
  readonly events: string[] = [];
  readonly children: unknown[] = [];
  private current = '';
  /** Models a controlled input that restores its value unless it has focus. */
  rejectsUnfocusedWrites = false;
  focused = false;
  parentElement = null;
  assignedSlot = null;
  shadowRoot = null;
  parentNode = null;
  labels = [];
  ownerDocument: unknown;

  constructor(
    readonly tagName: string,
    readonly type: string,
    readonly role: string,
    readonly name: string,
    public rect = { left: 10, top: 10, width: 100, height: 30 },
  ) {}

  get value(): string {
    return this.current;
  }
  set value(next: string) {
    this.current = this.rejectsUnfocusedWrites && !this.focused && next !== '' ? '' : next;
  }
  getAttribute(name: string): string | null {
    if (name === 'aria-label') return this.name;
    return name === 'role' ? this.role : null;
  }
  matches(): boolean {
    return this.disabled;
  }
  getRootNode(): unknown {
    return { host: null, activeElement: this.focused ? this : null };
  }
  getBoundingClientRect() {
    const { left, top, width, height } = this.rect;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  getClientRects() {
    return [this.getBoundingClientRect()];
  }
  scrollIntoView(): void {}
  contains(node: unknown): boolean {
    return node === this;
  }
  focus(): void {
    this.focused = true;
  }
  select(): void {}
  dispatchEvent(event: { type: string }): void {
    this.events.push(event.type);
  }
}

export const ORIGIN = 'https://app.example';
export const SECRET = 'p@ss wörd/1';

/** One fake tab: answers the CDP calls the service makes and runs the real page functions. */
export class FakeTab {
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  readonly controls: string[] = [];
  readonly boxes: string[] = [];
  readonly prompts: unknown[] = [];
  readonly nodes = new Map<number, FakeElement>();
  texts: string[] = [];
  origin = ORIGIN;
  url = `${ORIGIN}/login`;
  down = false;
  /** Runs before a call is answered; throw to fail it. */
  before: (method: string) => void | Promise<void> = () => undefined;
  onPrompt: (ref: string) => Promise<'staged' | 'canceled' | 'failed'> = async () => 'canceled';
  /** Decides what a point hits; default is the element under test. */
  hit: (x: number, y: number) => FakeElement | null = () => null;
  /** Live device as the Rust store keeps it, and every write that got through. */
  device: DeviceState | null = null;
  revision = 0;
  scale = 1;
  readonly deviceWrites: (DeviceState | null)[] = [];
  /** Runs before a device write is judged. */
  beforeDevice: () => void | Promise<void> = () => undefined;
  private readonly handlers = new Set<
    (event: { method: string; params: Record<string, unknown> }) => void
  >();

  add(id: number, element: FakeElement): FakeElement {
    this.nodes.set(id, element);
    return element;
  }

  emit(method: string, params: Record<string, unknown> = {}): void {
    for (const handler of [...this.handlers]) handler({ method, params });
  }

  navigate(url: string): void {
    this.url = url;
    this.origin = new URL(url).origin;
    this.emit('Page.frameNavigated', { frame: { id: 'main', url } });
  }

  /** The user picks a device in the toolbar. */
  pickDevice(device: DeviceState | null): void {
    this.device = device;
    this.revision += 1;
    this.emit('Usagii.deviceChanged');
  }

  private snapshot(accepted: boolean): DeviceSnapshot {
    const { device, revision, scale: effectiveScale } = this;
    return { device, revision, effectiveScale, accepted };
  }

  readonly host = {
    getDevice: async () => this.snapshot(true),
    setDevice: async (device: DeviceState | null, expected?: number) => {
      await this.beforeDevice();
      if (/^(human_takeover|credential_fill)/.test(this.controls.at(-1) ?? '')) {
        throw new Error('automation_blocked');
      }
      if (expected !== undefined && expected !== this.revision) return this.snapshot(false);
      this.device = device;
      this.revision += 1;
      this.deviceWrites.push(device);
      return this.snapshot(true);
    },
    attach: async () => {
      if (this.down) throw new Error('pipe closed');
      return { targetId: 't', sessionHandle: 's', isolationVerdict: 'proven' as const };
    },
    close: async () => undefined,
    onClose: () => () => undefined,
    onEvent: (handler: (event: { method: string; params: Record<string, unknown> }) => void) => {
      this.handlers.add(handler);
      return () => {
        this.handlers.delete(handler);
      };
    },
    setControl: async (mode: string, loopback: readonly string[]) => {
      this.controls.push([mode, ...loopback].join(' '));
    },
    promptCredential: async (request: { credentialRef: string }) => {
      this.prompts.push(request);
      return this.onPrompt(request.credentialRef);
    },
    callCdp: async (method: string, params: Record<string, unknown> = {}) => {
      this.calls.push({ method, params });
      await this.before(method);
      return this.answer(method, params);
    },
  } as unknown as BrowserHostSession;

  private answer(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main', url: this.url, securityOrigin: this.origin } } };
      case 'Page.createIsolatedWorld':
        return { executionContextId: 1 };
      case 'Page.navigate':
        this.navigate(String(params.url));
        return {};
      case 'Page.captureScreenshot':
        return { data: 'aW1n' };
      case 'Page.getLayoutMetrics':
        return { cssContentSize: { width: 800, height: 99_999 } };
      case 'Accessibility.getFullAXTree':
        return {
          nodes: [
            ...[...this.nodes].map(([id, el]) => ({
              nodeId: String(id),
              backendDOMNodeId: id,
              role: { value: el.role },
              name: { value: el.name },
              value: { value: el.value },
            })),
            ...this.texts.map((text, i) => ({
              nodeId: `t${i}`,
              backendDOMNodeId: 900 + i,
              role: { value: 'StaticText' },
              name: { value: text },
            })),
          ],
        };
      case 'DOM.resolveNode': {
        const id = Number(params.backendNodeId);
        if (!this.nodes.has(id)) throw new Error('no node');
        return { object: { objectId: String(id) } };
      }
      case 'Runtime.callFunctionOn':
        return this.run(params);
      case 'Runtime.evaluate':
        if (String(params.expression).includes('__usagiiOverlay')) this.boxes.length = 0;
        return { result: {} };
      case 'Input.insertText':
        for (const el of this.nodes.values()) if (el.focused) el.value = String(params.text);
        return {};
      default:
        return {};
    }
  }

  private async run(params: Record<string, unknown>): Promise<unknown> {
    const element = this.nodes.get(Number(params.objectId)) as FakeElement;
    const source = String(params.functionDeclaration);
    const args = (params.arguments as { value: unknown }[]).map(({ value }) => value);
    if (source.includes('__usagiiOverlay')) {
      this.boxes.push(`${element.name}:${String(args[0])}`);
      return { result: {} };
    }
    const at = (x: number, y: number) => this.hit(x, y) ?? element;
    const document = {
      elementFromPoint: at,
      elementsFromPoint: (x: number, y: number) => [at(x, y)],
    };
    element.ownerDocument = document;
    const window: Record<string, unknown> = {
      location: { origin: this.origin },
      innerWidth: 800,
      innerHeight: 600,
      HTMLInputElement: FakeElement,
      HTMLTextAreaElement: FakeElement,
      getComputedStyle: (el: FakeElement) => ({
        display: 'block',
        visibility: 'visible',
        pointerEvents: 'auto',
        opacity: el.opacity,
      }),
    };
    window.top = window;
    class FakeEvent {
      constructor(readonly type: string) {}
    }
    // The engine sends its page functions as source; run that text against the fake page.
    const fn = compileFunction(`return (${source})`, ['window', 'document', 'Event', 'InputEvent']);
    const value = await fn(window, document, FakeEvent, FakeEvent).apply(element, args);
    return { result: { value } };
  }
}

export const caller = (overrides: Partial<BrowserAgentCaller> = {}): BrowserAgentCaller => ({
  sessionId: 'thread-1',
  turnId: 'turn-1',
  ownerLabel: 'claude-code',
  worktreePath: '/repo',
  readOnly: false,
  isSubagent: false,
  ...overrides,
});

export function openTab(
  service: {
    handleHostTab(frame: {
      state: 'opened';
      tabId: string;
      openedUrl: string;
      pipeName: string;
      attachNonce: string;
    }): boolean;
  },
  tabId: string,
  openedUrl = `${ORIGIN}/login`,
): void {
  service.handleHostTab({
    state: 'opened',
    tabId,
    openedUrl,
    pipeName: `pipe-${tabId}`,
    attachNonce: `nonce-${tabId}`,
  });
}

/** Ref of a named element in snapshot text. */
export function refFor(text: string, name: string): string {
  const line = text.split('\n').find((l) => l.includes(`"${name}"`) && l.includes('@e'));
  return /@e\d+/.exec(line ?? '')?.[0] ?? '@e0';
}
