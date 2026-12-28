import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  createPaneTabActions,
  type PaneTabActionDeps,
} from '../src/components/shell/createPaneTabActions';
import type { RightPaneColumnState } from '../src/primitives';
import { FadeTruncate } from '../src/primitives/controls/FadeTruncate';
import { PaneTabBar } from '../src/primitives/tabs/PaneTabBar';

afterEach(cleanup);

/** Two browser sessions and just enough shell to record what a move does, in order. */
function setup(initial: readonly RightPaneColumnState[], pages: Record<string, string[]>) {
  let panes = initial;
  const log: string[] = [];
  const session = (paneId: string) => ({
    tabs: () => (pages[paneId] ?? []).map((tabId) => ({ tabId })),
    activeTabId: () => pages[paneId]?.[0] ?? null,
    handOffTab: async (tabId: string, adopt: (tab: { tabId: string }) => void) => {
      if (!(pages[paneId] ?? []).includes(tabId)) return false;
      pages[paneId] = (pages[paneId] ?? []).filter((id) => id !== tabId);
      adopt({ tabId });
      return true;
    },
    adoptTab: (tab: { tabId: string }) => {
      pages[paneId] = [...(pages[paneId] ?? []), tab.tabId];
      log.push(`adopt ${tab.tabId} in ${paneId}`);
    },
    switchTab: async (tabId: string) => log.push(`switch ${paneId} to ${tabId}`),
  });
  const deps = {
    rightPanes: () => panes,
    narrowWindow: () => false,
    mainTabs: () => [],
    bottomTabs: () => [],
    findPaneTab: (paneId: string, tabId: string) =>
      panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId),
    previewSessionForPane: session,
    nextPaneId: () => 'secondary',
    nextTabId: () => 'new-browser',
    placeTabInNewRightColumn: (tab: RightPaneColumnState['tabs'][number]) => {
      log.push('open Browser in a new pane');
      panes = [...panes, { id: 'secondary', tabs: [tab], activeTabId: tab.id }];
    },
    selectRightTab: (paneId: string, tabId: string) => log.push(`select ${paneId}/${tabId}`),
    closeRightTab: (paneId: string, tabId: string, options?: { disposeStore?: boolean }) =>
      log.push(`close ${paneId}/${tabId} dispose=${options?.disposeStore ?? true}`),
    setActivePaneId: () => {},
  };
  return { log, pages, ...createPaneTabActions(deps as unknown as PaneTabActionDeps) };
}

const browserPane = (id: string): RightPaneColumnState => ({
  id,
  tabs: [{ id: `${id}-browser`, kind: 'preview' }],
  activeTabId: `${id}-browser`,
});

