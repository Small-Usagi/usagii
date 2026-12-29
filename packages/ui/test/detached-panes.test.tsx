import { afterEach, describe, expect, it } from 'bun:test';
import { render } from '@solidjs/web';
import { Window as HappyWindow } from 'happy-dom';
import { createSignal, flush, onCleanup, untrack } from 'solid-js';
import { createDetachedPanes } from '../src/components/shell/createDetachedPanes';
import { DetachedPanes } from '../src/components/shell/DetachedPanes';
import { createI18n } from '../src/i18n/catalog';
import {
  createTauriDetachedWindowPort,
  type DetachedWindowPort,
  isDetachedPaneId,
} from '../src/lib/detached-pane';
import {
  createPaneViewKeeper,
  GlassPopover,
  ModalHost,
  type PaneColumnState,
  PaneContainer,
  type PaneTabState,
  PaneViewKeeperProvider,
} from '../src/primitives';
import { createHotkey, HotkeyScope, HotkeysProvider } from '../src/primitives/hotkeys';
import {
  appHotkeys,
  isTerminalPassthroughHotkey,
  type UsagiiCustomHotkeys,
} from '../src/registries/appHotkeys';
import { createModalRegistry } from '../src/registries/modalRegistry';
import { createPaneRegistry } from '../src/registries/paneRegistry';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  document.body.innerHTML = '';
});

/** Stands in for what `window.open` gives the app. */
function openWindow(): Window {
  return new HappyWindow() as unknown as Window;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    flush();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  flush();
}

