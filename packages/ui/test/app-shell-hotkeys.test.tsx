// Real shell keyboard path: `<AppShellHotkeys />` registrations inside `<HotkeysProvider />`
// (DOM keydown), plus keys relayed from the native preview through `handleRelayedKey`.
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { render, waitFor } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { AppShellHotkeys } from '../src/components/shell/AppShellHotkeys';
import { createBrowserShortcuts } from '../src/lib/browser-shortcuts';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createHotkey, HotkeyScope, HotkeysProvider } from '../src/primitives/hotkeys';
import { appHotkeys, type UsagiiCustomHotkeys } from '../src/registries/appHotkeys';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

type Keystroke = KeyboardEventInit & { key: string };

const ctrl = (key: string, shiftKey = false): Keystroke => ({ key, ctrlKey: true, shiftKey });

function snapshot(index: number): PreviewTabSnapshot {
  const tabId = `preview-${index}`;
  return {
    tabId,
    label: tabId,
    url: `https://example.test/page-${index}`,
    title: tabId,
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: true,
    canGoForward: true,
  };
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  document.body.innerHTML = '';
});

async function setup(
  options: { browserActive?: boolean; customHotkeys?: UsagiiCustomHotkeys } = {},
) {
  const fake = createRecordingPreviewTabIpc(({ cmd, args }) => {
    if (cmd === 'tab_list') return { tabs: [snapshot(1), snapshot(2)], activeTabId: 'preview-1' };
    if (cmd === 'tab_open') return { ...snapshot(3), url: args?.url };
    return undefined;
  });
  const session = createPreviewTabSession({ ipc: fake.port as never });
  cleanup.push(session.dispose);
  await session.loadTabs();
  fake.calls.length = 0;

  let findOpen = false;
  const spies = {
    palette: mock(() => {}),
    settings: mock(() => {}),
    newThread: mock(() => {}),
    sidebar: mock(() => {}),
    terminal: mock(() => {}),
    inspector: mock(() => {}),
    split: mock(() => {}),
    splitExpand: mock(() => {}),
    focusAddress: mock(() => {}),
    openFind: mock(() => {
      findOpen = true;
    }),
    closeFind: mock(() => {
      findOpen = false;
    }),
    effort: mock(() => {}),
    detachedClose: mock(() => {}),
  };
  const ownsNewTabKey = (target: EventTarget | null): boolean =>
    target instanceof Element && Boolean(target.closest('[data-split-tab="preview"]'));
  const browserActive = options.browserActive ?? true;
  const separateWindow = document.implementation.createHTMLDocument('separate window');

  const shortcuts = createBrowserShortcuts({
    session,
    actions: {
      focusAddress: spies.focusAddress,
      openFind: spies.openFind,
      closeFind: spies.closeFind,
      isFindOpen: () => findOpen,
    },
  });
  cleanup.push(shortcuts.dispose);

  const { unmount } = render(() => (
    <HotkeysProvider
      appHotkeys={appHotkeys}
      customHotkeys={options.customHotkeys}
      defaultOptions={{ platform: 'windows' }}
    >
      <HotkeyScope scope="detached" enabled />
      <AppShellHotkeys
        engineReconnecting={() => false}
        onToggleCommandPalette={spies.palette}
        onOpenSettings={spies.settings}
        onNewThread={spies.newThread}
        onToggleSidebar={spies.sidebar}
        onToggleTerminal={spies.terminal}
        onToggleInspector={spies.inspector}
        onToggleSplit={spies.split}
        onToggleSplitExpand={spies.splitExpand}
        isBrowserActive={() => browserActive}
        ownsNewTabKey={ownsNewTabKey}
        isRelayedKey={shortcuts.isRelaying}
        previewSession={() => session}
        onBrowserFocusAddress={spies.focusAddress}
        onBrowserOpenFind={spies.openFind}
        onBrowserCloseFind={spies.closeFind}
        isBrowserFindOpen={() => findOpen}
      />
      {(() => {
        // Mirrors Composer.tsx: Mod+T cycles effort unless focus is inside the preview pane.
        createHotkey(appHotkeys['composer.effort'], (event) => {
          if (ownsNewTabKey(event.target)) return;
          spies.effort();
        });
        // A separate window is open, with its own Mod+W.
        createHotkey(appHotkeys['detached.closeTab'], spies.detachedClose, () => ({
          target: separateWindow,
        }));
        return (
          <>
            <textarea data-testid="composer" />
            <div data-split-tab="preview">
              <button type="button" data-testid="preview-chrome">
                tab
              </button>
            </div>
          </>
        );
      })()}
    </HotkeysProvider>
  ));
  cleanup.push(unmount);

  const composer = document.querySelector('[data-testid="composer"]') as HTMLTextAreaElement;
  const previewChrome = document.querySelector(
    '[data-testid="preview-chrome"]',
  ) as HTMLButtonElement;

  /** Types `init` in the shell DOM: on `target` (focused first) or the document. */
  const type = (init: Keystroke, target?: HTMLElement): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    // happy-dom answers `getModifierState('AltGraph')` with `altKey`, so TanStack would read
    // every Alt press as AltGr and drop its Alt flag. Browsers report AltGraph only for AltGr.
    const modifierState = event.getModifierState.bind(event);
    Object.defineProperty(event, 'getModifierState', {
      value: (key: string) => (key === 'AltGraph' ? false : modifierState(key)),
    });
    if (target) {
      target.focus();
      target.dispatchEvent(event);
    } else {
      document.dispatchEvent(event);
    }
    return event;
  };
  const relay = (init: Keystroke): boolean =>
    shortcuts.handleRelayedKey({
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ...init,
    });

  return { fake, session, spies, shortcuts, composer, previewChrome, type, relay };
}

