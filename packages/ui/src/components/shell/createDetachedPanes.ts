/**
 * Panes in windows of their own: moves tabs out of the main window and back, and runs each window's tab strip.
 *
 * @invariants
 * - A tab is in exactly one place. Its window exists before the tab leaves its pane, so a refused window loses nothing.
 * - The live view travels with the tab (`PaneViewKeeper`): a shell keeps running and typed text stays.
 * - Main's chat stays in Main, and a browser tab stays in its pane: its native view belongs to the main window.
 * - Closing a window, or losing it, sends its tabs back to the pane they came from; only closing a tab ends it.
 * @consumers `createShellLayout.ts`, `DetachedPanes.tsx`
 */
import { createEffect, flush } from 'solid-js';
import {
  type DetachedWindow,
  type DetachedWindowPort,
  isDetachedPaneId,
} from '../../lib/detached-pane';
import { createSyncedSignal } from '../../lib/sync-signal';
import { reorderTabList } from '../../lib/workspace-panes';
import type { PaneColumnState, PaneTabState, PaneViewKeeper } from '../../primitives';
import type { PaneKind } from '../../registries';

const STAYS_IN_MAIN_WINDOW: ReadonlySet<PaneKind> = new Set<PaneKind>([
  'chat',
  'preview',
  'browser',
]);

/** One separate window; its pane's id is the window's label. */
export interface DetachedPane extends PaneColumnState {
  readonly activeTabId: string;
  readonly window: Window;
  /** Pane the tabs came from, and go back to. */
  readonly sourcePaneId: string;
}

export interface DetachedPanesDeps {
  /** Absent outside the desktop app: nothing can be detached then. */
  readonly port: DetachedWindowPort | undefined;
  readonly views: PaneViewKeeper;
  readonly nextTabId: () => string;
  /** The docked pane's tabs and selected tab. */
  readonly dockedPane: (paneId: string) => PaneColumnState | undefined;
  /** Takes a tab out of its docked pane without ending what it shows. */
  readonly removeDockedTab: (paneId: string, tabId: string) => void;
  /** Puts tabs back into the main window, into `sourcePaneId` when it is still open. */
  readonly dockTabs: (
    tabs: readonly PaneTabState[],
    activeTabId: string,
    sourcePaneId: string,
  ) => void;
  /** Everything kept per tab id outside its view (a side chat's thread) follows the new id. */
  readonly transferTabState: (fromTabId: string, toTabId: string) => void;
  /** The user closed the tab for good. */
  readonly disposeTabState: (tabId: string) => void;
  readonly onRefused: () => void;
}

