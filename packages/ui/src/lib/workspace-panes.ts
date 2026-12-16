import { createSignal } from 'solid-js';
import {
  BOTTOM_DRAWER_DEFAULT_HEIGHT_PX,
  BOTTOM_DRAWER_MAX_HEIGHT_RATIO,
  BOTTOM_DRAWER_MIN_HEIGHT_PX,
} from '../primitives/bottom-drawer/BottomDrawerHost';
import type { PaneColumnState, PaneTabState } from '../primitives/split-pane/PaneContainer';
import type { PaneKind } from '../registries/paneRegistry';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

export interface BottomDrawerControllerOptions {
  readonly initialSavedTerminalHeightPx?: number;
  readonly onPersistTerminalHeight?: (heightPx: number) => void;
  readonly terminalTitle?: () => string;
}

export interface BottomDrawerController {
  readonly open: () => boolean;
  readonly tabs: () => readonly PaneTabState[];
  readonly activeTabId: () => string | null;
  readonly currentHeightPx: () => number;
  readonly savedTerminalHeightPx: () => number;
  readonly activeTab: () => PaneTabState | undefined;
  readonly setOpen: (open: boolean) => void;
  readonly selectTab: (tabId: string) => void;
  readonly closeTab: (tabId: string) => void;
  readonly spawnTab: (
    kind: PaneKind,
    title?: string,
    meta?: Readonly<Record<string, unknown>>,
  ) => string;
  /** Top app-shell Terminal button & `Ctrl+\`` state machine. */
  readonly toggleTerminalButton: (containerHeightPx?: number) => void;
  /** Drag-to-bottom-edge of Main Pane: opens at 50% (clamped to 65%) if closed, without clobbering `savedTerminalHeight`. */
  readonly openFromDragToBottomEdge: (tab: PaneTabState, containerHeightPx?: number) => void;
  /** Manual drag-resize: updates `currentHeight`; updates `savedTerminalHeight` ONLY when active tab is `'terminal'`. */
  readonly resizeHeight: (nextPx: number, commit: boolean, containerHeightPx?: number) => void;
  readonly resetHeight: () => void;
  readonly removeTabs: (tabIds: ReadonlySet<string>) => void;
  /** Moves `tabId` to `insertIndex` (an index into the list before the move, as tab-bar hit-testing reports it). */
  readonly reorderTab: (tabId: string, insertIndex: number) => void;
}

function clampHeight(px: number, containerHeightPx?: number): number {
  const maxPx =
    containerHeightPx && Number.isFinite(containerHeightPx) && containerHeightPx > 0
      ? Math.max(
          BOTTOM_DRAWER_MIN_HEIGHT_PX,
          Math.round(containerHeightPx * BOTTOM_DRAWER_MAX_HEIGHT_RATIO),
        )
      : 560;
  if (!Number.isFinite(px)) return BOTTOM_DRAWER_DEFAULT_HEIGHT_PX;
  return Math.round(Math.min(maxPx, Math.max(BOTTOM_DRAWER_MIN_HEIGHT_PX, px)));
}

/**
 * Dual-height bottom drawer controller enforcing:
 * - Isolated `savedTerminalHeight` vs active `currentHeight` (zero clobbering).
 * - Top Terminal button / `Ctrl+\`` 3-branch state machine:
 *   1. Closed -> open at `savedTerminalHeight`, reveal kept-alive `'terminal'` tab or spawn one.
 *   2. Open on non-terminal tab -> keep `currentHeight`, focus existing `'terminal'` tab or spawn one.
 *   3. Open on `'terminal'` tab -> collapse cleanly while keeping `'terminal'` tab in keep-alive.
 * - Drag-to-bottom-edge from closed opens at 50% container height (clamped to 65% max).
 * - Manual resize updates `savedTerminalHeight` ONLY when active tab kind is `'terminal'`.
 */
