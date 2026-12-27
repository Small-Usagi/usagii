import type { Accessor, Setter } from 'solid-js';
import type { SplitPanelId } from '../../lib/workspace-layout';
import type { PaneTabState, RightPaneColumnState, RightPaneTabState } from '../../primitives';
import type { RightPaneKind } from '../../registries';

/** Minimal layout hooks required to replace a `'new-tab'` tab in place with a chosen view or URL. */
export interface ReplaceNewTabDeps {
  readonly rightPanes: Accessor<readonly RightPaneColumnState[]>;
  readonly isPrimaryPane: (paneId: string) => boolean;
  readonly primaryRootTabId: Accessor<string>;
  readonly mainTabs: Accessor<readonly PaneTabState[]>;
  readonly openSplit: (panel: SplitPanelId) => void;
  readonly setMainTabs: Setter<readonly PaneTabState[]>;
  readonly setMainActiveTabId: Setter<string>;
  readonly setPrimaryExtraTabs: Setter<readonly RightPaneTabState[]>;
  readonly setPrimaryActiveTabId: Setter<string>;
  readonly setExtraRightPane: Setter<RightPaneColumnState | null>;
  readonly setActivePaneId: Setter<string>;
  readonly closeMainTab: (tabId: string) => void;
  readonly closeRightTab: (paneId: string, tabId: string) => void;
  readonly selectRightTab: (paneId: string, tabId: string) => void;
  readonly openBrowserTab: (paneId: string, url?: string) => void;
}

/** How {@link replaceNewTab} opens the chosen view. */
export interface ReplaceNewTabOptions {
  /** Page to open, for `'preview'` in a right pane. */
  readonly url?: string;
  /** The registry entry has `allowMultiple: false`: a pane holds this view at most once. */
  readonly singleInstance?: boolean;
}

/**
 * Replaces a specific `'new-tab'` tab in place with `kind`.
 * If the pane already holds that view and may hold only one (Browser, or a single-instance kind such as Git), it
 * closes the `'new-tab'` tab and selects the existing tab instead; Browser also opens a browser tab inside it.
 */
export function replaceNewTab(
  deps: ReplaceNewTabDeps,
  paneId: string,
  tabId: string,
  kind: RightPaneKind,
  options: ReplaceNewTabOptions = {},
): void {
  const { url, singleInstance } = options;
  const reuse = kind === 'preview' || singleInstance === true;
  const findExisting = (tabs: readonly PaneTabState[] | undefined): PaneTabState | undefined =>
    reuse ? tabs?.find((t) => t.kind === kind && t.id !== tabId) : undefined;
  if (paneId === 'main') {
    const existing = findExisting(deps.mainTabs());
    if (existing) {
      deps.closeMainTab(tabId);
      deps.setMainActiveTabId(existing.id);
      deps.setActivePaneId('main');
      return;
    }
    deps.setMainTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, kind } : t)));
    deps.setMainActiveTabId(tabId);
    deps.setActivePaneId('main');
    return;
  }
  const targetPane = deps.rightPanes().find((p) => p.id === paneId);
  const existing = findExisting(targetPane?.tabs);
  if (existing) {
    deps.closeRightTab(paneId, tabId);
    if (kind === 'preview') deps.openBrowserTab(paneId, url);
    deps.selectRightTab(paneId, existing.id);
    deps.setActivePaneId(paneId);
    return;
  }
  // Before the pane shows Browser: a Browser pane without tabs opens the homepage by itself.
  if (kind === 'preview' && url) deps.openBrowserTab(paneId, url);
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
