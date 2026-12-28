import { describe, expect, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import type { BrowserMenuEntry, BrowserMenuEvent, BrowserMenuTheme } from '@usagii/shared';
import {
  BrowserMenuOverlayController,
  buildTier1MenuMountExpression,
  URA_CHROME_OVERLAY_WORLD,
  URA_OVERLAY_EMIT_BINDING,
} from '../src/browser/menu-overlay';
import type { BrowserCdp } from '../src/preview/isolated-world';

const SAMPLE_THEME: BrowserMenuTheme = {
  bg: 'rgba(28, 27, 30, 0.85)',
  border: 'rgba(255, 255, 255, 0.14)',
  fgPrimary: '#f4f2ee',
  fgMuted: '#ada79e',
  elementFillHover: 'rgba(255, 255, 255, 0.08)',
  elementFillSelected: 'rgba(255, 255, 255, 0.14)',
  accentSolid: '#e5a31a',
  accentSubtle: 'rgba(229, 163, 26, 0.16)',
  focusRing: '#e5a31a',
  fontFamily: 'Inter, system-ui, sans-serif',
  codeFontFamily: 'JetBrains Mono, monospace',
  colorScheme: 'dark',
  reducedMotion: false,
};

const SAMPLE_ITEMS: readonly BrowserMenuEntry[] = [
  { kind: 'item', id: 'openExternal', label: 'Open in browser' },
  { kind: 'separator' },
  { kind: 'item', id: 'devtools', label: 'DevTools', shortcut: 'F12' },
  { kind: 'item', id: 'disabledItem', label: 'Disabled', disabled: true },
  { kind: 'radio', id: 'device:mobile', label: 'Mobile', checked: true },
];

function createMockCdp() {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const cdp: BrowserCdp = {
    async callCdp<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ method, params });
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'frame-main' } } } as T;
      }
      if (method === 'Page.createIsolatedWorld') {
        return { executionContextId: 42 } as T;
      }
      if (method === 'Runtime.evaluate') {
        return { result: { value: { ok: true } } } as T;
      }
      return {} as T;
    },
  };
  return { cdp, calls };
}