export function createBottomDrawerController(
  options: BottomDrawerControllerOptions = {},
): BottomDrawerController {
  const initialSaved = clampHeight(
    options.initialSavedTerminalHeightPx ?? BOTTOM_DRAWER_DEFAULT_HEIGHT_PX,
  );
  const [open, rawSetOpen] = createSignal(false, EXTERNAL_STORE_SIGNAL);
  const [savedTerminalHeight, rawSetSavedTerminalHeight] = createSignal(
    initialSaved,
    EXTERNAL_STORE_SIGNAL,
  );
  const [currentHeight, rawSetCurrentHeight] = createSignal(initialSaved, EXTERNAL_STORE_SIGNAL);
  const [tabs, rawSetTabs] = createSignal<readonly PaneTabState[]>(
    [
      {
        id: 'terminal-main',
        kind: 'terminal',
        title: options.terminalTitle?.() ?? 'Terminal',
        closable: true,
      },
    ],
    EXTERNAL_STORE_SIGNAL,
  );
  const [activeTabId, rawSetActiveTabId] = createSignal<string | null>(
    'terminal-main',
    EXTERNAL_STORE_SIGNAL,
  );

  const setOpen: typeof rawSetOpen = (next) => syncFlush(() => rawSetOpen(next));
  const setSavedTerminalHeight: typeof rawSetSavedTerminalHeight = (next) =>
    syncFlush(() => rawSetSavedTerminalHeight(next));
  const setCurrentHeight: typeof rawSetCurrentHeight = (next) =>
    syncFlush(() => rawSetCurrentHeight(next));
  const setTabs: typeof rawSetTabs = (next) => syncFlush(() => rawSetTabs(next));
  const setActiveTabId: typeof rawSetActiveTabId = (next) =>
    syncFlush(() => rawSetActiveTabId(next));

  let tabSeq = 0;

  const activeTab = (): PaneTabState | undefined => {
    const list = tabs();
    if (list.length === 0) return undefined;
    return list.find((t) => t.id === activeTabId()) ?? list[0];
  };

  const spawnTab = (
    kind: PaneKind,
    title?: string,
    meta?: Readonly<Record<string, unknown>>,
  ): string => {
    tabSeq += 1;
    const id =
      kind === 'terminal' && !tabs().some((t) => t.id === 'terminal-main')
        ? 'terminal-main'
        : `bottom-tab-${tabSeq}`;
    const nextTab: PaneTabState = {
      id,
      kind,
      title: title ?? (kind === 'terminal' ? options.terminalTitle?.() : undefined),
      meta,
      closable: true,
    };
    setTabs((prev) => [...prev, nextTab]);
    setActiveTabId(id);
    return id;
  };

  const toggleTerminalButton = (containerHeightPx?: number): void => {
    const existingTerminal = tabs().find((t) => t.kind === 'terminal');
    if (!open()) {
      setCurrentHeight(clampHeight(savedTerminalHeight(), containerHeightPx));
      if (existingTerminal) {
        setActiveTabId(existingTerminal.id);
      } else {
        spawnTab('terminal');
      }
      setOpen(true);
      return;
    }

    const current = activeTab();
    if (current?.kind === 'terminal') {
      // Toggle closed while keeping the terminal tab warm in keep-alive.
      setOpen(false);
      return;
    }

    // Already open on a non-terminal tab: do NOT resize; focus or spawn terminal at currentHeight.
    if (existingTerminal) {
      setActiveTabId(existingTerminal.id);
    } else {
      spawnTab('terminal');
    }
  };

  const openFromDragToBottomEdge = (tab: PaneTabState, containerHeightPx?: number): void => {
    const existing = tabs().find((t) => t.id === tab.id);
    if (!open()) {
      const fiftyPercent =
        containerHeightPx && Number.isFinite(containerHeightPx) && containerHeightPx > 0
          ? Math.round(containerHeightPx * 0.5)
          : 360;
      setCurrentHeight(clampHeight(fiftyPercent, containerHeightPx));
      if (!existing) {
        setTabs((prev) => [...prev, { ...tab, closable: tab.closable ?? true }]);
      }
      setActiveTabId(tab.id);
      setOpen(true);
      return;
    }

    // Already open: append/focus at currentHeight without resizing.
    if (!existing) {
      setTabs((prev) => [...prev, { ...tab, closable: tab.closable ?? true }]);
    }
    setActiveTabId(tab.id);
  };

  const resizeHeight = (nextPx: number, commit: boolean, containerHeightPx?: number): void => {
    const clamped = clampHeight(nextPx, containerHeightPx);
    setCurrentHeight(clamped);
    if (activeTab()?.kind === 'terminal') {
      setSavedTerminalHeight(clamped);
      if (commit) {
        options.onPersistTerminalHeight?.(clamped);
      }
    }
  };

  const resetHeight = (): void => {
    const def = BOTTOM_DRAWER_DEFAULT_HEIGHT_PX;
    setCurrentHeight(def);
    if (activeTab()?.kind === 'terminal') {
      setSavedTerminalHeight(def);
      options.onPersistTerminalHeight?.(def);
    }
  };

  const closeTab = (tabId: string): void => {
    const remaining = tabs().filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      setTabs([]);
      setActiveTabId(null);
      setOpen(false);
      return;
    }
    setTabs(remaining);
    if (activeTabId() === tabId) {
      setActiveTabId(remaining[0]?.id ?? null);
    }
  };

  const removeTabs = (tabIds: ReadonlySet<string>): void => {
    const remaining = tabs().filter((t) => !tabIds.has(t.id));
    if (remaining.length === 0) {
      setTabs([]);
      setActiveTabId(null);
      setOpen(false);
      return;
    }
    setTabs(remaining);
    if (!remaining.some((t) => t.id === activeTabId())) {
      setActiveTabId(remaining[0]?.id ?? null);
    }
  };

  return {
    open,
    tabs,
    activeTabId,
    currentHeightPx: currentHeight,
    savedTerminalHeightPx: savedTerminalHeight,
    activeTab,
    setOpen,
    selectTab: (tabId) => setActiveTabId(tabId),
    closeTab,
    spawnTab,
    toggleTerminalButton,
    openFromDragToBottomEdge,
    resizeHeight,
    resetHeight,
    removeTabs,
    reorderTab: (tabId, insertIndex) => setTabs((prev) => reorderTabList(prev, tabId, insertIndex)),
  };
}

