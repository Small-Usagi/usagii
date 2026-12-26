/**
 * Shell pane, split, drawer, drag-and-drop, and detach/reattach layout controller.
 *
 * Owns `createWorkspaceLayout`, `createBottomDrawerController`, `createSideChatLifecycle`,
 * `createBrowserShortcuts` (+ key relay), `createWorkspaceDragController`, right/main/bottom tab
 * mutation handlers, proportional column weights, and detached-window IPC coordination.
 *
 * @consumers `AppShell.tsx`, `registerShellPanes.tsx`, `registerShellModals.tsx`
 */
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { createBrowserShortcuts } from '../../lib/browser-shortcuts';
import { browserTabTitle } from '../../lib/browser-tab-title';
import type { CompactionInProgress, HydratedCompaction } from '../../lib/chat-session';
import { bindCompactSlashCommand } from '../../lib/compact-slash-command';
import { bindAppCustomSlashCommands } from '../../lib/custom-slash-commands';
import {
  type DetachedPaneIpcPort,
  type DetachedTabPayload,
  serializeTabsForDetach,
} from '../../lib/detached-pane';
import { createOrderedDraft } from '../../lib/ordered-draft';
import { connectKeyRelay } from '../../lib/preview-ipc';
import { bindShSlashCommand } from '../../lib/sh-slash-command';
import { createModelQuoteAnchor, createSideChatLifecycle } from '../../lib/side-chat-lifecycle';
import { resolveSubagentSideChatPlacement } from '../../lib/subagent-side-chat';
import {
  createLocalStorageLayoutPort,
  createWorkspaceLayout,
  isSplitPanelId,
  type LayoutStoragePort,
  type LeftPanelId,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type SplitPanelId,
} from '../../lib/workspace-layout';
import {
  collectSecondaryOpenSessionIds,
  createBottomDrawerController,
  PANE_BOUND_KINDS,
  planWorkspaceDrop,
  reorderTabList,
  resolveReattachTargetPaneId,
} from '../../lib/workspace-panes';
import {
  addColumnWeight,
  createWorkspaceDragController,
  MAX_RIGHT_PANES,
  normalizeColumnWeights,
  type PaneColumnState,
  type PaneTabState,
  type RightPaneColumnState,
  type RightPaneTabState,
  resizeMainColumn,
} from '../../primitives';
import {
  initHostViewportFreeze,
  isViewportFrozen,
  subscribeViewportRestore,
  syncViewportFreeze,
} from '../../primitives/motion';
import { spawnToast } from '../../primitives/shared';
import { type PaneKind, type RightPaneKind, slashCommandRegistry } from '../../registries';
import type { ThreadSidebarSubagents } from '../chat/ThreadSidebar';
import type { CompactionSummaryTarget } from '../chat/timeline/ContextDividers';
import type { PreviewTabSessionInstance, ShellSessions } from './createShellSessions';

export type DrawerPanel = LeftPanelId;

// Rounded so float noise from `1 - x` never reaches aria-valuemin/max.
export const CHAT_SHARE_MIN = Math.round((1 - SPLIT_RATIO_MAX) * 1000) / 1000;
export const CHAT_SHARE_MAX = Math.round((1 - SPLIT_RATIO_MIN) * 1000) / 1000;
const SPLIT_OVERLAY_BREAKPOINT_PX = 900;

export interface ShellLayoutProps {
  readonly layoutStorage?: LayoutStoragePort;
  readonly restoreSidePaneOnLaunch?: boolean;
  readonly detachedPaneIpc?: DetachedPaneIpcPort;
}

export interface CreateShellLayoutArgs {
  readonly props: ShellLayoutProps;
  readonly sessions: ShellSessions;
  readonly leaveSettingsAndClose: (then: () => void) => void;
}