function setup(
  initial: PaneColumnState,
  options: {
    readonly refuse?: boolean;
    readonly dialog?: boolean;
    readonly customHotkeys?: UsagiiCustomHotkeys;
  } = {},
) {
  const mounted: string[] = [];
  const disposed: string[] = [];
  const closed: string[] = [];
  const focused: string[] = [];
  const transferred: [string, string][] = [];
  const ended: string[] = [];
  let refusals = 0;
  let mainRuns = 0;
  let askToClose: ((label: string) => void) | undefined;
  let opened = 0;
  let nextId = 0;

  const registry = createPaneRegistry(
    (['terminal', 'git', 'preview', 'new-tab'] as const).map((kind) => ({
      kind,
      label: kind,
      allowMultiple: kind !== 'git',
      heavy: false,
      component: (props) => {
        const born = untrack(() => props.tabId);
        mounted.push(born);
        onCleanup(() => disposed.push(born));
        const [clicks, setClicks] = createSignal(0);
        return (
          <div data-view={born}>
            <input data-now={props.tabId} data-pane={props.paneId} />
            <button type="button" data-clicks={clicks()} onClick={() => setClicks((n) => n + 1)} />
          </div>
        );
      },
    })),
  );
  registry.register({
    kind: 'side-chat',
    label: 'side-chat',
    allowMultiple: true,
    heavy: false,
    component: () => {
      const [anchor, setAnchor] = createSignal<HTMLElement>();
      const [open, setOpen] = createSignal(true);
      return (
        <div ref={setAnchor}>
          <GlassPopover
            open={open()}
            onClose={() => setOpen(false)}
            anchorEl={anchor}
            dismissOnWindowBlur={false}
          >
            <span data-suggestions="true" />
          </GlassPopover>
        </div>
      );
    },
  });

  const port: DetachedWindowPort = {
    open: () => {
      if (options.refuse) return null;
      opened += 1;
      return { label: `detached-pane-${opened}`, window: openWindow() };
    },
    focus: (label) => focused.push(label),
    close: (label) => closed.push(label),
    startDragging: () => {},
    toggleMaximize: () => {},
    onCloseRequested: (handler) => {
      askToClose = handler;
      return () => {
        askToClose = undefined;
      };
    },
  };

  const [docked, setDocked] = createSignal<PaneColumnState>(initial);
  const views = createPaneViewKeeper();
  let detached!: ReturnType<typeof createDetachedPanes>;
  const root = document.createElement('div');
  document.body.append(root);

  const modals = createModalRegistry([
    {
      id: 'command-palette',
      title: 'Dialog',
      size: 'palette',
      dismissible: true,
      component: () => <p>Dialog</p>,
    },
  ]);
  function MainShortcut() {
    const run = () => {
      mainRuns += 1;
    };
    createHotkey(appHotkeys['palette.toggle'], run);
    createHotkey(appHotkeys['layout.toggleSidebar'], run);
    return null;
  }

  function App() {
    detached = createDetachedPanes({
      port,
      views,
      nextTabId: () => {
        nextId += 1;
        return `moved-${nextId}`;
      },
      dockedPane: (paneId) => (paneId === docked().id ? docked() : undefined),
      removeDockedTab: (_paneId, tabId) =>
        setDocked((pane) => {
          const tabs = pane.tabs.filter((tab) => tab.id !== tabId);
          return { ...pane, tabs, activeTabId: tabs[0]?.id ?? null };
        }),
      dockTabs: (tabs, activeTabId) =>
        setDocked((pane) => ({ ...pane, tabs: [...pane.tabs, ...tabs], activeTabId })),
      transferTabState: (from, to) => transferred.push([from, to]),
      disposeTabState: (tabId) => {
        views.drop(tabId);
        ended.push(tabId);
      },
      onRefused: () => {
        refusals += 1;
      },
    });
    return (
      <HotkeysProvider appHotkeys={appHotkeys} customHotkeys={options.customHotkeys}>
        <MainShortcut />
        <HotkeyScope scope="palette" enabled />
        {options.dialog && (
          <ModalHost
            stack={[{ instanceId: 'm', modalId: 'command-palette' }]}
            registry={modals}
            onClose={() => {}}
          />
        )}
        <PaneViewKeeperProvider keeper={views}>
          <PaneContainer
            pane={docked()}
            registry={registry}
            onSelectTab={(_pane, activeTabId) => setDocked((pane) => ({ ...pane, activeTabId }))}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
            onDetachTab={detached.detachTab}
            onDetachPane={detached.detachPane}
            tabActions={{ canDetachTab: detached.canDetachTab }}
          />
          <DetachedPanes detached={detached} registry={registry} i18n={createI18n('en')} />
        </PaneViewKeeperProvider>
      </HotkeysProvider>
    );
  }
  cleanups.push(render(() => <App />, root));

  return {
    root,
    docked,
    setDocked,
    detached,
    mounted,
    disposed,
    closed,
    focused,
    transferred,
    ended,
    refusals: () => refusals,
    mainRuns: () => mainRuns,
    askToClose: (label: string) => askToClose?.(label),
    body: (at = 0) => {
      const pane = detached.panes()[at];
      if (!pane) throw new Error(`no separate window ${at}`);
      return pane.window.document.body;
    },
  };
}

const TERMINAL: PaneTabState = { id: 'a', kind: 'terminal' };
const GIT: PaneTabState = { id: 'b', kind: 'git' };
const BROWSER: PaneTabState = { id: 'c', kind: 'preview' };