/**
 * Moves the item `id` to `insertIndex`, an index into the list as it was before the move (what tab-bar
 * hit-testing reports). Returns the same array when `id` is absent or the move is a no-op.
 */
export function reorderTabList<T extends { readonly id: string }>(
  list: readonly T[],
  id: string,
  insertIndex: number,
): readonly T[] {
  const fromIdx = list.findIndex((item) => item.id === id);
  if (fromIdx === -1) return list;
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  if (!moved) return list;
  const to = Math.max(
    0,
    Math.min(next.length, insertIndex > fromIdx ? insertIndex - 1 : insertIndex),
  );
  if (to === fromIdx) return list;
  next.splice(to, 0, moved);
  return next;
}

/**
 * Pane kinds left out of every `+` spawn menu. `'chat'` has one live session, owned by the Main pane, so a second
 * chat tab would only mirror it; `'browser'` duplicates `'preview'` (same view, same label) and stays registered
 * for tabs that arrive by drop or re-attach; the rest are opened by their own entry points.
 */
export const SPAWN_MENU_HIDDEN_KINDS: ReadonlySet<PaneKind> = new Set<PaneKind>([
  'chat',
  'browser',
  'new-tab',
  'file-explorer',
  'context-inspector',
]);

/** Decision for one finished workspace drag, made before any tab leaves its source pane. */
export type WorkspaceDropPlan =
  | { readonly kind: 'reject' }
  | { readonly kind: 'select-thread'; readonly threadId: string }
  | { readonly kind: 'reorder'; readonly paneId: string; readonly insertIndex: number }
  | {
      readonly kind: 'move';
      readonly destination: 'bottom' | 'split-right' | 'split-bottom-right' | 'pane';
      readonly paneId: string;
    };

/**
 * Decides what a finished drag does. Pure, so every rejection happens before the source pane loses the tab:
 * - A session drop selects that thread in Main (the only live chat).
 * - Same pane: a tab-bar drop reorders, anything else is a no-op.
 * - `'chat'` tabs never leave Main.
 * - `split-right` needs fewer than `MAX_RIGHT_PANES` right panes; `split-bottom-right` needs exactly one.
 */
