import {
  type BootstrapSnapshot,
  BootstrapSnapshotSchema,
  type BootstrapThreadSummary,
  MAX_RIGHT_PANES,
  type PersistedBottomDrawer,
  type PersistedPane,
  STATE_SCHEMA_VERSION,
  type ThreadDraft,
  type ThreadModelConfig,
  type UiStateSnapshot,
  type WorkspaceLayoutSnapshot,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
import { DEFAULT_LAYOUT_STORAGE_KEY } from '../lib/workspace-layout';

/**
 * @primitive BootstrapHydrator
 * @invariants
 * - Hydrates workspace shell, panes, tabs, bottom drawer, sidebar state, active model config, and
 *   per-thread composer drafts in ONE synchronous pass from `BootstrapSnapshot` before shell reveal.
 * - Uses Solid 2.0 `EXTERNAL_STORE_SIGNAL` + `syncFlush()` (zero `batch()`, zero `features/*` imports).
 * - Enforces strict lazy mounting:
 *   - `shouldMountBrowserTab`: `true` ONLY for the visible active tab of a mounted pane.
 *   - `shouldSpawnTerminalTab`: `true` ONLY when `bottomDrawer.open === true` and that tab is active.
 * - Supports one-time read-only legacy `localStorage` (`usagii.layout.v1`) migration when
 *   `snapshot.needsLegacyMigration === true`; never writes back to `localStorage` (zero dual-writers).
 * @consumers `AppShell`, `StatePersister`, `<WorkspaceShell />`, `<RightSplitHost />`,
 *   `<BottomDrawerHost />`, `packages/ui/test/state-hydration.test.tsx`
 */

export interface HydratedWorkspaceState {
  readonly ready: boolean;
  readonly activeProfileId: string;
  readonly activeWorkspaceId: string | null;
  readonly activeThreadId: string | null;
  readonly uiState: UiStateSnapshot;
  readonly workspaceLayout: WorkspaceLayoutSnapshot;
  readonly threadsById: Readonly<Record<string, BootstrapThreadSummary>>;
  readonly draftsByThreadId: Readonly<Record<string, ThreadDraft>>;
  readonly activeModelConfig: ThreadModelConfig | null;
  readonly mountedBrowserTabIds: ReadonlySet<string>;
  readonly spawnedTerminalTabIds: ReadonlySet<string>;
}

export interface HydratedWorkspaceStore {
  readonly state: () => HydratedWorkspaceState | null;
  hydrate(snapshot: BootstrapSnapshot): HydratedWorkspaceState;
  markBrowserTabMounted(tabId: string): void;
  markTerminalTabSpawned(tabId: string): void;
  shouldMountBrowserTab(paneId: string, tabId: string): boolean;
  shouldSpawnTerminalTab(tabId: string): boolean;
  getDraftForThread(threadId: string): ThreadDraft | null;
  getRightPanes(): readonly PersistedPane[];
  getPrimaryPane(): PersistedPane | null;
  getBottomDrawer(): PersistedBottomDrawer | null;
}

/**
 * Computes the single-pass hydrated workspace model from a validated `BootstrapSnapshot`.
 * Pure function: produces zero background PTY spawns when the bottom drawer is closed and zero
 * inactive browser WebView2 mounts.
 */
export function hydrateFromBootstrap(snapshot: BootstrapSnapshot): HydratedWorkspaceState {
  const valid = BootstrapSnapshotSchema.parse(snapshot);
  const threadsById: Record<string, BootstrapThreadSummary> = {};
  for (const t of valid.threads) {
    threadsById[t.id] = t;
  }

  const activeThread = valid.activeThreadId ? (threadsById[valid.activeThreadId] ?? null) : null;

  // Lazy mount invariant: only the active browser/preview tab inside a mounted pane mounts at boot.
  const mountedBrowserTabIds = new Set<string>();
  for (const pane of valid.workspaceLayout.panes) {
    if (!pane.activeTabId) continue;
    const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId);
    if (activeTab && (activeTab.kind === 'browser' || activeTab.kind === 'preview')) {
      mountedBrowserTabIds.add(activeTab.id);
    }
  }

  // Lazy terminal invariant: 0 background PTYs spawned when bottom drawer is closed;
  // when open, only the focused active terminal tab spawns.
  const spawnedTerminalTabIds = new Set<string>();
  if (valid.workspaceLayout.bottomDrawer.open && valid.workspaceLayout.bottomDrawer.activeTabId) {
    const focused = valid.workspaceLayout.bottomDrawer.tabs.find(
      (t) => t.id === valid.workspaceLayout.bottomDrawer.activeTabId,
    );
    if (focused) {
      spawnedTerminalTabIds.add(focused.id);
    }
  }

  return {
    ready: true,
    activeProfileId: valid.activeProfile.id,
    activeWorkspaceId: valid.activeWorkspaceId,
    activeThreadId: valid.activeThreadId,
    uiState: valid.uiState,
    workspaceLayout: valid.workspaceLayout,
    threadsById,
    draftsByThreadId: { ...valid.draftsByThreadId },
    activeModelConfig: activeThread?.modelConfig ?? null,
    mountedBrowserTabIds,
    spawnedTerminalTabIds,
  };
}