describe('separate pane windows', () => {
  it('moves a tab out with its running view, and the X brings it back the same', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    const view = app.root.querySelector('[data-view="a"]');
    const input = view?.querySelector('input');
    if (!view || !input) throw new Error('the view did not mount');
    input.value = 'half a thought';

    app.detached.detachTab('primary', 'a');
    await settle();
    expect(app.docked().tabs.map((tab) => tab.id)).toEqual(['b']);
    expect(app.root.contains(view)).toBe(false);
    expect(app.body().contains(view)).toBe(true);
    expect(input.value).toBe('half a thought');
    expect(app.focused).toEqual(['detached-pane-1']);
    expect(app.transferred).toEqual([['a', 'moved-1']]);
    // The view hears where it lives now, and its events still reach it.
    expect(input.dataset.now).toBe('moved-1');
    expect(input.dataset.pane).toBe('detached-pane-1');
    const button = view.querySelector('button');
    button?.click();
    flush();
    expect(button?.dataset.clicks).toBe('1');

    app.askToClose('detached-pane-1');
    await settle();
    expect(app.closed).toEqual(['detached-pane-1']);
    expect(app.detached.panes()).toEqual([]);
    expect(app.docked().tabs.map((tab) => tab.kind)).toEqual(['git', 'terminal']);
    expect(app.root.contains(view)).toBe(true);
    expect(input.value).toBe('half a thought');
    expect(app.mounted.filter((id) => id === 'a')).toHaveLength(1);
    expect(app.disposed).toEqual([]);
    expect(app.ended).toEqual([]);
  });

  it('moves a whole pane but leaves its Browser tab behind', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, BROWSER, GIT], activeTabId: 'b' });
    await settle();
    expect(app.detached.canDetachTab('primary', 'c')).toBe(false);
    app.detached.detachTab('primary', 'c');
    expect(app.detached.panes()).toEqual([]);

    app.detached.detachPane('primary');
    await settle();
    expect(app.docked().tabs).toEqual([BROWSER]);
    const [pane] = app.detached.panes();
    expect(pane?.tabs.map((tab) => tab.kind)).toEqual(['terminal', 'git']);
    expect(pane?.activeTabId).toBe('moved-2');
  });

  it('keeps the tab where it is when the window is refused', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL], activeTabId: 'a' }, { refuse: true });
    await settle();
    app.detached.detachTab('primary', 'a');
    await settle();
    expect(app.refusals()).toBe(1);
    expect(app.docked().tabs).toEqual([TERMINAL]);
    expect(app.disposed).toEqual([]);
  });

  it('ends a closed tab, and closes the window with its last one', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    app.detached.detachPane('primary');
    await settle();
    app.detached.closeTab('detached-pane-1', 'moved-1');
    await settle();
    expect(app.disposed).toEqual(['a']);
    expect(app.detached.panes()[0]?.activeTabId).toBe('moved-2');
    expect(app.closed).toEqual([]);
    app.detached.closeTab('detached-pane-1', 'moved-2');
    await settle();
    expect(app.closed).toEqual(['detached-pane-1']);
    expect(app.ended).toEqual(['moved-1', 'moved-2']);
    expect(app.docked().tabs).toEqual([]);
  });

  it('ends a background view that was never shown after its move', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    app.setDocked((pane) => ({ ...pane, activeTabId: 'b' }));
    await settle();
    app.detached.detachPane('primary');
    await settle();
    expect(app.disposed).toEqual([]);
    app.detached.closeTab('detached-pane-1', 'moved-1');
    await settle();
    expect(app.disposed).toEqual(['a']);
  });

  it('keeps a background view alive through two moves in a row', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    const view = app.root.querySelector('[data-view="a"]');
    app.setDocked((pane) => ({ ...pane, activeTabId: 'b' }));
    await settle();
    app.detached.detachPane('primary');
    await settle();
    app.detached.bringBackAll('detached-pane-1');
    await settle();
    const back = app.docked().tabs.find((tab) => tab.kind === 'terminal');
    app.setDocked((pane) => ({ ...pane, activeTabId: back?.id ?? null }));
    await settle();
    expect(app.root.querySelector('[data-view="a"]')).toBe(view as HTMLElement);
    expect(app.disposed).toEqual([]);
  });

  it('takes an open popover along, and outside clicks there still close it', async () => {
    const app = setup({
      id: 'primary',
      tabs: [{ id: 'a', kind: 'side-chat' }, GIT],
      activeTabId: 'a',
    });
    const suggestions = (body: HTMLElement) => body.querySelector('[data-suggestions]');
    await settle();
    expect(suggestions(document.body)).not.toBeNull();

    app.detached.detachTab('primary', 'a');
    await settle();
    expect(suggestions(document.body)).toBeNull();
    const body = app.body();
    expect(suggestions(body)).not.toBeNull();

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(suggestions(body)).not.toBeNull();
    body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(suggestions(body)).toBeNull();
  });

  it('has the X as the only way to close it, and a tab menu that sends one tab back', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    app.detached.detachPane('primary');
    await settle();
    const body = app.body();
    expect(body.querySelector('[data-collapse-pane-trigger="true"]')).toBeNull();
    expect(body.querySelector('[data-window-drag-region]')).not.toBeNull();
    expect(body.querySelectorAll('[aria-label="Close and bring the tabs back"]')).toHaveLength(1);

    const tab = body.querySelector('[data-pane-tab] [role="tab"]');
    tab?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await settle();
    const row = [...body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('Bring back to main window'),
    );
    expect(row).toBeDefined();
    row?.click();
    await settle();
    expect(app.docked().tabs.map((item) => item.kind)).toEqual(['terminal']);
    expect(app.detached.panes()[0]?.tabs.map((item) => item.kind)).toEqual(['git']);
  });
});

