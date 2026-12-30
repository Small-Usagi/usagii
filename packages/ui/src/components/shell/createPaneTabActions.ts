/**
 * What a tab's right-click menu and a pane's collapse button do in the shell: move a tab to the neighbouring pane,
 * close every tab of a pane, and fold one pane away with its tabs kept.
 *
 * @invariants
 * - A browser page moves with its live native view: the tab changes owner, it is never reopened.
 * - A shell cannot move (its sessions belong to the pane), and Main's chat never leaves Main.
 * - Nothing leaves its pane before the target is known to accept it.
 * @consumers `createShellLayout.ts`
 */
import { flush } from 'solid-js';
import { PANE_BOUND_KINDS } from '../../lib/workspace-panes';
import type {
  PaneTabActions,
  PaneTabMenuActions,
  PaneTabMoveTarget,
  PaneTabState,
  RightPaneColumnState,
} from '../../primitives';
import type { PreviewTabSessionInstance } from './createShellSessions';

type TabDropTarget = {
  readonly paneId: string;
  readonly zone: 'center' | 'split-right';
};

export interface PaneTabActionDeps {
  readonly rightPanes: () => readonly RightPaneColumnState[];
  readonly narrowWindow: () => boolean;
  readonly mainTabs: () => readonly PaneTabState[];
  readonly bottomTabs: () => readonly PaneTabState[];
  readonly findPaneTab: (paneId: string, tabId: string) => PaneTabState | undefined;
  readonly previewSessionForPane: (paneId: string) => PreviewTabSessionInstance;
  /** Id the next extra right column gets. */
  readonly nextPaneId: () => string;
  readonly nextTabId: () => string;
  /** Moves a tab the same way a finished drag onto `target` does. */
  readonly dropTab: (tabId: string, sourcePaneId: string, target: TabDropTarget) => void;
  readonly appendTab: (paneId: string, tab: PaneTabState) => void;
  readonly placeTabInNewRightColumn: (tab: PaneTabState) => void;
  readonly replaceNewTab: (paneId: string, tabId: string, kind: 'preview') => void;
  readonly selectRightTab: (paneId: string, tabId: string) => void;
  readonly closeRightTab: (
    paneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ) => void;
  readonly closeMainTab: (tabId: string) => void;
  readonly closeBottomTab: (tabId: string) => void;
  readonly closeRightPane: (paneId: string) => void;
  readonly closeOrphanedBrowserTabs: () => void;
  readonly setActivePaneId: (paneId: string) => void;
  readonly canDetachTab: (paneId: string, tabId: string) => boolean;
  readonly collapsePane: (paneId: string) => void;
}