export function createDetachedPanes(deps: DetachedPanesDeps) {
  const { port } = deps;
  const [panes, setPanes] = createSyncedSignal<readonly DetachedPane[]>([]);
  /** Kind and place of the tabs closed in each window, oldest first, for as long as the window is open. */
  const closedTabs = new Map<string, { readonly kind: PaneKind; readonly at: number }[]>();

  const find = (paneId: string): DetachedPane | undefined =>
    panes().find((pane) => pane.id === paneId);

  const update = (paneId: string, change: (pane: DetachedPane) => DetachedPane): void => {
    setPanes((prev) => prev.map((pane) => (pane.id === paneId ? change(pane) : pane)));
  };

  /** Tab ids carry meaning in their pane (`primary-root`), so a tab gets a new one wherever it goes. */
  const relabel = (tab: PaneTabState): PaneTabState => {
    const id = deps.nextTabId();
    deps.views.handOver(tab.id, id);
    deps.transferTabState(tab.id, id);
    return { ...tab, id };
  };

  const canDetach = (tab: PaneTabState): boolean => !STAYS_IN_MAIN_WINDOW.has(tab.kind);

  const detachTabs = (
    sourcePaneId: string,
    tabs: readonly PaneTabState[],
    activeId: string,
  ): void => {
    if (!port || tabs.length === 0) return;
    let opened: DetachedWindow | null = null;
    try {
      opened = port.open();
    } catch (error) {
      console.warn('a separate window could not be opened', error);
    }
    if (!opened) {
      deps.onRefused();
      return;
    }
    let activeTabId: string | undefined;
    const moved = tabs.map((tab) => {
      const next = relabel(tab);
      if (tab.id === activeId) activeTabId = next.id;
      deps.removeDockedTab(sourcePaneId, tab.id);
      // Each removal reads the tabs the one before it left.
      flush();
      return next;
    });
    const pane: DetachedPane = {
      id: opened.label,
      window: opened.window,
      tabs: moved,
      activeTabId: activeTabId ?? moved[0]?.id ?? '',
      sourcePaneId,
    };
    setPanes((prev) => [...prev, pane]);
  };

  const removeWindow = (paneId: string): void => {
    closedTabs.delete(paneId);
    setPanes((prev) => prev.filter((pane) => pane.id !== paneId));
    port?.close(paneId);
  };

  /** Sends `tabIds` back to the main window, and closes the window once it is empty. */
  const bringBack = (paneId: string, tabIds: readonly string[]): void => {
    const pane = find(paneId);
    if (!pane) return;
    const leaving = pane.tabs.filter((tab) => tabIds.includes(tab.id));
    if (leaving.length === 0) return;
    let activeTabId: string | undefined;
    const docked = leaving.map((tab) => {
      const next = relabel(tab);
      if (tab.id === pane.activeTabId) activeTabId = next.id;
      return next;
    });
    dropTabs(
      paneId,
      leaving.map((tab) => tab.id),
    );
    deps.dockTabs(docked, activeTabId ?? docked[0]?.id ?? '', pane.sourcePaneId);
  };

  const dropTabs = (paneId: string, tabIds: readonly string[]): void => {
    const pane = find(paneId);
    if (!pane) return;
    const at = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
    const rest = pane.tabs.filter((tab) => !tabIds.includes(tab.id));
    if (rest.length === 0) {
      removeWindow(paneId);
      return;
    }
    const neighbour = rest[Math.min(Math.max(at, 0), rest.length - 1)]?.id ?? '';
    const activeTabId = tabIds.includes(pane.activeTabId) ? neighbour : pane.activeTabId;
    update(paneId, (prev) => ({ ...prev, tabs: rest, activeTabId }));
  };

  const closeTab = (paneId: string, tabId: string): void => {
    const tabs = find(paneId)?.tabs ?? [];
    const at = tabs.findIndex((tab) => tab.id === tabId);
    const kind = tabs[at]?.kind;
    if (kind && kind !== 'new-tab') {
      closedTabs.set(paneId, [...(closedTabs.get(paneId) ?? []), { kind, at }]);
    }
    endTab(paneId, tabId);
  };

  const endTab = (paneId: string, tabId: string): void => {
    deps.disposeTabState(tabId);
    dropTabs(paneId, [tabId]);
  };

  const bringBackAll = (paneId: string): void => {
    bringBack(paneId, find(paneId)?.tabs.map((tab) => tab.id) ?? []);
  };

  createEffect(
    () => undefined,
    () => port?.onCloseRequested(bringBackAll),
  );

  return {
    /** Absent when the app cannot open windows; the actions are left out then. */
    port,
    panes,
    find,
    canDetachTab: (paneId: string, tabId: string): boolean => {
      const tab = deps.dockedPane(paneId)?.tabs.find((candidate) => candidate.id === tabId);
      return port !== undefined && tab !== undefined && canDetach(tab);
    },
    canDetachPane: (paneId: string): boolean =>
      port !== undefined && (deps.dockedPane(paneId)?.tabs.some(canDetach) ?? false),
    detachTab: (paneId: string, tabId: string): void => {
      const tab = deps.dockedPane(paneId)?.tabs.find((candidate) => candidate.id === tabId);
      if (tab && canDetach(tab)) detachTabs(paneId, [tab], tab.id);
    },
    /** Moves every tab that can leave; a Browser tab stays behind. */
    detachPane: (paneId: string): void => {
      const pane = deps.dockedPane(paneId);
      if (pane) detachTabs(paneId, pane.tabs.filter(canDetach), pane.activeTabId ?? '');
    },
    bringBackTab: (paneId: string, tabId: string): void => bringBack(paneId, [tabId]),
    bringBackAll,
    selectTab: (paneId: string, tabId: string): void => {
      update(paneId, (pane) => ({ ...pane, activeTabId: tabId }));
    },
    closeTab,
    /** Ends a tab the user did not close, such as a side chat that became a session: there is nothing to reopen. */
    endTab,
    closeAllTabs: (paneId: string): void => {
      for (const tab of find(paneId)?.tabs ?? []) closeTab(paneId, tab.id);
    },
    spawnTab: (paneId: string, kind: PaneKind): void => {
      const id = deps.nextTabId();
      update(paneId, (pane) => ({ ...pane, tabs: [...pane.tabs, { id, kind }], activeTabId: id }));
    },
    /** Opens the kind of tab closed last in this window again, as a new view: closing ended the old one. */
    reopenTab: (paneId: string, isSingleInstance: (kind: PaneKind) => boolean): void => {
      const closed = closedTabs.get(paneId)?.pop();
      if (!closed) return;
      const { kind, at } = closed;
      const existing = isSingleInstance(kind)
        ? find(paneId)?.tabs.find((tab) => tab.kind === kind)
        : undefined;
      const id = existing?.id ?? deps.nextTabId();
      update(paneId, (pane) => ({
        ...pane,
        tabs: existing ? pane.tabs : pane.tabs.toSpliced(at, 0, { id, kind }),
        activeTabId: id,
      }));
    },
    /** Selects the tab `delta` places further, around the ends. */
    cycleTab: (paneId: string, delta: 1 | -1): void => {
      update(paneId, (pane) => {
        const at = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
        const next = pane.tabs[(at + delta + pane.tabs.length) % pane.tabs.length];
        return next ? { ...pane, activeTabId: next.id } : pane;
      });
    },
    reorderTab: (paneId: string, tabId: string, insertIndex: number): void => {
      update(paneId, (pane) => ({ ...pane, tabs: reorderTabList(pane.tabs, tabId, insertIndex) }));
    },
    /** Turns a New tab into the picked view, or shows the one already open when there may be only one. */
    replaceNewTab: (
      paneId: string,
      tabId: string,
      kind: PaneKind,
      singleInstance: boolean,
    ): void => {
      const existing = singleInstance
        ? find(paneId)?.tabs.find((tab) => tab.kind === kind && tab.id !== tabId)
        : undefined;
      if (existing) dropTabs(paneId, [tabId]);
      update(paneId, (pane) => ({
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.id === tabId ? { ...tab, kind } : tab)),
        activeTabId: existing?.id ?? tabId,
      }));
    },
    /** Brings the window holding a matching tab to the front with that tab selected; returns the tab. */
    reveal: (matches: (tab: PaneTabState) => boolean): PaneTabState | undefined => {
      for (const pane of panes()) {
        const tab = pane.tabs.find(matches);
        if (!tab) continue;
        update(pane.id, (prev) => ({ ...prev, activeTabId: tab.id }));
        port?.focus(pane.id);
        return tab;
      }
      return undefined;
    },
    owns: isDetachedPaneId,
  };
}

export type DetachedPanesController = ReturnType<typeof createDetachedPanes>;