describe('shortcuts in a separate window', () => {
  const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    flush();
    return event;
  };
  const kinds = (app: ReturnType<typeof setup>, at = 0) =>
    app.detached.panes()[at]?.tabs.map((tab) => tab.kind);
  const activeKind = (app: ReturnType<typeof setup>, at = 0) => {
    const pane = app.detached.panes()[at];
    return pane?.tabs.find((tab) => tab.id === pane.activeTabId)?.kind;
  };

  it('cycles, opens, closes and reopens tabs in the window they are pressed in', async () => {
    const app = setup({
      id: 'primary',
      tabs: [TERMINAL, GIT, { id: 'd', kind: 'terminal' }],
      activeTabId: 'a',
    });
    await settle();
    app.detached.detachTab('primary', 'd');
    app.detached.detachPane('primary');
    await settle();
    const body = app.body(1);
    press(body, 'Tab');
    expect(activeKind(app, 1)).toBe('git');
    press(body, 'Tab');
    expect(activeKind(app, 1)).toBe('terminal');
    press(body, 'Tab', { shiftKey: true });
    expect(activeKind(app, 1)).toBe('git');

    expect(press(body, 'w').defaultPrevented).toBe(true);
    expect(kinds(app, 1)).toEqual(['terminal']);
    press(body, 't');
    expect(kinds(app, 1)).toEqual(['terminal', 'new-tab']);
    // An empty New tab is not worth bringing back; the one closed before it is, in its old place.
    press(body, 'w');
    press(body, 'T', { shiftKey: true });
    expect(kinds(app, 1)).toEqual(['terminal', 'git']);
    expect(activeKind(app, 1)).toBe('git');
    press(body, 'T', { shiftKey: true });
    expect(kinds(app, 1)).toEqual(['terminal', 'git']);
    // The other window and the main one took none of it.
    expect(kinds(app, 0)).toEqual(['terminal']);
    expect(app.docked().tabs).toEqual([]);
    expect(app.mainRuns()).toBe(0);
  });

  it('shows a single-instance view that is already open instead of a second one', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'b' });
    await settle();
    app.detached.detachPane('primary');
    await settle();
    press(app.body(), 'w');
    app.detached.spawnTab('detached-pane-1', 'git');
    app.detached.selectTab('detached-pane-1', app.detached.panes()[0]?.tabs[0]?.id ?? '');
    flush();
    press(app.body(), 'T', { shiftKey: true });
    expect(kinds(app)).toEqual(['terminal', 'git']);
    expect(activeKind(app)).toBe('git');
  });

  it('brings the main window to the front for an app-wide shortcut and runs it there once', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL], activeTabId: 'a' });
    await settle();
    app.detached.detachTab('primary', 'a');
    await settle();
    expect(press(app.body(), 'k').defaultPrevented).toBe(true);
    expect(app.focused).toEqual(['detached-pane-1', 'main']);
    expect(app.mainRuns()).toBe(1);
    press(app.body(), 'k', { repeat: true });
    expect(app.mainRuns()).toBe(1);
    // A browser shortcut would act on a page out of sight.
    expect(press(app.body(), 'r').defaultPrevented).toBe(false);
    expect(app.focused).toHaveLength(2);
  });

  it('keeps tab shortcuts while a dialog covers the main window', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL], activeTabId: 'a' }, { dialog: true });
    await settle();
    app.detached.detachTab('primary', 'a');
    await settle();
    press(app.body(), 't');
    expect(kinds(app)).toEqual(['terminal', 'new-tab']);
    // The dialog blocks this one in the main window, so there is no reason to go there.
    press(app.body(), 'b');
    expect(app.mainRuns()).toBe(0);
    expect(app.focused).toEqual(['detached-pane-1']);
  });

  it('leaves a character typed into a field alone when a shortcut was rebound to it', async () => {
    const app = setup(
      { id: 'primary', tabs: [TERMINAL], activeTabId: 'a' },
      { customHotkeys: { 'palette.toggle': 'J' } },
    );
    await settle();
    app.detached.detachTab('primary', 'a');
    await settle();
    const body = app.body();
    const input = body.querySelector('input');
    if (!input) throw new Error('no input');
    expect(press(input, 'j', { ctrlKey: false }).defaultPrevented).toBe(false);
    expect(app.mainRuns()).toBe(0);
    press(body, 'k');
    expect(app.mainRuns()).toBe(0);
    press(body, 'j', { ctrlKey: false });
    expect(app.mainRuns()).toBe(1);
    app.askToClose('detached-pane-1');
    await settle();
    press(body, 'j', { ctrlKey: false });
    expect(app.mainRuns()).toBe(1);
  });

  it('has nothing to reopen after a tab the user did not close', async () => {
    const app = setup({ id: 'primary', tabs: [TERMINAL, GIT], activeTabId: 'a' });
    await settle();
    app.detached.detachPane('primary');
    await settle();
    app.detached.endTab('detached-pane-1', 'moved-1');
    await settle();
    expect(app.ended).toEqual(['moved-1']);
    press(app.body(), 'T', { shiftKey: true });
    expect(kinds(app)).toEqual(['git']);
  });

  it('lets a terminal give up the tab keys only in a separate window', () => {
    const key = (name: string, shiftKey = false) =>
      new KeyboardEvent('keydown', { key: name, ctrlKey: true, shiftKey });
    for (const event of [key('t'), key('T', true), key('Tab'), key('Tab', true)]) {
      expect(isTerminalPassthroughHotkey(event, appHotkeys, undefined, true)).toBe(true);
      expect(isTerminalPassthroughHotkey(event)).toBe(false);
    }
    expect(isTerminalPassthroughHotkey(key('w'), appHotkeys, undefined, true)).toBe(false);
  });
});