describe('Ctrl+T ownership between the composer and the browser preview', () => {
  test('Ctrl+T relayed from the preview page opens a new tab, not the composer effort popover', async () => {
    const { session, spies, composer, relay } = await setup();
    composer.focus();
    const open = spyOn(session, 'openTab');
    expect(relay(ctrl('t'))).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(spies.effort).not.toHaveBeenCalled();
    await waitFor(() => expect(session.activeTabId()).toBe('preview-3'));
  });

  test('Ctrl+T typed in the composer keeps cycling effort and opens no tab', async () => {
    const { session, spies, composer, type } = await setup();
    const open = spyOn(session, 'openTab');
    type(ctrl('t'), composer);
    expect(spies.effort).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  test('Ctrl+T typed inside the preview pane chrome opens a new tab', async () => {
    const { session, spies, previewChrome, type } = await setup();
    const open = spyOn(session, 'openTab');
    type(ctrl('t'), previewChrome);
    expect(open).toHaveBeenCalledTimes(1);
    expect(spies.effort).not.toHaveBeenCalled();
  });

  test('a relayed Ctrl+Shift+T still reopens the last closed tab', async () => {
    const { session, relay } = await setup();
    const reopen = spyOn(session, 'reopenClosedTab');
    expect(relay(ctrl('T', true))).toBe(true);
    expect(reopen).toHaveBeenCalledTimes(1);
  });
});

test('a relayed key whose browser shortcut was removed does nothing in a separate window', async () => {
  const { session, spies, relay } = await setup({ customHotkeys: { 'browser.closeTab': null } });
  const close = spyOn(session, 'closeTab');
  expect(relay(ctrl('w'))).toBe(false);
  expect(spies.detachedClose).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test('relayed browser and layout chords dispatch through the live registrations', async () => {
  const { fake, spies, relay } = await setup();
  expect(relay(ctrl('l'))).toBe(true);
  expect(relay(ctrl('f'))).toBe(true);
  expect(relay(ctrl('b'))).toBe(true);
  expect(spies.focusAddress).toHaveBeenCalledTimes(1);
  expect(spies.openFind).toHaveBeenCalledTimes(1);
  expect(spies.sidebar).toHaveBeenCalledTimes(1);
  fake.calls.length = 0;
  expect(relay({ key: 'F5' })).toBe(true);
  await waitFor(() =>
    expect(fake.calls).toEqual([{ cmd: 'tab_reload', args: { tabId: 'preview-1' } }]),
  );
});

describe('shell layout chords (TanStack registrations)', () => {
  test('Ctrl+B, Ctrl+`, Ctrl+I, Ctrl+\\ and Ctrl+Shift+F toggle the layout', async () => {
    const { spies, type } = await setup();
    type(ctrl('b'));
    type(ctrl('`'));
    type(ctrl('i'));
    type(ctrl('\\'));
    type(ctrl('F', true));
    expect(spies.sidebar).toHaveBeenCalledTimes(1);
    expect(spies.terminal).toHaveBeenCalledTimes(1);
    expect(spies.inspector).toHaveBeenCalledTimes(1);
    expect(spies.split).toHaveBeenCalledTimes(1);
    expect(spies.splitExpand).toHaveBeenCalledTimes(1);
  });

  test('layout chords never act with Shift, Alt or without Control', async () => {
    const { spies, type } = await setup();
    // Shift on `` ` `` and `\` types `~` and `|` on real keyboards, so only letters pair with Shift.
    for (const key of ['b', 'i']) type({ ...ctrl(key), shiftKey: true });
    for (const key of ['b', '`', 'i', '\\']) {
      type({ ...ctrl(key), altKey: true });
      type({ key });
    }
    for (const spy of [spies.sidebar, spies.terminal, spies.inspector, spies.split]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  test('IME composition frames (isComposing, keyCode 229) never toggle the layout', async () => {
    const { spies } = await setup();
    for (const key of ['b', '`', 'i', '\\']) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { ...ctrl(key), isComposing: true, bubbles: true }),
      );
      const legacy = new KeyboardEvent('keydown', { ...ctrl(key), bubbles: true });
      Object.defineProperty(legacy, 'keyCode', { value: 229 });
      document.dispatchEvent(legacy);
    }
    for (const spy of [spies.sidebar, spies.terminal, spies.inspector, spies.split]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  test('palette, settings and new session chords reach their handlers', async () => {
    const { spies, type } = await setup();
    type(ctrl('k'));
    type(ctrl(','));
    type(ctrl('n'));
    expect(spies.palette).toHaveBeenCalledTimes(1);
    expect(spies.settings).toHaveBeenCalledTimes(1);
    expect(spies.newThread).toHaveBeenCalledTimes(1);
  });
});

describe('shell browser chords (TanStack registrations)', () => {
  test('act on the active preview tab while the preview is showing', async () => {
    const { fake, session, spies, type } = await setup();
    type(ctrl('l'));
    type(ctrl('f'));
    expect(spies.focusAddress).toHaveBeenCalledTimes(1);
    expect(spies.openFind).toHaveBeenCalledTimes(1);

    type(ctrl('Tab'));
    await waitFor(() => expect(session.activeTabId()).toBe('preview-2'));
    for (const [key, cmd] of [
      [{ key: 'F5' }, 'tab_reload'],
      [ctrl('r'), 'tab_reload'],
      [ctrl('R', true), 'tab_hard_reload'],
    ] as const) {
      fake.calls.length = 0;
      type(key);
      await waitFor(() => expect(fake.calls).toEqual([{ cmd, args: { tabId: 'preview-2' } }]));
    }

    type(ctrl('w'));
    await waitFor(() => expect(session.activeTabId()).toBe('preview-1'));

    for (const [key, cmd] of [
      ['ArrowLeft', 'tab_back'],
      ['ArrowRight', 'tab_forward'],
    ] as const) {
      fake.calls.length = 0;
      const event = type({ key, code: key, altKey: true });
      expect(event.defaultPrevented).toBe(true);
      await waitFor(() => expect(fake.calls).toEqual([{ cmd, args: { tabId: 'preview-1' } }]));
    }

    // Escape closes find when nothing is loading.
    type({ key: 'Escape' });
    expect(spies.closeFind).toHaveBeenCalledTimes(1);
  });

  test('stay inactive while the preview is hidden, layout chords do not', async () => {
    const { spies, type } = await setup({ browserActive: false });
    type(ctrl('l'));
    type(ctrl('f'));
    expect(spies.focusAddress).not.toHaveBeenCalled();
    expect(spies.openFind).not.toHaveBeenCalled();
    type(ctrl('b'));
    expect(spies.sidebar).toHaveBeenCalledTimes(1);
  });
});