export function createShellLayout(args: CreateShellLayoutArgs) {
  const { props, sessions } = args;
  const {
    i18n,
    appRpc,
    chatIpc,
    chatSession,
    chatProject,
    workspaceSession,
    contextSession,
    previewIpc,
    previewSession,
    previewTabSession,
    secondaryPreviewTabSession,
    previewSessionForPane,
    browserTabsLoaded,
    previewFindOpen,
    setPreviewFindOpen,
    focusPreviewAddress,
    terminalSessions,
    subagentSession,
    devServerStore,
    sideThreadIds,
    setSideThreadIds,
  } = sessions;

  const layout = createWorkspaceLayout({
    storage: props.layoutStorage ?? createLocalStorageLayoutPort(),
    restoreSplitOpen: props.restoreSidePaneOnLaunch === true,
  });
  createEffect(workspaceSession.activeProjectId, (id) => layout.setActiveWorkspace(id));
  const drawerPanel = (): DrawerPanel =>
    layout.leftPanel() === 'parallel' ? 'threads' : layout.leftPanel();
  const sidebarOpen = layout.leftOpen;
  const [resizing, setResizing] = createSignal(false);
  const [narrowWindow, setNarrowWindow] = createSignal(false);
  const [splitExpanded, setSplitExpanded] = createSignal(false);
  createEffect(
    () => !layout.splitOpen() || narrowWindow(),
    (mustCollapse) => {
      if (mustCollapse) setSplitExpanded(false);
    },
  );
  // Opening the left drawer while the split is expanded would keep the drawer slot hidden behind the
  // compact canvas: un-expand so the drawer is actually revealed.
  createEffect(layout.leftOpen, (leftOpen) => {
    if (leftOpen && untrack(splitExpanded)) setSplitExpanded(false);
  });
  createEffect(
    () => undefined,
    () => {
      const disposeHostFreeze = initHostViewportFreeze();
      const syncWidth = (): void => {
        if (isViewportFrozen()) return;
        setNarrowWindow(window.innerWidth < SPLIT_OVERLAY_BREAKPOINT_PX);
      };
      const onVisibilityChange = (): void => {
        if (!syncViewportFreeze()) syncWidth();
      };
      syncWidth();
      const offRestore = subscribeViewportRestore(syncWidth);
      window.addEventListener('resize', syncWidth);
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        disposeHostFreeze();
        offRestore();
        window.removeEventListener('resize', syncWidth);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    },
  );
  const leftWidthPx = layout.leftWidthPx;
  const [rightPanesCollapsed, setRightPanesCollapsed] = createSignal(false);
  const [envKind, setEnvKind] = createSignal<'local' | 'wsl'>('local');

  // Which summary the `compaction-summary` side pane shows: one cut at a turn, or the one being
  // written. A live pick follows the compaction: once it settles, the newest checkpoint shows.
  const [compactionSummaryPick, setCompactionSummaryPick] =
    createSignal<CompactionSummaryTarget | null>(null);
  const compactionSummaryView = (): {
    readonly target: CompactionSummaryTarget;
    readonly compaction: HydratedCompaction | null;
    readonly live: CompactionInProgress | null;
  } | null => {
    const pick = compactionSummaryPick();
    if (!pick) return null;
    const turns = chatSession.activeThread()?.turns ?? [];
    if (pick.kind === 'live') {
      const live = chatSession.compactionInProgress();
      if (live) return { target: pick, compaction: null, live };
      const newest = [...turns].reverse().find((turn) => turn.compaction);
      return newest?.compaction
        ? {
            target: { kind: 'turn', turnId: newest.turnId },
            compaction: newest.compaction,
            live: null,
          }
        : null;
    }
    const compaction = turns.find((turn) => turn.turnId === pick.turnId)?.compaction ?? null;
    return compaction ? { target: pick, compaction, live: null } : null;
  };
  const openCompactionSummary = (target: CompactionSummaryTarget) => {
    setCompactionSummaryPick(target);
    setRightPanesCollapsed(false);
    layout.openSplit('compaction-summary');
    // Opening onto a split that already has this pane as its root writes the same values, so the
    // split effect does not rerun; select the root tab here, as the explorer and Git openers do.
    setPrimaryActiveTabId(primaryRootTabId());
  };
  // The summary's Open beside the chat button shows as pressed only while its pane is the tab on screen.
  const visibleCompactionSummaryTarget = (): CompactionSummaryTarget | null => {
    const shown =
      layout.splitOpen() &&
      layout.splitTab() === 'compaction-summary' &&
      !rightPanesCollapsed() &&
      primaryActiveTabId() === primaryRootTabId();
    return shown ? (compactionSummaryView()?.target ?? null) : null;
  };

  // True while the right split slides over the context panel; the panel stays mounted underneath until covered.
  const [rightPaneRevealing, setRightPaneRevealing] = createSignal(false);
  const [primaryExtraTabs, setPrimaryExtraTabs] = createSignal<readonly RightPaneTabState[]>([]);
  const [primaryActiveTabId, setPrimaryActiveTabId] = createSignal<string>('primary-root');
  // Root tab id of the primary right pane: follows the promoted tab when the left pane closes so the
  // surviving pane's active view keeps its identity (no unmount/remount).
  const [primaryRootTabId, setPrimaryRootTabId] = createSignal<string>('primary-root');
  const [extraRightPane, setExtraRightPane] = createSignal<RightPaneColumnState | null>(null);
  // Pane ids follow the pane, not its position: when the first column closes while a second exists, the survivor
  // keeps its id and becomes the first column, so RightSplitHost removes (and animates out) the column that was
  // actually closed. The two ids alternate between 'primary' and 'secondary'.
  const [primaryPaneKey, setPrimaryPaneKey] = createSignal<'primary' | 'secondary'>('primary');
  const isPrimaryPane = (paneId: string): boolean => paneId === primaryPaneKey();
  const secondaryPaneKey = (): 'primary' | 'secondary' =>
    primaryPaneKey() === 'primary' ? 'secondary' : 'primary';
  createEffect(
    () => !layout.splitOpen() && !extraRightPane(),
    (allClosed) => {
      // Once the first column is gone and nothing else is open, start fresh with the canonical ids.
      if (allClosed) {
        setPrimaryPaneKey('primary');
        setPrimaryRootTabId('primary-root');
        setPrimaryActiveTabId('primary-root');
      }
    },
  );
  const [activePaneId, setActivePaneId] = createSignal<string>('main');
  const [mainTabs, setMainTabs] = createSignal<readonly PaneTabState[]>([
    { id: 'main-chat-root', kind: 'chat', closable: false, keepAlive: true },
  ]);
  const [mainActiveTabId, setMainActiveTabId] = createSignal<string>('main-chat-root');
  const mainPaneState = createMemo<PaneColumnState>(() => ({
    id: 'main',
    activeTabId: mainActiveTabId(),
    tabs: mainTabs(),
  }));

  const bottomDrawer = createBottomDrawerController({
    initialHeightPx: layout.terminalHeightPx(),
    onPersistHeight: (heightPx) => layout.setTerminalHeightPx(heightPx, true),
    terminalTitle: () => i18n.t('git.terminal.toggle'),
  });
  // Keep bottomDrawer.open in sync when layout.terminalOpen changes externally (e.g. persisted snapshot / project switch).
  createEffect(
    () => layout.terminalOpen(),
    (isOpen) => {
      queueMicrotask(() => {
        if (isOpen !== bottomDrawer.open()) {
          bottomDrawer.setOpen(isOpen);
        }
      });
    },
  );
  let nextPaneTabSeq = 0;

  const [columnWeights, setColumnWeights] = createSignal<readonly number[]>([1]);

  const rightPanes = createMemo<readonly RightPaneColumnState[]>(() => {
    const panes: RightPaneColumnState[] = [];
    if (layout.splitOpen()) {
      const storedTab = layout.splitTab();
      const rootTab: RightPaneTabState = {
        id: primaryRootTabId(),
        kind: storedTab === 'parallel' ? 'git' : storedTab,
        closable: true,
      };
      const tabs = [rootTab, ...primaryExtraTabs()];
      panes.push({
        id: primaryPaneKey(),
        activeTabId: primaryActiveTabId(),
        tabs,
        flexGrow: 1,
      });
    }
    const secondary = extraRightPane();
    if (secondary && secondary.tabs.length > 0) {
      panes.push(secondary);
    }
    return panes.slice(0, MAX_RIGHT_PANES);
  });

  const visibleRightPanes = createMemo<readonly RightPaneColumnState[]>(() =>
    rightPanesCollapsed() ? [] : rightPanes(),
  );

  /** Closes one Side chat right-pane tab (if still open), so Promote leaves no stray pane. */
  function closeSideChatTab(tabId: string): void {
    for (const pane of rightPanes()) {
      if (pane.tabs.some((candidate) => candidate.id === tabId)) {
        handleCloseRightTab(pane.id, tabId);
        return;
      }
    }
  }
  // Every Side chat tab lives on its own engine thread in this session, with an optional quoted passage.
  // Lifecycle, promotion draft preservation, tab-move store transfer, and cleanup live in side-chat-lifecycle.ts.
  const sideChatLifecycle = createSideChatLifecycle({
    ipc: chatIpc,
    chatSession,
    closeSideChatTab,
    openSideChatTab: (existingTabId) => openSideChatTab(existingTabId),
    onThreadCreated: async (threadId) => {
      setSideThreadIds((prev) => [...prev.slice(-14), threadId]);
      const rootPath = workspaceSession.activeWorktreePath();
      if (!rootPath) return;
      await chatIpc.setThreadWorktree(threadId, rootPath);
    },
  });

  // Proportional docked 1D horizontal column count (1 Main + up to 2 Right columns = 3 columns max).
  const dockedHorizontalColumnCount = createMemo(() => {
    const rightCount = visibleRightPanes().length;
    if (rightCount === 0 || narrowWindow()) return 1;
    return Math.min(3, 1 + rightCount);
  });

  let splitRowRef: HTMLDivElement | undefined;
  const [stageEl, setStageEl] = createSignal<HTMLDivElement | undefined>(undefined);
  const stageRef = (el: HTMLDivElement | undefined): void => {
    splitRowRef = el;
    setStageEl(el);
  };
  // Observed (not measured during render) so the drawer's 65% cap follows window resizes.
  const [stageHeightPx, setStageHeightPx] = createSignal<number | undefined>(undefined);
  createEffect(
    () => stageEl(),
    (el) => {
      if (!el || typeof ResizeObserver === 'undefined') return;
      const syncHeight = (): void => {
        if (isViewportFrozen()) return;
        const h = el.getBoundingClientRect().height;
        if (h > 0) setStageHeightPx(h);
      };
      syncHeight();
      const observer = new ResizeObserver(syncHeight);
      observer.observe(el);
      const offRestore = subscribeViewportRestore(syncHeight);
      return () => {
        observer.disconnect();
        offRestore();
      };
    },
  );
  const mainStageHeightPx = (): number | undefined =>
    stageHeightPx() ?? (splitRowRef?.getBoundingClientRect().height || undefined);

  // Width available to Main Chat + the right split, excluding the open sidebar (the canvas reserves the
  // sidebar's width through its flex-basis, so weights apply to what is left).
  const splitContentWidthPx = (): number | undefined => {
    const rect = splitRowRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return undefined;
    const sidebarPx = sidebarOpen() ? leftWidthPx() : 0;
    return Math.max(0, rect.width - sidebarPx);
  };

  const nextColumnWeights = (
    prev: readonly number[],
    count: number,
    ratio: number,
  ): readonly number[] => {
    if (count <= 1) return [1];
    if (count === 2) return normalizeColumnWeights([1 - ratio, ratio]);
    if (prev.length === 3) return prev;
    const base = prev.length === 2 ? prev : [1 - ratio, ratio];
    return addColumnWeight(base, { stageWidthPx: splitContentWidthPx() });
  };
  // Synchronize columnWeights whenever docked horizontal column count or persisted splitRatio changes.
  createEffect(
    () => ({ count: dockedHorizontalColumnCount(), ratio: layout.splitRatio() }),
    ({ count, ratio }) => {
      setColumnWeights((prev) => nextColumnWeights(prev, count, ratio));
    },
  );
  // The stored weights catch up one update after the column count changes; render from weights that
  // already match the count so a reopening split never mounts with stale shares (its slide measures them).
  const liveColumnWeights = createMemo((): readonly number[] => {
    const weights = columnWeights();
    const count = dockedHorizontalColumnCount();
    return weights.length === count
      ? weights
      : nextColumnWeights(weights, count, layout.splitRatio());
  });

  // The splitter value is the chat share so ArrowRight/drag right move the divider right; the store keeps the split share.
  const isSideBySideSplit = (): boolean => visibleRightPanes().length > 0 && !narrowWindow();
  const isSplitExpanded = (): boolean => isSideBySideSplit() && splitExpanded();
  const toggleSplitExpand = (): void => {
    if (isSideBySideSplit()) setSplitExpanded((prev) => !prev);
  };
  // Expanded is a property of the open split: closing every pane ends it, so reopening never starts focused.
  createEffect(
    () => visibleRightPanes().length,
    (count) => {
      if (count === 0) setSplitExpanded(false);
    },
  );
  const chatShare = (): number => {
    const weights = liveColumnWeights();
    if (weights.length > 1) return weights[0] ?? 1 - layout.splitRatio();
    return 1 - layout.splitRatio();
  };
  const rightContainerFlexGrow = (): number => {
    const weights = liveColumnWeights();
    if (weights.length > 1) {
      return weights.slice(1).reduce((sum, w) => sum + w, 0);
    }
    return layout.splitRatio();
  };
  // The sidebar sits inside the canvas, so the canvas reserves its live width as flex-basis: the
  // sidebar takes its own column and Main Chat + the right split share what remains.
  const chatStyle = (): JSX.CSSProperties =>
    isSplitExpanded()
      ? {}
      : {
          'flex-basis': 'var(--ura-sidebar-reveal, 0px)',
          ...(isSideBySideSplit() ? { 'flex-grow': chatShare() } : {}),
        };
  const chatShareAt = (clientX: number): number => {
    const rect = splitRowRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return chatShare();
    const sidebarPx = sidebarOpen() ? leftWidthPx() : 0;
    const contentWidth = Math.max(1, rect.width - sidebarPx);
    return (clientX - rect.left - sidebarPx) / contentWidth;
  };
  const setMainColumnShare = (next: number, commit: boolean): void => {
    const weights = resizeMainColumn(liveColumnWeights(), next, splitContentWidthPx());
    setColumnWeights(weights);
    layout.setSplitRatio(1 - (weights[0] ?? next), commit);
  };
  const resetColumnShare = (): void => {
    setColumnWeights((prev) => normalizeColumnWeights(prev.map(() => 1)));
    layout.resetSplitRatio();
  };
  const resizeExtraRightPane = (paneId: string, flexGrow: number): void => {
    setExtraRightPane((prev) => (prev && prev.id === paneId ? { ...prev, flexGrow } : prev));
  };
  const resetExtraRightPaneSize = (paneId: string): void => {
    setExtraRightPane((prev) => (prev && prev.id === paneId ? { ...prev, flexGrow: 1 } : prev));
  };

  const handleToggleTerminalButton = (): void => {
    bottomDrawer.toggleTerminalButton(mainStageHeightPx());
    layout.setTerminalOpen(bottomDrawer.open());
  };
  /** `distro`: run it inside WSL. Otherwise it is a Windows command, also while a WSL project is open. */
  const openTerminalForCommand = (command: string, distro?: string): void => {
    const here = sessions.distroOf(sessions.chatProject.root());
    const place = distro
      ? {
          cwd:
            sessions.workspaceSession.projects().find((item) => item.distro === distro)?.rootPath ??
            null,
          distro,
        }
      : here
        ? { cwd: null }
        : undefined;
    // A terminal that is already open may be waiting for input, e.g. an earlier sign-in asking for its code. The
    // command would be typed in there as the answer, so it always gets a terminal of its own.
    const others = terminalSessions.sessions().length > 0;
    if (!bottomDrawer.open()) handleToggleTerminalButton();
    void (async () => {
      if (others || place || !terminalSessions.active()) {
        if ((await terminalSessions.create(null, place)) === null) return;
        // Allow newly spawned ConPTY shell prompt to initialize before sending the login command.
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      terminalSessions.sendInput(`${command}\r`);
    })();
  };
  const focusTerminalPty = (ptyId: string, label?: string): void => {
    if (!bottomDrawer.open()) handleToggleTerminalButton();
    const termTab = bottomDrawer.tabs().find((t) => t.kind === 'terminal');
    if (termTab) bottomDrawer.selectTab(termTab.id);
    void terminalSessions.attach(ptyId, {
      ...(label ? { label } : {}),
      select: true,
    });
  };
  const openTerminalAndEnsureSession = (): void => {
    if (!bottomDrawer.open()) handleToggleTerminalButton();
    if (!terminalSessions.active()) void terminalSessions.create();
  };

  const unbindShSlashCommand = bindShSlashCommand({
    registry: slashCommandRegistry,
    openTerminalDrawer: () => {
      if (!bottomDrawer.open()) handleToggleTerminalButton();
      const termTab = bottomDrawer.tabs().find((t) => t.kind === 'terminal');
      if (termTab) bottomDrawer.selectTab(termTab.id);
    },
    terminalSessions,
    getDefaultEnvKind: () => {
      const distro = workspaceSession
        .projects()
        .find((p) => p.projectId === workspaceSession.activeProjectId())?.distro;
      return distro ? 'wsl' : 'windows';
    },
    t: (key, params) => i18n.t(key, params),
  });
  onCleanup(unbindShSlashCommand);
  onCleanup(
    bindCompactSlashCommand({
      registry: slashCommandRegistry,
      activeThreadId: chatSession.activeThreadId,
      compact: contextSession.compactThread,
      busy: contextSession.compacting,
      t: (key) => i18n.t(key),
      notify: (tone, message) => {
        spawnToast(tone, message);
      },
    }),
  );
  onCleanup(
    bindAppCustomSlashCommands({
      registry: slashCommandRegistry,
      rpc: appRpc,
      project: chatProject.root,
      typingCommand: () => {
        const first = chatSession.currentDraft().parts[0];
        return first?.kind === 'text' && /^\s*[/\uff0f]/.test(first.text);
      },
      sendPrompt: (prompt) => {
        const replace = () => createOrderedDraft(prompt);
        const key = chatSession.currentDraftKey?.();
        if (key !== undefined && chatSession.updateDraftForKey) {
          chatSession.updateDraftForKey(key, replace);
        } else {
          chatSession.updateDraftForThread?.(chatSession.activeThreadId(), replace);
        }
        return chatSession.sendCurrentDraft();
      },
      t: (key) => i18n.t(key),
    }),
  );

  const isPanePreviewActive = (paneId: 'primary' | 'secondary'): boolean =>
    visibleRightPanes().some((pane) => {
      if (pane.id !== paneId) return false;
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'preview';
    });

  const isActivePreviewTabVisible = (): boolean =>
    isPanePreviewActive('primary') || isPanePreviewActive('secondary');

  const shouldOpenPrimaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('primary'),
  );
  createEffect(shouldOpenPrimaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && previewTabSession.tabs().length === 0) {
      void previewTabSession.ensureHomepageTab();
    }
  });

  const shouldOpenSecondaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('secondary'),
  );
  createEffect(shouldOpenSecondaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && secondaryPreviewTabSession.tabs().length === 0) {
      void secondaryPreviewTabSession.ensureHomepageTab();
    }
  });

  const browserLabeledPanes = createMemo(() =>
    visibleRightPanes().map((pane) => {
      const title = browserTabTitle(
        previewSessionForPane(pane.id).activeTab(),
        i18n.t('shell.view.browser'),
      );
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.kind === 'preview' ? { ...tab, title } : tab)),
      };
    }),
  );

  const toggleSidePanes = (): void => {
    if (rightPanes().length > 0) {
      setRightPanesCollapsed((prev) => !prev);
    } else {
      setRightPanesCollapsed(false);
      layout.openSplit('new-tab');
    }
  };
  const openSplitPane = (panel: SplitPanelId): void => {
    setRightPanesCollapsed(false);
    layout.openSplit(panel);
  };
  const openFileInRightSplit = (relPath: string): void => {
    void workspaceSession.openExplorerFile(relPath).then((ok) => {
      if (!ok) {
        spawnToast('error', i18n.t('git.explorer.previewFailed'));
        return;
      }
      setRightPanesCollapsed(false);
      layout.openSplit('file-explorer');
      setPrimaryActiveTabId(primaryRootTabId());
    });
  };
  const gitChangesVisible = (): boolean =>
    visibleRightPanes().some((pane) => {
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'git';
    });
  const showGitChangesPane = (): void => {
    setRightPanesCollapsed(false);
    layout.openSplit('git');
  };

  // Session setters flush synchronously, so they run in the apply phase, never in a tracked callback.
  createEffect(
    () => [isPanePreviewActive('primary'), isPanePreviewActive('secondary')] as const,
    ([primaryActive, secondaryActive]) => {
      if (!primaryActive) {
        previewTabSession.setCovered(true);
      }
      if (!secondaryActive) {
        secondaryPreviewTabSession.setCovered(true);
      }
      if (!primaryActive && !secondaryActive) {
        previewSession.setCoveredByOverlay(true);
      }
    },
  );

  createEffect(
    () => [layout.splitOpen(), layout.splitTab()] as const,
    ([open]) => {
      if (open) {
        setPrimaryActiveTabId(primaryRootTabId());
      } else {
        setPrimaryExtraTabs([]);
        setExtraRightPane(null);
        setRightPanesCollapsed(false);
      }
    },
  );

  // Chords act on the browser that is showing: the first column (in visual order) whose active tab
  // is a browser, so a lone browser in the second pane is not driven through the first pane's session.
  const shortcutPreviewSession = (): PreviewTabSessionInstance => {
    const pane = visibleRightPanes().find(
      (p) => (p.id === 'primary' || p.id === 'secondary') && isPanePreviewActive(p.id),
    );
    return pane ? previewSessionForPane(pane.id) : previewTabSession;
  };
  const browserShortcuts = createBrowserShortcuts({
    session: shortcutPreviewSession,
    actions: {
      focusAddress: () => focusPreviewAddress(),
      openFind: () => setPreviewFindOpen(true),
      closeFind: () => setPreviewFindOpen(false),
      isFindOpen: previewFindOpen,
    },
    layout: {
      toggleLeft: () => layout.toggleLeft(),
      toggleTerminal: () => handleToggleTerminalButton(),
      toggleInspector: toggleSidePanes,
      toggleSplit: () => {
        setRightPanesCollapsed(false);
        layout.toggleSplit();
      },
      toggleSplitExpand,
    },
  });
  createEffect(
    () => undefined,
    () => {
      let disconnectRelay: (() => void) | undefined;
      let relayDisposed = false;
      void connectKeyRelay(previewIpc, browserShortcuts)
        .then((disconnect) => {
          if (relayDisposed) disconnect();
          else disconnectRelay = disconnect;
        })
        .catch(() => undefined);
      return () => {
        relayDisposed = true;
        disconnectRelay?.();
      };
    },
  );

  const openDrawer = (panel: DrawerPanel): void => layout.openLeftPanel(panel);

  const handleSelectRightTab = (paneId: string, tabId: string): void => {
    if (isPrimaryPane(paneId)) {
      setPrimaryActiveTabId(tabId);
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId ? { ...prev, activeTabId: tabId } : prev,
    );
  };

  const cleanupPreviewIfNoPaneHasPreview = (): void => {
    let anyHasPreview = false;
    for (const paneId of ['primary', 'secondary'] as const) {
      const hasPreview = rightPanes().some(
        (p) => p.id === paneId && p.tabs.some((t) => t.kind === 'preview'),
      );
      if (hasPreview) {
        anyHasPreview = true;
      } else {
        const paneSession = previewSessionForPane(paneId);
        paneSession.setCovered(true);
        for (const tab of [...paneSession.tabs()]) {
          void paneSession.closeTab(tab.tabId);
        }
      }
    }
    if (!anyHasPreview) {
      previewSession.setCoveredByOverlay(true);
    }
  };

  const closeRightPane = (paneId: string, options?: { readonly disposeStore?: boolean }): void => {
    // A tab move closes its source pane without dropping the store it is about to transfer, and
    // `handleCloseRightTab` has already handled the closing tab itself.
    if (options?.disposeStore !== false) {
      for (const tab of rightPanes().find((pane) => pane.id === paneId)?.tabs ?? []) {
        sideChatLifecycle.disposeSideChatStore(tab.id);
      }
    }
    // Keep the split direction while the closing column animates out (a lone column looks the same in
    // either direction); the next split sets it explicitly.
    if (isPrimaryPane(paneId)) {
      const secondary = extraRightPane();
      if (secondary && secondary.tabs.length > 0) {
        const [promoted, ...rest] = secondary.tabs;
        // The survivor keeps its own id so its slot stays put and the closed column is the one removed.
        setPrimaryPaneKey(secondary.id === 'secondary' ? 'secondary' : 'primary');
        setExtraRightPane(null);
        setPrimaryExtraTabs(rest);
        if (promoted) {
          setPrimaryActiveTabId(secondary.activeTabId || promoted.id);
          setPrimaryRootTabId(promoted.id);
          layout.openSplit(promoted.kind as SplitPanelId);
        }
      } else {
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId('primary-root');
        setPrimaryRootTabId('primary-root');
        layout.closeSplit();
      }

      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane(null);
    cleanupPreviewIfNoPaneHasPreview();
  };

  const handleCloseRightTab = (
    paneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): void => {
    const closingPane = rightPanes().find((p) => p.id === paneId);
    const closingTab = closingPane?.tabs.find((t) => t.id === tabId);
    if (closingTab?.kind === 'preview') {
      const tid = chatSession.activeThreadId() ?? 'default';
      for (const target of devServerStore.activeTargets()) {
        if (target.kind === 'web' && target.detectedPort !== undefined) {
          devServerStore.recordPreviewDismissed(tid, target.detectedPort);
        }
      }
    }
    if (options?.disposeStore !== false) {
      sideChatLifecycle.disposeSideChatStore(tabId);
    }
    if (isPrimaryPane(paneId)) {
      if (tabId === primaryRootTabId()) {
        const extras = primaryExtraTabs();
        if (extras.length > 0) {
          const [nextRoot, ...rest] = extras;
          setPrimaryExtraTabs(rest);
          if (nextRoot) {
            setPrimaryRootTabId(nextRoot.id);
            setPrimaryActiveTabId(nextRoot.id);
            layout.openSplit(nextRoot.kind as SplitPanelId);
          }
          cleanupPreviewIfNoPaneHasPreview();
        } else {
          closeRightPane(primaryPaneKey(), options);
        }
        return;
      }
      const nextExtras = primaryExtraTabs().filter((t) => t.id !== tabId);
      setPrimaryExtraTabs(nextExtras);
      if (primaryActiveTabId() === tabId) {
        setPrimaryActiveTabId(primaryRootTabId());
      }
      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane((prev) => {
      if (!prev || prev.id !== paneId) return prev;
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId);
      if (nextTabs.length === 0) {
        return null;
      }
      return {
        ...prev,
        tabs: nextTabs,
        activeTabId: prev.activeTabId === tabId ? (nextTabs[0]?.id ?? null) : prev.activeTabId,
      };
    });
    cleanupPreviewIfNoPaneHasPreview();
  };

  /** Spawns (or reuses) a tab of `kind` in `paneId` and returns that tab's id. Read it from here, not from `rightPanes()`: the memo has not recomputed yet. */
  const handleSpawnRightTab = (paneId: string, kind: RightPaneKind): string | undefined => {
    setRightPanesCollapsed(false);
    const targetPane = rightPanes().find((p) => p.id === paneId);
    const onlyTab = targetPane?.tabs.length === 1 ? targetPane.tabs[0] : undefined;
    const paneSession = previewSessionForPane(paneId);
    const hasEmptyPreviewOnly = onlyTab?.kind === 'preview' && paneSession.tabs().length === 0;
    const hasNewTabOnly = onlyTab?.kind === 'new-tab';

    if (kind === 'preview') {
      const existingPreview = targetPane?.tabs.find((t) => t.kind === 'preview');
      if (existingPreview) {
        void paneSession.openTab();
        handleSelectRightTab(paneId, existingPreview.id);
        return existingPreview.id;
      }
      if (hasNewTabOnly && onlyTab) {
        if (isPrimaryPane(paneId)) {
          layout.openSplit('preview');
          setPrimaryExtraTabs([]);
          setPrimaryActiveTabId(primaryRootTabId());
          return primaryRootTabId();
        }
        setExtraRightPane((prev) =>
          prev && prev.id === paneId
            ? { ...prev, tabs: [{ ...onlyTab, kind: 'preview' }], activeTabId: onlyTab.id }
            : prev,
        );
        return onlyTab.id;
      }
    } else if (onlyTab && (hasNewTabOnly || hasEmptyPreviewOnly)) {
      if (isPrimaryPane(paneId)) {
        layout.openSplit(kind as SplitPanelId);
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId(primaryRootTabId());
        cleanupPreviewIfNoPaneHasPreview();
        return primaryRootTabId();
      }
      setExtraRightPane((prev) =>
        prev && prev.id === paneId
          ? { ...prev, tabs: [{ ...onlyTab, kind }], activeTabId: onlyTab.id }
          : prev,
      );
      cleanupPreviewIfNoPaneHasPreview();
      return onlyTab.id;
    }
    nextPaneTabSeq += 1;
    const newTab: RightPaneTabState = { id: `split-tab-${nextPaneTabSeq}`, kind };
    if (isPrimaryPane(paneId)) {
      setPrimaryExtraTabs((prev) => [...prev, newTab]);
      setPrimaryActiveTabId(newTab.id);
      return newTab.id;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: [...prev.tabs, newTab], activeTabId: newTab.id }
        : prev,
    );
    return newTab.id;
  };

  const handleSplitRightPane = (fromPaneId?: string): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    setRightPanesCollapsed(false);
    // The first right column is always the persisted split, never a lone `extraRightPane` (which a later split or
    // edge drop would overwrite).
    if (!layout.splitOpen()) {
      layout.openSplit('new-tab');
      setPrimaryExtraTabs([]);
      setPrimaryActiveTabId(primaryRootTabId());
      setActivePaneId(primaryPaneKey());
      return;
    }
    const sourceId = fromPaneId ?? primaryPaneKey();
    const sourcePane = rightPanes().find((p) => p.id === sourceId);
    if (sourcePane && sourcePane.tabs.length > 1) {
      const activeTab =
        sourcePane.tabs.find((t) => t.id === sourcePane.activeTabId) ?? sourcePane.tabs.at(-1);
      if (activeTab) {
        handleCloseRightTab(sourceId, activeTab.id, { disposeStore: false });
        setExtraRightPane({
          id: secondaryPaneKey(),
          activeTabId: activeTab.id,
          tabs: [activeTab],
          flexGrow: 1,
        });

        return;
      }
    }
    nextPaneTabSeq += 1;
    const tabId = `split-tab-${nextPaneTabSeq}`;
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: tabId,
      tabs: [{ id: tabId, kind: 'new-tab' }],
      flexGrow: 1,
    });
  };

  const splitRightFromPalette = (paneId: string): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    setRightPanesCollapsed(false);
    if (rightPanes().length === 0) {
      layout.openSplit(paneId as SplitPanelId);
      setPrimaryExtraTabs([]);
      setPrimaryActiveTabId(primaryRootTabId());
      return;
    }
    nextPaneTabSeq += 1;
    const tabId = `split-tab-${nextPaneTabSeq}`;
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: tabId,
      tabs: [{ id: tabId, kind: paneId as RightPaneKind }],
      flexGrow: 1,
    });
  };

  const activeSubagentSideChatId = (): string | null => {
    const isPaneVisible = visibleRightPanes().some((pane) => {
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'subagent-chat';
    });
    return isPaneVisible ? subagentSession.activeSideChatRunId() : null;
  };

  const openSubagentSideChat = (runId: string): void => {
    subagentSession.openSideChat(runId);
    setRightPanesCollapsed(false);
    const placement = resolveSubagentSideChatPlacement(rightPanes());
    if (placement.action === 'select') {
      handleSelectRightTab(placement.paneId, placement.tabId);
    } else if (placement.action === 'spawn-tab') {
      handleSpawnRightTab(placement.paneId, 'subagent-chat');
    } else {
      setPrimaryActiveTabId(primaryRootTabId());
      layout.openSplit('subagent-chat');
    }
  };

  // Main holds the one live chat session, so opening a session (click or drop) always shows it there.
  // Brings Main's chat tab to the front, so a picked or newly started session is what shows.
  const showMainChat = (): void => {
    const chatTab = mainTabs().find((t) => t.kind === 'chat');
    if (chatTab) setMainActiveTabId(chatTab.id);
    setActivePaneId('main');
  };
  const selectThreadInMain = (threadId: string): void => {
    showMainChat();
    void chatSession.selectThread(threadId);
  };
  const handleSidebarSessionClick = (sessionId: string): void => selectThreadInMain(sessionId);

  const openNotifiedChat = (threadId: string): void => {
    // A side chat is already on screen in its own pane.
    if (sideThreadIds().includes(threadId)) return;
    args.leaveSettingsAndClose(() => {
      selectThreadInMain(threadId);
    });
  };

  /**
   * The sessions pane's nested subagent rows. Opening another session's run switches Main to that
   * session first; `keepSideChatAcrossSwitch` stops the switch from closing the run again.
   */
  const sidebarSubagents: ThreadSidebarSubagents = {
    runsFor: (threadId) => subagentSession.runsForThread(threadId),
    load: (threadId) => void subagentSession.loadThread(threadId),
    activeRunId: () => activeSubagentSideChatId(),
    open: (threadId, runId) => {
      if (chatSession.activeThreadId() !== threadId) {
        subagentSession.keepSideChatAcrossSwitch(threadId, runId);
        handleSidebarSessionClick(threadId);
      }
      openSubagentSideChat(runId);
    },
  };

  /**
   * Opens a new Side chat tab in the right split (opening the split if closed) and returns its tab
   * id so callers (UI buttons, "By the way…", AI model tools) can address its `SideThreadStore`.
   * With `existingTabId` still open, focuses that tab instead.
   */
  const openSideChatTab = (existingTabId?: string): string => {
    setRightPanesCollapsed(false);
    const panes = rightPanes();
    if (existingTabId) {
      const owner = panes.find((pane) => pane.tabs.some((tab) => tab.id === existingTabId));
      if (owner) {
        handleSelectRightTab(owner.id, existingTabId);
        return existingTabId;
      }
    }
    if (panes.length === 0) {
      const rootId = primaryRootTabId();
      setPrimaryActiveTabId(rootId);
      layout.openSplit('side-chat');
      return rootId;
    }
    const targetPaneId = panes[0]?.id ?? primaryPaneKey();
    // The spawned id, not `rightPanes()`: the memo still holds the pre-spawn panes here.
    return handleSpawnRightTab(targetPaneId, 'side-chat') ?? primaryActiveTabId();
  };

  /** Focuses the Side chat tab whose thread is `threadId`, if one is open; returns its tab id. */
  const focusSideChatTabForThread = (threadId: string): string | null => {
    for (const pane of rightPanes()) {
      for (const tab of pane.tabs) {
        if (
          tab.kind === 'side-chat' &&
          sideChatLifecycle.getSideChatStore(tab.id).threadId() === threadId
        ) {
          setRightPanesCollapsed(false);
          handleSelectRightTab(pane.id, tab.id);
          return tab.id;
        }
      }
    }
    return null;
  };

  // "By the way…" on a passage in Main opens a Side chat tab quoting it (or focuses the tab already
  // quoting that passage); the tab keeps the passage as its own anchor.
  createEffect(
    () => chatSession.sideChat().anchor,
    (anchor) => sideChatLifecycle.syncQuoteAnchor(anchor),
  );

  // AI model MCP tools (`open_side_chat`, `send_side_chat`, `open_subagent_pane`) push
  // `sidechat.pane.action` frames so the shell opens/focuses the matching component-kit pane and
  // adopts the engine thread id.
  onCleanup(
    chatIpc.subscribeSideChatPaneAction?.((payload) => {
      if (payload.action === 'open_subagent_pane') {
        if (payload.runId) {
          openSubagentSideChat(payload.runId);
          return;
        }
        setRightPanesCollapsed(false);
        const placement = resolveSubagentSideChatPlacement(rightPanes());
        if (placement.action === 'select') {
          handleSelectRightTab(placement.paneId, placement.tabId);
        } else if (placement.action === 'spawn-tab') {
          handleSpawnRightTab(placement.paneId, 'subagent-chat');
        } else {
          setPrimaryActiveTabId(primaryRootTabId());
          layout.openSplit('subagent-chat');
        }
        return;
      }
      if (payload.action === 'open_side_chat') {
        const tabId = openSideChatTab();
        const store = sideChatLifecycle.getSideChatStore(tabId);
        // The model's optional `quote` is pinned on top of the new tab like a "By the way…" passage.
        sideChatLifecycle.setSideChatAnchor(
          tabId,
          payload.quote ? createModelQuoteAnchor(payload.quote, payload.threadId ?? tabId) : null,
        );
        if (payload.threadId) {
          void store.adoptThread?.(payload.threadId);
        }
        return;
      }
      if (payload.action === 'send_side_chat' && payload.threadId) {
        const tabId = focusSideChatTabForThread(payload.threadId) ?? openSideChatTab();
        void sideChatLifecycle.getSideChatStore(tabId).adoptThread?.(payload.threadId);
      }
    }) ?? (() => {}),
  );

  const openMockPreviewInRightSplit = (url: string, _title: string): void => {
    setRightPanesCollapsed(false);
    const panes = rightPanes();
    let targetPaneId: 'primary' | 'secondary' = primaryPaneKey();
    let existingTabId: string | null = null;
    for (const pane of panes) {
      const found = pane.tabs.find((t) => t.kind === 'preview');
      if (found) {
        if (pane.id === 'primary' || pane.id === 'secondary') {
          targetPaneId = pane.id;
        }
        existingTabId = found.id;
        break;
      }
    }
    if (existingTabId) {
      handleSelectRightTab(targetPaneId, existingTabId);
    } else if (panes.length > 0) {
      handleSpawnRightTab(primaryPaneKey(), 'preview');
    } else {
      setPrimaryActiveTabId(primaryRootTabId());
      layout.openSplit('preview');
    }
    if (previewIpc.openTab) {
      const paneSession = previewSessionForPane(targetPaneId);
      if (paneSession.tabs().length === 0) {
        void paneSession.openTab(url);
      } else {
        void paneSession.navigate(url);
      }
    } else {
      // Standalone fallback for hosts without native tab previews (noop shell, older fakes).
      void previewSession.navigateTo(url);
    }
  };

  const allVisibleDockedPanes = createMemo<readonly PaneColumnState[]>(() => [
    mainPaneState(),
    ...visibleRightPanes(),
  ]);

  const secondaryOpenSessionIds = createMemo<ReadonlySet<string>>(() =>
    collectSecondaryOpenSessionIds({
      visiblePanes: allVisibleDockedPanes(),
      activePaneId: activePaneId(),
      mainActiveThreadId: chatSession.activeThreadId(),
    }),
  );

  const handleSelectMainTab = (_paneId: string, tabId: string): void => {
    setMainActiveTabId(tabId);
    setActivePaneId('main');
    const tab = mainTabs().find((t) => t.id === tabId);
    if (tab?.kind === 'chat' && typeof tab.meta?.threadId === 'string') {
      void chatSession.selectThread(tab.meta.threadId);
    }
  };

  const resetMainToFreshChatTab = (): void => {
    nextPaneTabSeq += 1;
    const freshId = `main-chat-${nextPaneTabSeq}`;
    setMainTabs([{ id: freshId, kind: 'chat', closable: false, keepAlive: true }]);
    setMainActiveTabId(freshId);
  };

  const handleCloseMainTab = (
    _paneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): void => {
    if (options?.disposeStore !== false) {
      sideChatLifecycle.disposeSideChatStore(tabId);
    }
    const remaining = mainTabs().filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      resetMainToFreshChatTab();
      return;
    }
    // Main owns the one live chat session and `+` never offers 'chat', so Main always keeps a chat tab: one that
    // leaves (e.g. detached to a window) is replaced in place.
    if (!remaining.some((t) => t.kind === 'chat')) {
      nextPaneTabSeq += 1;
      const freshId = `main-chat-${nextPaneTabSeq}`;
      const closedIdx = mainTabs().findIndex((t) => t.id === tabId);
      const next = [...remaining];
      next.splice(Math.max(0, closedIdx), 0, {
        id: freshId,
        kind: 'chat',
        closable: false,
        keepAlive: true,
      });
      setMainTabs(next);
      if (mainActiveTabId() === tabId) setMainActiveTabId(freshId);
      return;
    }
    setMainTabs(remaining);
    if (mainActiveTabId() === tabId) {
      setMainActiveTabId(remaining[0]?.id ?? 'main-chat-root');
    }
  };

  const handleSpawnMainTab = (_paneId: string, kind: PaneKind): void => {
    nextPaneTabSeq += 1;
    const id = `main-tab-${nextPaneTabSeq}`;
    setMainTabs((prev) => [...prev, { id, kind, closable: true }]);
    setMainActiveTabId(id);
    setActivePaneId('main');
  };

  const appendTabsToDockedPane = (
    targetPaneId: string,
    incoming: readonly PaneTabState[],
    activateTabId: string | null,
  ): void => {
    if (incoming.length === 0) return;
    if (targetPaneId === 'main') {
      setMainTabs((prev) => [...prev, ...incoming]);
      setMainActiveTabId(activateTabId ?? incoming[0]?.id ?? mainActiveTabId());
      setActivePaneId('main');
      return;
    }
    if (isPrimaryPane(targetPaneId)) {
      setRightPanesCollapsed(false);
      setPrimaryExtraTabs((prev) => [...prev, ...incoming]);
      setPrimaryActiveTabId(activateTabId ?? incoming[0]?.id ?? primaryActiveTabId());
      setActivePaneId(targetPaneId);
      return;
    }
    setExtraRightPane((prev) => {
      if (!prev || prev.id !== targetPaneId) return prev;
      return {
        ...prev,
        tabs: [...prev.tabs, ...incoming],
        activeTabId: activateTabId ?? incoming[0]?.id ?? prev.activeTabId,
      };
    });
    setActivePaneId(targetPaneId);
  };

  const findPaneTab = (paneId: string, tabId: string): PaneTabState | undefined => {
    if (paneId === 'main') return mainTabs().find((t) => t.id === tabId);
    if (paneId === 'bottom') return bottomDrawer.tabs().find((t) => t.id === tabId);
    return rightPanes()
      .find((p) => p.id === paneId)
      ?.tabs.find((t) => t.id === tabId);
  };

  const reorderTabInPane = (paneId: string, tabId: string, insertIndex: number): void => {
    if (paneId === 'main') {
      setMainTabs((prev) => reorderTabList(prev, tabId, insertIndex));
      return;
    }
    if (paneId === 'bottom') {
      bottomDrawer.reorderTab(tabId, insertIndex);
      return;
    }
    if (isPrimaryPane(paneId)) {
      // The root tab is derived from the persisted split tab and always sits first; only the extras move.
      if (tabId === primaryRootTabId()) return;
      setPrimaryExtraTabs((prev) => reorderTabList(prev, tabId, Math.max(0, insertIndex - 1)));
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: reorderTabList(prev.tabs, tabId, insertIndex) }
        : prev,
    );
  };

  const removeTabFromSourcePane = (
    sourcePaneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): PaneTabState | null => {
    if (sourcePaneId === 'main') {
      const found = mainTabs().find((t) => t.id === tabId) ?? null;
      if (found) handleCloseMainTab('main', tabId, options);
      return found;
    }
    if (sourcePaneId === 'bottom') {
      const found = bottomDrawer.tabs().find((t) => t.id === tabId) ?? null;
      if (found) {
        bottomDrawer.closeTab(tabId);
        layout.setTerminalOpen(bottomDrawer.open());
      }
      return found;
    }
    const pane = rightPanes().find((p) => p.id === sourcePaneId);
    const found = pane?.tabs.find((t) => t.id === tabId) ?? null;
    if (found) handleCloseRightTab(sourcePaneId, tabId, options);
    return found;
  };

  const enrichTabMetaForDetach = (paneId: string, tab: PaneTabState): PaneTabState => {
    if (tab.kind === 'chat' || tab.kind === 'side-chat') {
      const threadId =
        typeof tab.meta?.threadId === 'string'
          ? tab.meta.threadId
          : (chatSession.activeThreadId() ?? undefined);
      return threadId ? { ...tab, meta: { ...tab.meta, threadId } } : tab;
    }
    if (tab.kind === 'terminal') {
      const activeTerm = terminalSessions.active();
      const ptyId =
        typeof tab.meta?.ptyId === 'string' ? tab.meta.ptyId : (activeTerm?.id ?? undefined);
      return ptyId ? { ...tab, meta: { ...tab.meta, ptyId } } : tab;
    }
    if (tab.kind === 'browser' || tab.kind === 'preview') {
      const pSession = previewSessionForPane(paneId);
      const activePreview = pSession.activeTab();
      const url = typeof tab.meta?.url === 'string' ? tab.meta.url : activePreview?.url;
      const title =
        typeof tab.meta?.title === 'string' ? tab.meta.title : (activePreview?.title ?? tab.title);
      return {
        ...tab,
        title: title ?? tab.title,
        meta: { ...tab.meta, ...(url ? { url } : {}), ...(title ? { title } : {}) },
      };
    }
    return tab;
  };

  // Detach is offered only with a detached-pane IPC port (`detachEnabled`). The window is spawned first; the
  // tabs leave their pane only once it exists, so a failed or missing spawn never loses a tab.
  const detachEnabled = (): boolean => Boolean(props.detachedPaneIpc);

  const handleDetachTab = (paneId: string, tabId: string): void => {
    const ipc = props.detachedPaneIpc;
    const tab = findPaneTab(paneId, tabId);
    if (!ipc || !tab) return;
    const enriched = enrichTabMetaForDetach(paneId, tab);
    ipc
      .spawnDetachedWindow({
        tabs: serializeTabsForDetach([enriched]),
        activeTabId: enriched.id,
        title: enriched.title,
      })
      .then(
        () => {
          removeTabFromSourcePane(paneId, tabId);
        },
        () => spawnToast('error', i18n.t('shell.split.detachFailed')),
      );
  };

  const handleDetachPane = (paneId: string): void => {
    const ipc = props.detachedPaneIpc;
    if (!ipc) return;
    let sourceTabs: readonly PaneTabState[] = [];
    let sourceActiveId: string | null = null;
    if (paneId === 'main') {
      sourceTabs = mainTabs();
      sourceActiveId = mainActiveTabId();
    } else if (paneId === 'bottom') {
      sourceTabs = bottomDrawer.tabs();
      sourceActiveId = bottomDrawer.activeTabId();
    } else {
      const pane = rightPanes().find((p) => p.id === paneId);
      if (!pane) return;
      sourceTabs = pane.tabs;
      sourceActiveId = pane.activeTabId;
    }
    if (sourceTabs.length === 0) return;
    const enriched = sourceTabs.map((t) => enrichTabMetaForDetach(paneId, t));
    ipc
      .spawnDetachedWindow({
        tabs: serializeTabsForDetach(enriched),
        activeTabId: sourceActiveId ?? enriched[0]?.id ?? null,
        title: enriched[0]?.title,
      })
      .then(
        () => {
          if (paneId === 'main') {
            resetMainToFreshChatTab();
          } else if (paneId === 'bottom') {
            bottomDrawer.removeTabs(new Set(sourceTabs.map((t) => t.id)));
            layout.setTerminalOpen(bottomDrawer.open());
          } else {
            closeRightPane(paneId);
          }
        },
        () => spawnToast('error', i18n.t('shell.split.detachFailed')),
      );
  };

  // Listen for Ack-Before-Close re-attach requests from detached OS windows.
  createEffect(
    () => props.detachedPaneIpc,
    (ipc) => {
      if (!ipc) return;
      let disposed = false;
      let unlisten: (() => void) | undefined;
      // A window whose ack was lost stays open and may retry (possibly with tabs added since): take each of its
      // tabs only once, so a retry adds just the new ones instead of duplicating the rest.
      const appliedTabsByWindow = new Map<string, Set<string>>();
      void ipc
        .listenReattachRequest((req) => {
          if (disposed) return;
          const dockedIds = allVisibleDockedPanes().map((p) => p.id);
          const targetPaneId = resolveReattachTargetPaneId(activePaneId(), dockedIds);
          const applied = appliedTabsByWindow.get(req.windowLabel) ?? new Set<string>();
          appliedTabsByWindow.set(req.windowLabel, applied);
          let activateTabId: string | null = null;
          const incomingTabs: PaneTabState[] = [];
          for (const t of req.tabs as readonly DetachedTabPayload[]) {
            if (applied.has(t.id)) continue;
            applied.add(t.id);
            // Main owns the only live chat session: a returning chat tab re-selects its thread there.
            if (t.kind === 'chat') {
              if (typeof t.meta?.threadId === 'string') selectThreadInMain(t.meta.threadId);
              continue;
            }
            // Fresh ids: the window's ids can collide with tabs created here since it detached.
            nextPaneTabSeq += 1;
            const id = `reattached-tab-${nextPaneTabSeq}`;
            if (t.id === req.activeTabId) activateTabId = id;
            incomingTabs.push({ id, kind: t.kind, title: t.title, meta: t.meta, closable: true });
          }
          appendTabsToDockedPane(targetPaneId, incomingTabs, activateTabId);
          void ipc.acknowledgeReattach({
            requestId: req.requestId,
            windowLabel: req.windowLabel,
            ok: true,
            targetPaneId,
          });
        })
        .then((off) => {
          if (disposed) off();
          else unlisten = off;
        });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  );

  /** Opens `movedTab` in a new right column: the persisted split when none is open, else the extra column. */
  const placeTabInNewRightColumn = (movedTab: PaneTabState): void => {
    setRightPanesCollapsed(false);
    if (!layout.splitOpen()) {
      if (isSplitPanelId(movedTab.kind)) {
        setPrimaryRootTabId(movedTab.id);
        setPrimaryActiveTabId(movedTab.id);
        layout.openSplit(movedTab.kind);
        setPrimaryExtraTabs([]);
      } else {
        // Kinds that cannot be the persisted root tab (e.g. 'browser') ride along after a launcher root.
        layout.openSplit('new-tab');
        setPrimaryExtraTabs([movedTab]);
        setPrimaryActiveTabId(movedTab.id);
      }
      setActivePaneId(primaryPaneKey());
      return;
    }
    const extra = extraRightPane();
    if (extra) {
      // Unreachable while callers respect MAX_RIGHT_PANES; never drop a tab that already left its source.
      appendTabsToDockedPane(extra.id, [movedTab], movedTab.id);
      return;
    }
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: movedTab.id,
      tabs: [movedTab],
      flexGrow: 1,
    });
    setActivePaneId(secondaryPaneKey());
  };

  // Main's "Split right" moves Main's active tab into a new right column; Main's chat (and pane-bound kinds, whose
  // state would not survive the move) stay, and a launcher column opens instead.
  const handleSplitMainRight = (): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    const active = mainTabs().find((t) => t.id === mainActiveTabId());
    if (!active || active.kind === 'chat' || PANE_BOUND_KINDS.has(active.kind)) {
      handleSplitRightPane();
      return;
    }
    const removed = removeTabFromSourcePane('main', active.id, { disposeStore: false });
    if (!removed) return;
    nextPaneTabSeq += 1;
    const movedTab: PaneTabState = { ...removed, id: `moved-tab-${nextPaneTabSeq}` };
    sideChatLifecycle.transferSideChatStore(active.id, movedTab.id);
    placeTabInNewRightColumn(movedTab);
  };

  const workspaceDrag = createWorkspaceDragController({
    dockedRightPaneCount: () => visibleRightPanes().length,
    onDrop: (payload, target) => {
      const plan = planWorkspaceDrop({
        payload,
        target,
        movedKind:
          payload.type === 'tab'
            ? findPaneTab(payload.sourcePaneId, payload.tabId)?.kind
            : undefined,
        rightPaneCount: rightPanes().length,
        maxRightPanes: MAX_RIGHT_PANES,
      });
      if (plan.kind === 'select-thread') {
        selectThreadInMain(plan.threadId);
        return;
      }
      if (plan.kind === 'reject' || payload.type !== 'tab') return;
      if (plan.kind === 'reorder') {
        reorderTabInPane(plan.paneId, payload.tabId, plan.insertIndex);
        return;
      }

      // The plan is valid, so the tab can leave its source now. It takes a fresh id: ids like 'primary-root' or
      // 'terminal-main' carry meaning in their source pane and must not appear twice.
      const removed = removeTabFromSourcePane(payload.sourcePaneId, payload.tabId, {
        disposeStore: false,
      });
      if (!removed) return;
      nextPaneTabSeq += 1;
      const movedTab: PaneTabState = { ...removed, id: `moved-tab-${nextPaneTabSeq}` };
      sideChatLifecycle.transferSideChatStore(payload.tabId, movedTab.id);

      if (plan.destination === 'pane') {
        appendTabsToDockedPane(plan.paneId, [movedTab], movedTab.id);
        return;
      }

      // Checked after the removal: moving a right pane's last tab may have closed that pane.
      placeTabInNewRightColumn(movedTab);
    },
  });

  onCleanup(() => {
    browserShortcuts.dispose();
    sideChatLifecycle.dispose();
    workspaceDrag.dispose();
  });

  return {
    layout,
    drawerPanel,
    sidebarOpen,
    leftWidthPx,
    resizing,
    setResizing,
    narrowWindow,
    splitExpanded,
    rightPanesCollapsed,
    setRightPanesCollapsed,
    envKind,
    setEnvKind,
    compactionSummaryView,
    openCompactionSummary,
    visibleCompactionSummaryTarget,
    rightPaneRevealing,
    setRightPaneRevealing,
    isPrimaryPane,
    secondaryPaneKey,
    activePaneId,
    setActivePaneId,
    mainPaneState,
    bottomDrawer,
    rightPanes,
    visibleRightPanes,
    browserLabeledPanes,
    secondaryOpenSessionIds,
    sideChatLifecycle,
    stageRef,
    mainStageHeightPx,
    isSplitExpanded,
    toggleSplitExpand,
    chatShare,
    rightContainerFlexGrow,
    chatStyle,
    chatShareAt,
    setMainColumnShare,
    resetColumnShare,
    resizeExtraRightPane,
    resetExtraRightPaneSize,
    handleToggleTerminalButton,
    openTerminalForCommand,
    focusTerminalPty,
    openTerminalAndEnsureSession,
    isPanePreviewActive,
    isActivePreviewTabVisible,
    toggleSidePanes,
    openSplitPane,
    openFileInRightSplit,
    gitChangesVisible,
    showGitChangesPane,
    shortcutPreviewSession,
    browserShortcuts,
    openDrawer,
    handleSelectRightTab,
    closeRightPane,
    handleCloseRightTab,
    handleSpawnRightTab,
    handleSplitRightPane,
    splitRightFromPalette,
    activeSubagentSideChatId,
    openSubagentSideChat,
    sidebarSubagents,
    openSideChatTab,
    openMockPreviewInRightSplit,
    handleSelectMainTab,
    handleCloseMainTab,
    handleSpawnMainTab,
    detachEnabled,
    handleDetachTab,
    handleDetachPane,
    handleSplitMainRight,
    showMainChat,
    selectThreadInMain,
    handleSidebarSessionClick,
    openNotifiedChat,
    workspaceDrag,
  };
}

export type ShellLayout = ReturnType<typeof createShellLayout>;