describe('moving browser pages between panes', () => {
  test('one of two pages opens a second pane, and arrives before its Browser shows', async () => {
    const s = setup([browserPane('primary')], { primary: ['a', 'b'] });
    const menu = s.browserTabMenu('primary');
    expect(menu.moveTarget?.('a')).toEqual({ direction: 'right', disabled: false });
    menu.onMoveTab?.('a');
    await Bun.sleep(0);
    expect(s.pages).toEqual({ primary: ['b'], secondary: ['a'] });
    expect(s.log).toEqual(['adopt a in secondary', 'open Browser in a new pane']);
  });

  test('the only page of the only pane cannot move', async () => {
    const s = setup([browserPane('primary')], { primary: ['a'] });
    const menu = s.browserTabMenu('primary');
    expect(menu.moveTarget?.('a')?.disabled).toBe(true);
    menu.onMoveTab?.('a');
    await Bun.sleep(0);
    expect(s.pages).toEqual({ primary: ['a'] });
    expect(s.log).toEqual([]);
  });

  test('the only page of a Browser tab can move when the pane has another tab', async () => {
    const s = setup(
      [
        {
          id: 'primary',
          tabs: [
            { id: 'primary-browser', kind: 'preview' },
            { id: 'primary-git', kind: 'git' },
          ],
          activeTabId: 'primary-browser',
        },
      ],
      { primary: ['a'] },
    );
    const menu = s.browserTabMenu('primary');
    expect(menu.moveTarget?.('a')).toEqual({ direction: 'right', disabled: false });
    menu.onMoveTab?.('a');
    await Bun.sleep(0);
    expect(s.pages).toEqual({ primary: [], secondary: ['a'] });
    expect(s.log).toEqual([
      'adopt a in secondary',
      'open Browser in a new pane',
      'close primary/primary-browser dispose=false',
    ]);
  });

  test('moving a page that already closed does not open an empty Browser in the target pane', async () => {
    const s = setup([browserPane('primary')], { primary: ['a', 'b'] });
    const menu = s.browserTabMenu('primary');
    // Simulate 'missing' not existing in primary when handOffTab runs
    menu.onMoveTab?.('missing');
    await Bun.sleep(0);
    expect(s.pages).toEqual({ primary: ['a', 'b'] });
    expect(s.log).toEqual([]);
  });

  test('the last page going left closes the emptied Browser without closing the page', async () => {
    const s = setup([browserPane('primary'), browserPane('secondary')], {
      primary: ['a'],
      secondary: ['b'],
    });
    const menu = s.browserTabMenu('secondary');
    expect(menu.moveTarget?.('b')).toEqual({ direction: 'left', disabled: false });
    menu.onMoveTab?.('b');
    await Bun.sleep(0);
    expect(s.pages.primary).toEqual(['a', 'b']);
    expect(s.log).toEqual([
      'adopt b in primary',
      'select primary/primary-browser',
      'close secondary/secondary-browser dispose=false',
    ]);
  });
});

describe('pane tab strip', () => {
  test('the + button is a FLIP item measured against its own strip, so it glides with the tabs', () => {
    const { container } = render(() => (
      <PaneTabBar
        ariaLabel="Panes"
        tabs={[{ id: 'a', kind: 'git', label: 'A' }]}
        activeTabId="a"
        spawnEntries={[{ kind: 'new-tab', label: 'New tab' }]}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawn={() => {}}
      />
    ));
    const item = container
      .querySelector('[data-pane-add-trigger="true"]')
      ?.closest<HTMLElement>('[data-flip-item]');
    expect(item?.parentElement?.className.split(' ')).toContain('ura-pane-tab-track');
    expect(item?.parentElement?.className.split(' ')).toContain('relative');
  });

  test('right-clicking a non-closable tab still opens the menu when close-all is available', () => {
    let closedAll = 0;
    const { container } = render(() => (
      <PaneTabBar
        ariaLabel="Main"
        tabs={[
          { id: 'chat', kind: 'chat', label: 'Chat', closable: false },
          { id: 'git', kind: 'git', label: 'Git' },
        ]}
        activeTabId="chat"
        spawnEntries={[]}
        tabMenu={{ onCloseAllTabs: () => (closedAll += 1) }}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawn={() => {}}
      />
    ));
    const chatTab = container.querySelector<HTMLElement>('[role="tab"]');
    expect(chatTab).not.toBeNull();
    fireEvent.contextMenu(chatTab as HTMLElement);
    const closeAllBtn = container.ownerDocument.querySelector<HTMLButtonElement>(
      '[role="menu"] [data-tab-action="close-all"]',
    );
    expect(closeAllBtn).not.toBeNull();
    fireEvent.click(closeAllBtn as HTMLButtonElement);
    expect(closedAll).toBe(1);
  });

  test('a label fades only when it does not fit, and keeps its whole text', () => {
    const width = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth');
    const label = (scrollWidth: number) => {
      Object.defineProperty(Element.prototype, 'scrollWidth', {
        configurable: true,
        get: () => scrollWidth,
      });
      const { container } = render(() => <FadeTruncate text="A long tab title" />);
      return container.querySelector('.ura-fade-truncate');
    };
    try {
      expect(label(0)?.getAttribute('data-clipped')).toBeNull();
      const clipped = label(300);
      expect(clipped?.getAttribute('data-clipped')).toBe('true');
      expect(clipped?.textContent).toBe('A long tab title');
    } finally {
      if (width) Object.defineProperty(Element.prototype, 'scrollWidth', width);
      else Reflect.deleteProperty(Element.prototype, 'scrollWidth');
    }
  });
});