export function planWorkspaceDrop(input: {
  readonly payload:
    | { readonly type: 'tab'; readonly tabId: string; readonly sourcePaneId: string }
    | { readonly type: 'session'; readonly sessionId: string };
  readonly target: {
    readonly paneId: string;
    readonly zone:
      | 'tab-bar'
      | 'center'
      | 'split-right'
      | 'split-bottom-main'
      | 'split-bottom-right';
    readonly insertIndex?: number;
  };
  /** Kind of the dragged tab as it is now, or `undefined` when the tab no longer exists. */
  readonly movedKind: PaneKind | undefined;
  /** Right panes that exist (collapsed or not). */
  readonly rightPaneCount: number;
  readonly maxRightPanes: number;
}): WorkspaceDropPlan {
  const { payload, target, movedKind, rightPaneCount, maxRightPanes } = input;
  if (payload.type === 'session') return { kind: 'select-thread', threadId: payload.sessionId };
  if (movedKind === undefined) return { kind: 'reject' };

  const source = payload.sourcePaneId;
  if (target.zone === 'tab-bar' || target.zone === 'center') {
    if (target.paneId === source) {
      return target.zone === 'tab-bar' && target.insertIndex !== undefined
        ? { kind: 'reorder', paneId: source, insertIndex: target.insertIndex }
        : { kind: 'reject' };
    }
    if (movedKind === 'chat' && target.paneId !== 'main') return { kind: 'reject' };
    return {
      kind: 'move',
      destination: target.paneId === 'bottom' ? 'bottom' : 'pane',
      paneId: target.paneId,
    };
  }

  // Every edge split creates or fills a non-Main pane.
  if (movedKind === 'chat') return { kind: 'reject' };
  if (target.zone === 'split-bottom-main') {
    return source === 'bottom'
      ? { kind: 'reject' }
      : { kind: 'move', destination: 'bottom', paneId: 'bottom' };
  }
  if (target.zone === 'split-right') {
    return rightPaneCount < maxRightPanes
      ? { kind: 'move', destination: 'split-right', paneId: target.paneId }
      : { kind: 'reject' };
  }
  return rightPaneCount === 1
    ? { kind: 'move', destination: 'split-bottom-right', paneId: target.paneId }
    : { kind: 'reject' };
}

/** Result of clicking a session in the left sidebar. */
export type SidebarSessionClickResolution =
  | { readonly action: 'focus'; readonly paneId: string; readonly tabId: string }
  | { readonly action: 'open-in-active'; readonly paneId: string };

/**
 * Resolves a click on a sidebar session row:
 * - If `sessionId` is already open in any visible docked pane, focuses that pane & tab.
 * - Otherwise opens/switches `sessionId` in the currently focused docked pane (`activePaneId`).
 */
export function resolveSidebarSessionClick(input: {
  readonly sessionId: string;
  readonly visiblePanes: readonly PaneColumnState[];
  readonly activePaneId: string;
  readonly mainActiveThreadId?: string | null;
}): SidebarSessionClickResolution {
  for (const pane of input.visiblePanes) {
    for (const tab of pane.tabs) {
      const tabThreadId =
        typeof tab.meta?.threadId === 'string'
          ? tab.meta.threadId
          : pane.id === 'main' && tab.kind === 'chat'
            ? (input.mainActiveThreadId ?? null)
            : null;
      if (tabThreadId === input.sessionId) {
        return { action: 'focus', paneId: pane.id, tabId: tab.id };
      }
    }
  }
  const fallbackPaneId = input.visiblePanes.some((p) => p.id === input.activePaneId)
    ? input.activePaneId
    : (input.visiblePanes[0]?.id ?? 'main');
  return { action: 'open-in-active', paneId: fallbackPaneId };
}

/**
 * Computes which sessions are open in visible docked panes other than the focused pane,
 * for rendering the subtle secondary open-pane indicator in `<ThreadSidebar />`.
 */
export function collectSecondaryOpenSessionIds(input: {
  readonly visiblePanes: readonly PaneColumnState[];
  readonly activePaneId: string;
  readonly mainActiveThreadId?: string | null;
}): ReadonlySet<string> {
  const secondary = new Set<string>();
  for (const pane of input.visiblePanes) {
    if (pane.id === input.activePaneId) continue;
    const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
    if (!activeTab) continue;
    const threadId =
      typeof activeTab.meta?.threadId === 'string'
        ? activeTab.meta.threadId
        : pane.id === 'main' && activeTab.kind === 'chat'
          ? (input.mainActiveThreadId ?? null)
          : null;
    if (threadId) secondary.add(threadId);
  }
  return secondary;
}

/**
 * Resolves which existing docked pane receives re-attached tabs from a detached window.
 * Strict invariant: always returns an existing docked pane (`activePaneId` if live, else `'main'`),
 * never spawning a 4th docked pane.
 */
export function resolveReattachTargetPaneId(
  activePaneId: string | null | undefined,
  dockedPaneIds: readonly string[],
): string {
  if (activePaneId && dockedPaneIds.includes(activePaneId)) {
    return activePaneId;
  }
  return dockedPaneIds.includes('main') ? 'main' : (dockedPaneIds[0] ?? 'main');
}