describe('BrowserMenuOverlayController (Tier 1)', () => {
  test('uses dedicated ura_chrome_overlay world, __ura_overlay_emit binding, popover="manual", and closed Shadow DOM', async () => {
    const { cdp, calls } = createMockCdp();
    const events: BrowserMenuEvent[] = [];
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      onEvent: (ev) => events.push(ev),
    });

    const res = await controller.open({
      tabId: 'preview-1',
      menuToken: 1,
      anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 400 },
      items: SAMPLE_ITEMS,
      theme: SAMPLE_THEME,
      ariaLabel: 'More options',
    });

    expect(res).toEqual({ ok: true });
    expect(controller.isOpen('preview-1')).toBe(true);

    const addBinding = calls.find((c) => c.method === 'Runtime.addBinding');
    expect(addBinding?.params).toEqual({
      name: URA_OVERLAY_EMIT_BINDING,
      executionContextName: URA_CHROME_OVERLAY_WORLD,
    });

    const createWorld = calls.find((c) => c.method === 'Page.createIsolatedWorld');
    expect(createWorld?.params).toEqual({
      frameId: 'frame-main',
      worldName: URA_CHROME_OVERLAY_WORLD,
      grantUniveralAccess: false,
    });

    const expr = buildTier1MenuMountExpression({
      bindingName: URA_OVERLAY_EMIT_BINDING,
      menuToken: 1,
      anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 400 },
      items: SAMPLE_ITEMS,
      theme: SAMPLE_THEME,
      ariaLabel: 'More options',
      initialFocus: 'first',
    });
    expect(expr).toContain("attachShadow({ mode: 'closed' })");
    expect(expr).toContain("setAttribute('popover', 'manual')");
    expect(expr).toContain('menu.showPopover()');
    expect(expr).toContain('shadow.adoptedStyleSheets = [sheet]');
    expect(expr).toContain('backdrop-filter: blur(22px) saturate(155%)');
  });

  test('validates menuToken and exact item-ID allowlist (rejects forged, stale, or disabled IDs)', async () => {
    const { cdp } = createMockCdp();
    const events: BrowserMenuEvent[] = [];
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      onEvent: (ev) => events.push(ev),
    });

    await controller.open({
      tabId: 'preview-1',
      menuToken: 7,
      anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 400 },
      items: SAMPLE_ITEMS,
      theme: SAMPLE_THEME,
      ariaLabel: 'More options',
    });

    // Wrong menuToken -> rejected.
    expect(
      controller.onBinding(
        'preview-1',
        JSON.stringify({ menuToken: 6, kind: 'select', itemId: 'devtools' }),
      ),
    ).toBe(false);
    // Forged itemId not in allowlist -> rejected.
    expect(
      controller.onBinding(
        'preview-1',
        JSON.stringify({ menuToken: 7, kind: 'select', itemId: 'evilAction' }),
      ),
    ).toBe(false);
    // Disabled item -> rejected.
    expect(
      controller.onBinding(
        'preview-1',
        JSON.stringify({ menuToken: 7, kind: 'select', itemId: 'disabledItem' }),
      ),
    ).toBe(false);
    expect(events).toHaveLength(0);

    // Allowlisted item with current menuToken -> accepted!
    expect(
      controller.onBinding(
        'preview-1',
        JSON.stringify({ menuToken: 7, kind: 'select', itemId: 'devtools', restoreFocus: true }),
      ),
    ).toBe(true);
    expect(events).toEqual([
      { tabId: 'preview-1', menuToken: 7, kind: 'select', itemId: 'devtools', restoreFocus: true },
    ]);
    expect(controller.isOpen('preview-1')).toBe(false);
  });

  test('auto-dismisses immediately on Page.frameNavigated and prevents stale token races', async () => {
    const { cdp } = createMockCdp();
    const events: BrowserMenuEvent[] = [];
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      onEvent: (ev) => events.push(ev),
    });

    await controller.open({
      tabId: 'preview-1',
      menuToken: 10,
      anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 400 },
      items: SAMPLE_ITEMS,
      theme: SAMPLE_THEME,
      ariaLabel: 'More options',
    });

    controller.onNavigated('preview-1');
    expect(controller.isOpen('preview-1')).toBe(false);
    expect(events).toEqual([
      {
        tabId: 'preview-1',
        menuToken: 10,
        kind: 'dismiss',
        reason: 'navigated',
        restoreFocus: false,
      },
    ]);

    // Late binding from superseded token 10 is ignored.
    expect(
      controller.onBinding(
        'preview-1',
        JSON.stringify({ menuToken: 10, kind: 'select', itemId: 'devtools' }),
      ),
    ).toBe(false);
  });

  const openInput = (menuToken: number) => ({
    tabId: 'preview-1',
    menuToken,
    anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 400 },
    items: SAMPLE_ITEMS,
    theme: SAMPLE_THEME,
    ariaLabel: 'More options',
  });
  const evaluated = (calls: ReturnType<typeof createMockCdp>['calls']) =>
    calls
      .filter((call) => call.method === 'Runtime.evaluate')
      .map((call) => (String(call.params?.expression).includes('showPopover') ? 'mount' : 'close'));

  test('a close sent right after an open runs after it, so no menu is left in the page', async () => {
    const { cdp, calls } = createMockCdp();
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      onEvent: () => undefined,
    });
    const opened = controller.open(openInput(1));
    const closed = controller.close('preview-1', 1);
    await Promise.all([opened, closed]);
    expect(evaluated(calls)).toEqual(['mount', 'close']);
    expect(controller.isOpen('preview-1')).toBe(false);
  });

  test('a late close for an older menu leaves the newer one open', async () => {
    const { cdp, calls } = createMockCdp();
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      onEvent: () => undefined,
    });
    await controller.open(openInput(1));
    await controller.open(openInput(2));
    await controller.close('preview-1', 1);
    expect(controller.getActiveToken('preview-1')).toBe(2);
    expect(evaluated(calls)).toEqual(['mount', 'mount']);
  });

  test('refuses to open while an agent holds the tab and leaves the page when one takes it', async () => {
    const { cdp, calls } = createMockCdp();
    const events: BrowserMenuEvent[] = [];
    let held = true;
    const controller = new BrowserMenuOverlayController({
      connect: async () => cdp,
      isAgentHeld: () => held,
      onEvent: (event) => events.push(event),
    });
    expect(await controller.open(openInput(1))).toEqual({ ok: false, reason: 'agent_in_control' });
    expect(evaluated(calls)).toEqual([]);

    held = false;
    await controller.open(openInput(2));
    controller.onAgentHeld('preview-1');
    expect(events.map((event) => event.reason)).toEqual(['agent_in_control']);
    await controller.close('preview-1');
    expect(evaluated(calls)).toEqual(['mount', 'close']);
  });

  test('input the page dispatches itself never picks an item or closes the menu', () => {
    type Handler = (event: Record<string, unknown>) => void;
    class FakeNode {
      readonly handlers = new Map<string, Handler>();
      readonly attributes = new Map<string, string>();
      readonly children: FakeNode[] = [];
      readonly style = {};
      parentNode: FakeNode | null = null;
      activeElement: FakeNode | null = null;
      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }
      getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
      }
      addEventListener(type: string, handler: Handler): void {
        this.handlers.set(type, handler);
      }
      removeEventListener(type: string): void {
        this.handlers.delete(type);
      }
      appendChild(child: FakeNode): void {
        this.children.push(child);
      }
      replaceChildren(): void {
        this.children.length = 0;
      }
      attachShadow(): FakeNode {
        return shadow;
      }
      matches(): boolean {
        return false;
      }
      showPopover(): void {}
      hidePopover(): void {}
      focus(): void {
        shadow.activeElement = this;
      }
    }
    const shadow = new FakeNode();
    const win = new FakeNode();
    const emitted: unknown[] = [];
    const doc = {
      documentElement: new FakeNode(),
      querySelector: () => null,
      createElement: () => new FakeNode(),
    };
    const expression = buildTier1MenuMountExpression({
      ...openInput(3),
      bindingName: URA_OVERLAY_EMIT_BINDING,
      initialFocus: 'first',
    });
    const mounted = runInNewContext(expression, {
      [URA_OVERLAY_EMIT_BINDING]: (raw: string) => emitted.push(JSON.parse(raw)),
      document: doc,
      window: win,
      CSSStyleSheet: class {
        replaceSync(): void {}
      },
    });
    expect(mounted).toEqual({ ok: true });

    const send = (node: FakeNode | undefined, type: string, isTrusted: boolean, key?: string) =>
      node?.handlers.get(type)?.({
        isTrusted,
        key,
        composedPath: () => [],
        preventDefault: () => undefined,
        stopPropagation: () => undefined,
        stopImmediatePropagation: () => undefined,
      });
    const firstItem = shadow.children[0]?.children[0];
    send(win, 'keydown', false, 'Enter');
    send(win, 'pointerdown', false);
    send(win, 'blur', false);
    send(firstItem, 'click', false);
    expect(emitted).toEqual([]);

    send(win, 'keydown', true, 'Enter');
    expect(emitted).toEqual([
      { menuToken: 3, kind: 'select', itemId: 'openExternal', restoreFocus: true },
    ]);
  });
});