describe('the Tauri window port', () => {
  it('names the window after the number it asks for and closes it by that label', () => {
    const urls: string[] = [];
    const calls: unknown[] = [];
    const port = createTauriDetachedWindowPort({
      invoke: async (...args) => calls.push(args),
      listen: async () => () => {},
      nativeWindow: async () => null,
      openWindow: (url) => {
        urls.push(url);
        return urls.length === 1 ? window : null;
      },
    });
    expect(port.open()?.label).toBe('detached-pane-1');
    expect(port.open()).toBeNull();
    expect(urls).toEqual([
      'about:blank#usagii-detached-pane-1',
      'about:blank#usagii-detached-pane-2',
    ]);
    port.close('detached-pane-1');
    expect(calls).toEqual([['pane_detach_close', { windowLabel: 'detached-pane-1' }]]);
    expect(isDetachedPaneId('detached-pane-1')).toBe(true);
    expect(isDetachedPaneId('secondary')).toBe(false);
  });

  it('stops listening even when unsubscribed before the listener was ready', async () => {
    let stopped = 0;
    const port = createTauriDetachedWindowPort({
      invoke: async () => undefined,
      listen: async () => () => {
        stopped += 1;
      },
      nativeWindow: async () => null,
      openWindow: () => null,
    });
    port.onCloseRequested(() => {})();
    await Promise.resolve();
    await Promise.resolve();
    expect(stopped).toBe(1);
  });
});