export function createPaneTabActions(deps: PaneTabActionDeps): {
  readonly paneTabActions: PaneTabActions;
  /** The same menu for the pages of a pane's embedded browser strip. */
  readonly browserTabMenu: (paneId: string) => PaneTabMenuActions;
} {
  const otherRightPane = (paneId: string): RightPaneColumnState | undefined =>
    deps.rightPanes().find((pane) => pane.id !== paneId);

  const directionFrom = (paneId: string): 'left' | 'right' =>
    deps.rightPanes().findIndex((pane) => pane.id === paneId) > 0 ? 'left' : 'right';

  const moveTarget = (paneId: string, tabId: string): PaneTabMoveTarget | undefined => {
    const tab = deps.findPaneTab(paneId, tabId);
    if (!tab || paneId === 'bottom') return undefined;
    if (paneId === 'main') {
      return tab.kind === 'chat'
        ? undefined
        : { direction: 'right', disabled: PANE_BOUND_KINDS.has(tab.kind) };
    }
    const siblings = deps.rightPanes().find((pane) => pane.id === paneId)?.tabs.length ?? 0;
    return {
      direction: directionFrom(paneId),
      disabled:
        deps.narrowWindow() ||
        // Only the shell's own browser view can change panes: its pages can be handed over.
        (tab.kind !== 'preview' && PANE_BOUND_KINDS.has(tab.kind)) ||
        (!otherRightPane(paneId) && siblings < 2),
    };
  };

  /** Brings the Browser view of a right pane to the front, opening it (and the pane) when missing. */
  const showBrowser = (paneId: string): void => {
    const pane = deps.rightPanes().find((candidate) => candidate.id === paneId);
    const existing = pane?.tabs.find((tab) => tab.kind === 'preview');
    const onlyTab = pane?.tabs.length === 1 ? pane.tabs[0] : undefined;
    if (existing) {
      deps.selectRightTab(paneId, existing.id);
    } else if (onlyTab?.kind === 'new-tab') {
      deps.selectRightTab(paneId, onlyTab.id);
      deps.replaceNewTab(paneId, onlyTab.id, 'preview');
    } else {
      const tab: PaneTabState = { id: deps.nextTabId(), kind: 'preview' };
      if (pane) deps.appendTab(paneId, tab);
      else deps.placeTabInNewRightColumn(tab);
    }
    deps.setActivePaneId(paneId);
  };

  const moveBrowserTabs = async (paneId: string, tabIds: readonly string[]): Promise<void> => {
    const from = deps.previewSessionForPane(paneId);
    const targetId = otherRightPane(paneId)?.id ?? deps.nextPaneId();
    const to = deps.previewSessionForPane(targetId);
    const selected = from.activeTabId();
    let shown = false;
    for (const tabId of tabIds) {
      await from.handOffTab(tabId, (tab) => {
        // The page arrives before its pane shows Browser: a Browser without pages would open the homepage.
        to.adoptTab(tab);
        if (shown) return;
        shown = true;
        showBrowser(targetId);
      });
    }
    // A Browser that has no page yet moves as an empty view; if specific pages were requested and
    // none were still present to hand off, leave the target pane alone.
    if (!shown) {
      if (tabIds.length > 0) return;
      showBrowser(targetId);
    }
    if (tabIds.length > 1 && selected) void to.switchTab(selected);
    if (from.tabs().length > 0) return;
    flush();
    const emptied = deps
      .rightPanes()
      .find((pane) => pane.id === paneId)
      ?.tabs.find((tab) => tab.kind === 'preview');
    if (emptied) deps.closeRightTab(paneId, emptied.id, { disposeStore: false });
  };

  const onMoveTab = (paneId: string, tabId: string): void => {
    const target = moveTarget(paneId, tabId);
    if (!target || target.disabled) return;
    if (deps.findPaneTab(paneId, tabId)?.kind === 'preview') {
      const pages = deps.previewSessionForPane(paneId).tabs();
      void moveBrowserTabs(
        paneId,
        pages.map((page) => page.tabId),
      );
      return;
    }
    const pane = paneId === 'main' ? deps.rightPanes()[0] : otherRightPane(paneId);
    deps.dropTab(
      tabId,
      paneId,
      pane ? { paneId: pane.id, zone: 'center' } : { paneId, zone: 'split-right' },
    );
  };

  // Each close reads the tabs the one before it left, so every step settles first.
  const closeEach = (tabs: readonly PaneTabState[], close: (tabId: string) => void): void => {
    for (const tab of tabs) {
      if (tab.closable === false) continue;
      close(tab.id);
      flush();
    }
  };

  const onCloseAllTabs = (paneId: string): void => {
    if (paneId === 'main') {
      closeEach(deps.mainTabs(), deps.closeMainTab);
      return;
    }
    if (paneId === 'bottom') {
      closeEach(deps.bottomTabs(), deps.closeBottomTab);
      return;
    }
    deps.closeRightPane(paneId);
    flush();
    deps.closeOrphanedBrowserTabs();
  };

  const browserMoveTarget = (paneId: string): PaneTabMoveTarget => {
    const siblings = deps.rightPanes().find((pane) => pane.id === paneId)?.tabs.length ?? 0;
    return {
      direction: directionFrom(paneId),
      disabled:
        deps.narrowWindow() ||
        (!otherRightPane(paneId) &&
          siblings < 2 &&
          deps.previewSessionForPane(paneId).tabs().length < 2),
    };
  };

  return {
    paneTabActions: {
      moveTarget,
      onMoveTab,
      canDetachTab: deps.canDetachTab,
      onCloseAllTabs,
      onCollapsePane: deps.collapsePane,
    },
    browserTabMenu: (paneId) => ({
      moveTarget: () => browserMoveTarget(paneId),
      onMoveTab: (tabId) => {
        if (browserMoveTarget(paneId).disabled) return;
        void moveBrowserTabs(paneId, [tabId]);
      },
      onCloseAllTabs: () => onCloseAllTabs(paneId),
    }),
  };
}