/**
 * Creates a Solid 2.0 `EXTERNAL_STORE_SIGNAL`-backed workspace hydration store.
 */
export function createHydratedWorkspaceStore(): HydratedWorkspaceStore {
  const [state, setState] = createSignal<HydratedWorkspaceState | null>(
    null,
    EXTERNAL_STORE_SIGNAL,
  );

  function hydrate(snapshot: BootstrapSnapshot): HydratedWorkspaceState {
    const hydrated = hydrateFromBootstrap(snapshot);
    setState(hydrated);
    syncFlush();
    return hydrated;
  }

  function markBrowserTabMounted(tabId: string): void {
    const current = state();
    if (!current || current.mountedBrowserTabIds.has(tabId)) return;
    const next = new Set(current.mountedBrowserTabIds);
    next.add(tabId);
    setState({ ...current, mountedBrowserTabIds: next });
    syncFlush();
  }

  function markTerminalTabSpawned(tabId: string): void {
    const current = state();
    if (!current || current.spawnedTerminalTabIds.has(tabId)) return;
    const next = new Set(current.spawnedTerminalTabIds);
    next.add(tabId);
    setState({ ...current, spawnedTerminalTabIds: next });
    syncFlush();
  }

  function shouldMountBrowserTab(paneId: string, tabId: string): boolean {
    const current = state();
    if (!current) return false;
    if (current.mountedBrowserTabIds.has(tabId)) return true;
    const pane = current.workspaceLayout.panes.find((p) => p.id === paneId);
    return Boolean(pane && pane.activeTabId === tabId);
  }

  function shouldSpawnTerminalTab(tabId: string): boolean {
    const current = state();
    if (!current) return false;
    if (current.spawnedTerminalTabIds.has(tabId)) return true;
    const drawer = current.workspaceLayout.bottomDrawer;
    return drawer.open && drawer.activeTabId === tabId;
  }

  function getDraftForThread(threadId: string): ThreadDraft | null {
    return state()?.draftsByThreadId[threadId] ?? null;
  }

  function getRightPanes(): readonly PersistedPane[] {
    return (
      state()
        ?.workspaceLayout.panes.filter((p) => p.role === 'right')
        .slice(0, MAX_RIGHT_PANES) ?? []
    );
  }

  function getPrimaryPane(): PersistedPane | null {
    return state()?.workspaceLayout.panes.find((p) => p.role === 'primary') ?? null;
  }

  function getBottomDrawer(): PersistedBottomDrawer | null {
    return state()?.workspaceLayout.bottomDrawer ?? null;
  }

  return {
    state,
    hydrate,
    markBrowserTabMounted,
    markTerminalTabSpawned,
    shouldMountBrowserTab,
    shouldSpawnTerminalTab,
    getDraftForThread,
    getRightPanes,
    getPrimaryPane,
    getBottomDrawer,
  };
}

/**
 * One-time migration helper: reads legacy `localStorage` (`usagii.layout.v1`) when SQLite
 * `ui_state` / `workspace_layouts` are empty (`snapshot.needsLegacyMigration === true`).
 * Never writes to `localStorage`; caller persists the returned seed into SQLite via `StatePersister`.
 */
export function extractLegacyLocalStorageSeed(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  workspaceId: string,
): {
  readonly uiPatch: Partial<UiStateSnapshot>;
  readonly layout: WorkspaceLayoutSnapshot;
} | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(DEFAULT_LAYOUT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: Record<string, unknown>;
  try {
    const json = JSON.parse(raw);
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    parsed = json as Record<string, unknown>;
  } catch {
    return null;
  }

  const sidebarOpen = typeof parsed.leftOpen === 'boolean' ? parsed.leftOpen : true;
  const sidebarWidth =
    typeof parsed.leftWidthPx === 'number' && Number.isFinite(parsed.leftWidthPx)
      ? Math.max(180, Math.min(520, Math.round(parsed.leftWidthPx)))
      : 260;
  const sidebarActiveDrawer = typeof parsed.leftPanel === 'string' ? parsed.leftPanel : 'threads';
  const terminalOpen = typeof parsed.terminalOpen === 'boolean' ? parsed.terminalOpen : false;
  const savedTerminalHeight =
    typeof parsed.terminalHeightPx === 'number' && Number.isFinite(parsed.terminalHeightPx)
      ? Math.max(140, Math.min(1200, Math.round(parsed.terminalHeightPx)))
      : 220;

  return {
    uiPatch: {
      sidebarOpen,
      sidebarWidth,
      sidebarActiveDrawer,
    },
    layout: {
      schemaVersion: STATE_SCHEMA_VERSION,
      workspaceId,
      activePaneId: 'primary',
      columnWeights: [1],
      panes: [
        {
          id: 'primary',
          role: 'primary',
          tabs: [{ id: 'chat-primary', kind: 'chat', title: 'Chat' }],
          activeTabId: 'chat-primary',
        },
      ],
      bottomDrawer: {
        open: terminalOpen,
        savedTerminalHeight,
        tabs: [],
        activeTabId: null,
      },
    },
  };
}
