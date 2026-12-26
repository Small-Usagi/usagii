import type { Accessor, Setter } from 'solid-js';
import type { SplitPanelId } from '../../lib/workspace-layout';
import type { PaneTabState, RightPaneColumnState, RightPaneTabState } from '../../primitives';
import type { RightPaneKind } from '../../registries';

/** Minimal layout hooks required to replace a `'new-tab'` tab in place with a chosen view or URL. */
export interface ReplaceNewTabDeps {
  readonly rightPanes: Accessor<readonly RightPaneColumnState[]>;
  readonly isPrimaryPane: (paneId: string) => boolean;
  readonly primaryRootTabId: Accessor<string>;
  readonly openSplit: (panel: SplitPanelId) => void;
  readonly setMainTabs: Setter<readonly PaneTabState[]>;
  readonly setMainActiveTabId: Setter<string>;
  readonly setPrimaryExtraTabs: Setter<readonly RightPaneTabState[]>;
  readonly setPrimaryActiveTabId: Setter<string>;
  readonly setExtraRightPane: Setter<RightPaneColumnState | null>;
  readonly setActivePaneId: Setter<string>;
  readonly closeRightTab: (paneId: string, tabId: string) => void;
  readonly selectRightTab: (paneId: string, tabId: string) => void;
  readonly openBrowserTab: (paneId: string, url?: string) => void;
}

/**
 * Replaces a specific `'new-tab'` tab in place with `kind` (and optional `url` for `'preview'`).
 * If the target right pane already owns a `'preview'` tab and the user chooses Browser, it closes
 * the `'new-tab'` tab and opens a new browser tab inside that existing `'preview'` tab instead.
 */
export function replaceNewTab(
  deps: ReplaceNewTabDeps,
  paneId: string,
  tabId: string,
  kind: RightPaneKind,
  url?: string,
): void {
  if (paneId === 'main') {
    deps.setMainTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, kind } : t)));
    deps.setMainActiveTabId(tabId);
    deps.setActivePaneId('main');
    return;
  }
  const targetPane = deps.rightPanes().find((p) => p.id === paneId);
  if (kind === 'preview') {
    const existingPreview = targetPane?.tabs.find((t) => t.kind === 'preview' && t.id !== tabId);
    if (existingPreview) {
      deps.closeRightTab(paneId, tabId);
      deps.openBrowserTab(paneId, url);
      deps.selectRightTab(paneId, existingPreview.id);
      return;
    }
  }
  if (deps.isPrimaryPane(paneId)) {
    if (tabId === deps.primaryRootTabId()) {
      deps.openSplit(kind as SplitPanelId);
    } else {
      deps.setPrimaryExtraTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, kind } : t)));
    }
    deps.setPrimaryActiveTabId(tabId);
  } else {
    deps.setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? {
            ...prev,
            tabs: prev.tabs.map((t) => (t.id === tabId ? { ...t, kind } : t)),
            activeTabId: tabId,
          }
        : prev,
    );
  }
  deps.setActivePaneId(paneId);
  if (kind === 'preview' && url) {
    deps.openBrowserTab(paneId, url);
  }
}

/** Layout hooks required to spawn or reuse a tab inside a right split pane. */
export interface SpawnRightTabDeps extends ReplaceNewTabDeps {
  readonly setRightPanesCollapsed: Setter<boolean>;
  readonly getBrowserTabCount: (paneId: string) => number;
  readonly cleanupPreviewIfNoPaneHasPreview: () => void;
  readonly nextTabId: () => string;
}

/** Spawns (or reuses) a tab of `kind` in `paneId` and returns that tab's id. */
export function spawnRightTab(
  deps: SpawnRightTabDeps,
  paneId: string,
  kind: RightPaneKind,
): string | undefined {
  deps.setRightPanesCollapsed(false);
  const targetPane = deps.rightPanes().find((p) => p.id === paneId);
  const onlyTab = targetPane?.tabs.length === 1 ? targetPane.tabs[0] : undefined;
  const hasEmptyPreviewOnly = onlyTab?.kind === 'preview' && deps.getBrowserTabCount(paneId) === 0;
  const hasNewTabOnly = onlyTab?.kind === 'new-tab';

  if (kind === 'preview') {
    const existingPreview = targetPane?.tabs.find((t) => t.kind === 'preview');
    if (existingPreview) {
      deps.openBrowserTab(paneId);
      deps.selectRightTab(paneId, existingPreview.id);
      return existingPreview.id;
    }
    if (hasNewTabOnly && onlyTab) {
      if (deps.isPrimaryPane(paneId)) {
        deps.openSplit('preview');
        deps.setPrimaryExtraTabs([]);
        deps.setPrimaryActiveTabId(deps.primaryRootTabId());
        return deps.primaryRootTabId();
      }
      deps.setExtraRightPane((prev) =>
        prev && prev.id === paneId
          ? { ...prev, tabs: [{ ...onlyTab, kind: 'preview' }], activeTabId: onlyTab.id }
          : prev,
      );
      return onlyTab.id;
    }
  } else if (kind !== 'new-tab' && onlyTab && (hasNewTabOnly || hasEmptyPreviewOnly)) {
    if (deps.isPrimaryPane(paneId)) {
      deps.openSplit(kind as SplitPanelId);
      deps.setPrimaryExtraTabs([]);
      deps.setPrimaryActiveTabId(deps.primaryRootTabId());
      deps.cleanupPreviewIfNoPaneHasPreview();
      return deps.primaryRootTabId();
    }
    deps.setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: [{ ...onlyTab, kind }], activeTabId: onlyTab.id }
        : prev,
    );
    deps.cleanupPreviewIfNoPaneHasPreview();
    return onlyTab.id;
  }
  const newTab: RightPaneTabState = { id: deps.nextTabId(), kind };
  if (deps.isPrimaryPane(paneId)) {
    deps.setPrimaryExtraTabs((prev) => [...prev, newTab]);
    deps.setPrimaryActiveTabId(newTab.id);
    return newTab.id;
  }
  deps.setExtraRightPane((prev) =>
    prev && prev.id === paneId
      ? { ...prev, tabs: [...prev.tabs, newTab], activeTabId: newTab.id }
      : prev,
  );
  return newTab.id;
}
