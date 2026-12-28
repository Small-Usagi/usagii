import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { BrowserOverflowMenu } from '../src/features/browser/BrowserOverflowMenu';
import { estimateMenuHeight } from '../src/features/browser/browser-overflow-items';
import { createParkedOverlayFrame } from '../src/features/browser/use-parked-overlay-frame';
import type { BrowserOverlayIpc } from '../src/lib/engine-ipc/browser-overlay';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { ActiveWebViewRects } from '../src/primitives/webview-surface';

type MenuEventListener = Parameters<
  NonNullable<BrowserOverlayIpc['subscribeBrowserMenuEvents']>
>[0];

afterEach(() => {
  cleanup();
  ActiveWebViewRects.reset();
});

const labels = {
  menu: 'More',
  devtools: 'DevTools',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  zoomReset: 'Reset zoom',
  hardReload: 'Hard reload',
  clearData: 'Clear data',
  clearDataNote: 'Note',
  find: 'Find',
  theme: 'Theme',
  themeLight: 'Light',
  themeDark: 'Dark',
  themeSystem: 'System',
  device: 'Device',
  deviceRotate: 'Rotate',
  openExternal: 'Open in browser',
};

function setup() {
  const [tabId, setTabId] = createSyncedSignal('preview-1');
  const opened: Array<{ tabId: string; menuToken: number }> = [];
  const closed: unknown[] = [];
  const listeners = new Set<MenuEventListener>();
  let finds = 0;
  const overlayIpc: BrowserOverlayIpc = {
    probeBrowserPage: async (id) => ({
      tabId: id,
      cdpReady: true,
      isHtmlDocument: true,
      isDeviceEmulated: false,
      pageZoom: 1,
    }),
    openBrowserMenu: async (input) => {
      opened.push({ tabId: input.tabId, menuToken: input.menuToken });
      return { ok: true, tabId: input.tabId, menuToken: input.menuToken };
    },
    closeBrowserMenu: async (input) => {
      closed.push(input);
      return { ok: true, tabId: input.tabId };
    },
    subscribeBrowserMenuEvents: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const session = {
    activeTabId: tabId,
    activeTab: () => ({ tabId: tabId(), url: 'https://example.test/', zoom: 1 }),
  };
  ActiveWebViewRects.set('pane', {
    left: 400,
    top: 40,
    right: 1000,
    bottom: 740,
    width: 600,
    height: 700,
  });
  const view = render(() => (
    <BrowserOverflowMenu
      session={session as unknown as Parameters<typeof BrowserOverflowMenu>[0]['session']}
      labels={labels}
      narrow={false}
      surfaceId="pane"
      overlayIpc={overlayIpc}
      onOpenFind={() => {
        finds += 1;
      }}
    />
  ));
  const trigger = view.getByRole('button', { name: labels.menu });
  const expanded = () => trigger.getAttribute('aria-expanded');
  const openInPage = async () => {
    const before = opened.length;
    fireEvent.click(trigger);
    await waitFor(() => expect(opened.length).toBe(before + 1));
    await waitFor(() => expect(expanded()).toBe('true'));
    return opened[before] as { tabId: string; menuToken: number };
  };
  return {
    view,
    trigger,
    expanded,
    openInPage,
    opened,
    closed,
    listeners,
    setTabId,
    finds: () => finds,
  };
}

describe('in-page overflow menu (Tier 1)', () => {
  test('stays open when the window blurs, since opening it moves focus into the page', async () => {
    const { expanded, openInPage, closed } = setup();
    await openInPage();
    fireEvent(window, new Event('blur'));
    flush();
    expect(expanded()).toBe('true');
    expect(closed).toEqual([]);
  });

  test('a tab switch and an unmount close the menu in the tab it was opened in', async () => {
    const { view, expanded, openInPage, closed, setTabId } = setup();
    const first = await openInPage();
    setTabId('preview-2');
    flush();
    expect(expanded()).toBe('false');
    expect(closed).toEqual([first]);

    const second = await openInPage();
    expect(second.tabId).toBe('preview-2');
    view.unmount();
    expect(closed).toEqual([first, second]);
  });

  test('pressing the trigger closes it, and the click of that press does not open it again', async () => {
    const { trigger, expanded, openInPage, opened, closed } = setup();
    const menu = await openInPage();
    fireEvent.pointerDown(trigger);
    flush();
    expect(expanded()).toBe('false');
    expect(closed).toEqual([menu]);
    fireEvent.click(trigger);
    await Promise.resolve();
    flush();
    expect(opened).toHaveLength(1);
    expect(expanded()).toBe('false');
  });

  test('a select event runs the item once and only for the menu that is open', async () => {
    const { expanded, openInPage, listeners, finds } = setup();
    const menu = await openInPage();
    const send = (menuToken: number) => {
      for (const listener of [...listeners]) {
        listener({ ...menu, menuToken, kind: 'select', itemId: 'find', restoreFocus: true });
      }
      flush();
    };
    send(menu.menuToken + 1);
    expect(finds()).toBe(0);
    send(menu.menuToken);
    expect(finds()).toBe(1);
    expect(expanded()).toBe('false');
    expect(listeners.size).toBe(0);
  });
});

test('the menu is placed for the height of its rows', () => {
  const item = { kind: 'item', id: 'a', label: 'A' } as const;
  expect(estimateMenuHeight([item, { kind: 'separator' }, item])).toBe(99);
});

test('a tab stops counting as parked when another tab or an unmount takes its place', () => {
  const [tabId, setTabId] = createSyncedSignal('preview-1');
  const reports: Array<[string, boolean]> = [];
  const ipc: BrowserOverlayIpc = {
    setBrowserOverlayParked: async (id, parked) => {
      reports.push([id, parked]);
      return { ok: true };
    },
  };
  const view = render(() => {
    createParkedOverlayFrame({ ipc: () => ipc, tabId, parked: () => true });
    return null;
  });
  flush();
  setTabId('preview-2');
  flush();
  view.unmount();
  expect(reports).toEqual([
    ['preview-1', true],
    ['preview-1', false],
    ['preview-2', true],
    ['preview-2', false],
  ]);
});
