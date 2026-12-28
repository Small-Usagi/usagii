import type { JSX } from '@solidjs/web';
import type {
  ProjectSharing,
  SearchHitItem,
  SubagentRunState,
  ThreadFilter,
  ThreadListItem,
  ThreadReviewStatus,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  untrack,
} from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import type { DirectoryPickerFn } from '../../lib/file-picker';
import type { NewSessionDraft } from '../../lib/new-session-drafts';
import { attachForgeRef } from '../../lib/ordered-draft';
import type { ParallelSession } from '../../lib/parallel-session';
import {
  reloadThreadTitleOverrides,
  setThreadTitleOverride,
  threadTitleOverrides,
} from '../../lib/thread-titles';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { FloatingScrollbar } from '../../primitives';
import { Button } from '../../primitives/controls/Button';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { DashedOutline } from '../../primitives/display/DashedOutline';
import {
  Archive2,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock,
  ClockFading,
  Folder,
  FolderPlus,
  Folders,
  History,
  ListSetting,
  PanelLeftOpen,
  PenLine,
  Pin,
  Plus,
  Pulse,
} from '../../primitives/icon';
import { ModalShell } from '../../primitives/modal';
import {
  Collapse,
  canAnimate,
  createFlipList,
  motionAnimate,
  stopMotion,
} from '../../primitives/motion';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
} from '../../primitives/overlay';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SidebarSearch } from './SidebarSearch';
import { AddProjectPopover } from './sidebar/AddProjectPopover';
import { ByDateGroups, DateGroupedList } from './sidebar/DateGroupedList';
import { DraftRow } from './sidebar/DraftRow';
import { ProjectFolderBlock } from './sidebar/ProjectFolderBlock';
import { type ProjectMoveTarget, ProjectThreadGroup } from './sidebar/ProjectThreadGroup';
import { SidebarFooter } from './sidebar/SidebarFooter';
import { SidebarGroupBlock } from './sidebar/SidebarGroupBlock';
import { SubagentRows } from './sidebar/SubagentRows';
import {
  createSidebarDrag,
  type SidebarDragItem,
  type SidebarDropTarget,
} from './sidebar/sidebar-drag';
import {
  addFolder,
  type FolderState,
  folderOfThread,
  foldersOfProject,
  readFolderState,
  removeFolder,
  renameFolder,
  setThreadFolder,
  writeFolderState,
} from './sidebar/sidebar-folders';
import {
  addGroup,
  groupOfProject,
  moveGroup,
  moveProject,
  normalizeSidebarLayout,
  readSidebarLayout,
  removeGroup,
  renameGroup,
  type SidebarLayout,
  savedTopLevelIndex,
  writeSidebarLayout,
} from './sidebar/sidebar-layout';
import { sortThreadList, type ThreadSortMode } from './sidebar/sidebar-sort';
import { type ThreadMoveTarget, ThreadRow } from './sidebar/ThreadRow';

/** Where the sessions pane gets the subagents it nests under their session. */
export interface ThreadSidebarSubagents {
  /** The runs known for a session, oldest first (live updates included). */
  readonly runsFor: (threadId: string) => readonly SubagentRunState[];
  /** Fetches a session's runs; called when its list is first shown. */
  readonly load: (threadId: string) => void;
  /** The run shown in the Subagent Side Chat pane (null: none). */
  readonly activeRunId: () => string | null;
  /** Opens a run in the Subagent Side Chat pane, switching Main to its session first if needed. */
  readonly open: (threadId: string, runId: string) => void;
}

/** Sessions whose subagent list is shown; every other session's list starts collapsed. */
const SUBAGENTS_OPEN_KEY = 'usagii.sidebarSubagentsOpen';

export interface ThreadSidebarProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly parallelSession?: ParallelSession;
  readonly pickDirectory?: DirectoryPickerFn;
  /** Adds "Import from other agents" to the Add project menu. */
  readonly onImportAgents?: () => void;
  /** Project of each imported chat, by chat id. Where the user moved a chat comes first. */
  readonly importedProjects?: Readonly<Record<string, string>>;
  readonly onCreateProjectThread?: (
    projectId: string,
    worktree: boolean,
  ) => Promise<{ threadId: string; branch?: string } | null>;
  readonly creatingProjectThread?: boolean;
  readonly onOpenGit?: () => void;
  readonly envKind: 'local' | 'wsl';
  readonly onToggleEnv: () => void;
  /** Shows a collapse button at the pane's top right that hides the sidebar. */
  readonly onCollapse?: () => void;
  /**
   * Shows "Delete session" (destructive, last) in each session's menu when given. It deletes on one
   * click, without a confirm: the host offers Undo (a toast) and hides the row via `hiddenThreadIds`.
   * `projectId` is the session's own project (null: none), for the draft shown in its place; `title`
   * is the name the row shows (a pending rename included), for the toast.
   */
  readonly onDeleteThread?: (threadId: string, projectId: string | null, title: string) => void;
  /** Sessions left out of the list, such as ones deleted a moment ago that can still be undone. */
  readonly hiddenThreadIds?: ReadonlySet<string>;
  /** Shows "Remove project" (destructive, last) in each project's menu when given. */
  readonly onRemoveProject?: (projectId: string) => void;
  /** What all profiles have of a project; `undefined` while there is nobody to share with. */
  readonly projectSharing?: (projectId: string) => ProjectSharing | undefined;
  /** Sharing sessions is confirmed here first. */
  readonly onShareProject?: (projectId: string, share: ProjectSharing) => void;
  /**
   * `'archive'` shows the archived sessions pane: the archived sessions filed by project, under a
   * back button, with no new-session actions. Defaults to `'sessions'`.
   */
  readonly mode?: 'sessions' | 'archive';
  /** Shows the archive button in the bottom row; it opens the archived pane, or goes back from it. */
  readonly onToggleArchive?: () => void;
  /** Optional click interceptor for multi-pane session focus/routing (defaults to `session.selectThread`). */
  readonly onSelectSession?: (sessionId: string) => void;
  /** Called after any New session action starts a session, so the host can bring the chat to the front. */
  readonly onSessionStarted?: () => void;
  /** Optional pointer-down drag starter for opening a synchronized side-by-side session view. */
  readonly onSessionPointerDown?: (sessionId: string, event: PointerEvent) => void;
  /** Sessions currently open in another visible docked pane (renders subtle secondary indicator). */
  readonly secondaryOpenSessionIds?: () => ReadonlySet<string>;
  /**
   * Nests each session's subagents under its row, behind a disclosure pill (collapsed by default;
   * the open ones are remembered). Omitted: no subagents are shown.
   */
  readonly subagents?: ThreadSidebarSubagents;
  /**
   * The New session button's key hint: the effective, platform-formatted `thread.new` binding
   * (user overrides included). Omitted or unbound: no hint.
   */
  readonly newSessionShortcut?: string;
}

const localStore = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

function writeStoredMap(key: string, value: Record<string, string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors.
  }
}

const newGroupId = (): string =>
  `group-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const newFolderId = (): string =>
  `folder-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const SORT_STORAGE_KEY = 'usagii.threadSort';

const SORT_OPTIONS: readonly {
  readonly mode: ThreadSortMode;
  readonly labelKey:
    | 'chat.threads.sort.newest'
    | 'chat.threads.sort.oldest'
    | 'chat.threads.sort.created'
    | 'chat.threads.sort.ascending'
    | 'chat.threads.sort.descending';
  readonly hint?: string;
  readonly icon: () => JSX.Element;
}[] = [
  {
    mode: 'newest',
    labelKey: 'chat.threads.sort.newest',
    icon: () => <Clock class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    mode: 'oldest',
    labelKey: 'chat.threads.sort.oldest',
    icon: () => <History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    mode: 'created',
    labelKey: 'chat.threads.sort.created',
    icon: () => <ClockFading class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    mode: 'az',
    labelKey: 'chat.threads.sort.ascending',
    hint: 'A-Z',
    icon: () => <ArrowDown class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
  },
  {
    mode: 'za',
    labelKey: 'chat.threads.sort.descending',
    hint: 'Z-A',
    icon: () => <ArrowUp class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
  },
];

/** How the pane lays projects out: every project under its group, or one project at a time. */
export type SidebarDisplayMode = 'grouped' | 'segmented' | 'date';
const MODE_ORDER: readonly SidebarDisplayMode[] = ['grouped', 'segmented', 'date'];

const DISPLAY_MODE_KEY = 'usagii.sidebarDisplayMode';
/** The project the segmented mode shows; an empty string is the Workspace (sessions in no project). */
const SEGMENT_PROJECT_KEY = 'usagii.sidebarSegmentProject';

function readStoredString(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota errors.
  }
}

function readStoredSort(): ThreadSortMode {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    return SORT_OPTIONS.some((option) => option.mode === raw) ? (raw as ThreadSortMode) : 'newest';
  } catch {
    return 'newest';
  }
}

export function readStoredMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

export function ThreadSidebar(props: ThreadSidebarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [groupOpen, setGroupOpen] = createSignal(true);
  const [pinnedOpen, setPinnedOpen] = createSignal(true);
  const pinnedId = createUniqueId();
  const groupId = createUniqueId();
  const [searchOpen, setSearchOpen] = createSignal(false);
  const searchShown = (): boolean => searchOpen() || props.session.searchQuery().length > 0;
  const [sortMode, setSortModeSignal] = createSignal<ThreadSortMode>(readStoredSort());
  const setSortMode = (mode: ThreadSortMode): void => {
    setSortModeSignal(mode);
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, mode);
    } catch {
      // Storage can be unavailable; the choice still holds for this visit.
    }
  };
  const [showPinned, setShowPinned] = createSignal(true);
  // The archived pane lists archived sessions; the sessions pane lists the active ones or, under
  // Done, the ones marked as done.
  const archiveMode = (): boolean => props.mode === 'archive';
  const [view, setView] = createSignal<'active' | 'done'>('active');
  // The full tree (every project and group, empty ones too) shows only for active sessions.
  const showActive = (): boolean => !archiveMode() && view() === 'active';
  const showDone = (): boolean => !archiveMode() && view() === 'done';
  const [doneThreads, setDoneThreads] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadDone'),
  );
  const toggleDone = (threadId: string): void => {
    setDoneThreads((prev) => {
      const { [threadId]: wasDone, ...rest } = prev;
      const updated = wasDone ? rest : { ...prev, [threadId]: '1' };
      writeStoredMap('usagii.threadDone', updated);
      return updated;
    });
  };
  // Subagent lists: collapsed unless the person opened one (remembered per session).
  const [subagentsOpen, setSubagentsOpen] = createSignal<Record<string, string>>(
    readStoredMap(SUBAGENTS_OPEN_KEY),
  );
  /** Sessions whose runs were already fetched this visit (live updates keep them current). */
  const loadedSubagentThreads = new Set<string>();
  const loadSubagents = (threadId: string): void => {
    if (!props.subagents || loadedSubagentThreads.has(threadId)) return;
    loadedSubagentThreads.add(threadId);
    props.subagents.load(threadId);
  };
  // Lists remembered as open fetch their runs once, as their session appears in the list (a deleted
  // session's id never reaches the engine).
  createEffect(
    () => {
      if (!props.subagents) return [];
      const open = subagentsOpen();
      return props.session
        .threads()
        .map((item) => item.threadId)
        .filter((threadId) => open[threadId]);
    },
    (threadIds) => {
      for (const threadId of threadIds) loadSubagents(threadId);
    },
  );
  const toggleSubagents = (threadId: string): void => {
    const opening = !subagentsOpen()[threadId];
    setSubagentsOpen((prev) => {
      const { [threadId]: _wasOpen, ...rest } = prev;
      const updated = opening ? { ...prev, [threadId]: '1' } : rest;
      writeStoredMap(SUBAGENTS_OPEN_KEY, updated);
      return updated;
    });
    if (opening) loadSubagents(threadId);
  };
  /** Runs the engine counted for the session, or the live ones when more arrived since. */
  const subagentCountOf = (item: ThreadListItem): number =>
    props.subagents
      ? Math.max(item.subagentCount ?? 0, props.subagents.runsFor(item.threadId).length)
      : 0;
  const subagentsRegionPrefix = createUniqueId();
  const [displayMode, setDisplayModeSignal] = createSignal<SidebarDisplayMode>(
    MODE_ORDER.find((mode) => mode === readStoredString(DISPLAY_MODE_KEY)) ?? 'grouped',
  );
  // The list slides out and the next view slides in when the display mode or the shown project
  // changes. dir is +1 when the next view sits to the right (segmented after grouped, a later
  // project in the picker), so the old view leaves left and the new one enters from the right.
  let swapEl: HTMLDivElement | undefined;
  let swapToken = 0;
  const swapView = (dir: 1 | -1, apply: () => void): void => {
    const el = swapEl;
    const token = ++swapToken;
    if (!el || !canAnimate(el)) {
      apply();
      return;
    }
    const enter = (): void => {
      if (token !== swapToken) return;
      apply();
      void motionAnimate(
        el,
        {
          opacity: [0, 1],
          transform: [`translate3d(${dir * 14}px, 0, 0)`, 'translate3d(0, 0, 0)'],
        },
        { spring: 'soft' },
      );
    };
    stopMotion(el);
    void motionAnimate(
      el,
      { opacity: [1, 0], transform: ['translate3d(0, 0, 0)', `translate3d(${dir * -10}px, 0, 0)`] },
      { duration: 0.11, ease: [0.4, 0, 1, 1], settle: 'keep' },
    ).finished.then(enter, enter);
  };
  const setDisplayMode = (mode: SidebarDisplayMode): void => {
    if (mode === displayMode()) return;
    writeStoredString(DISPLAY_MODE_KEY, mode);
    const dir = MODE_ORDER.indexOf(mode) > MODE_ORDER.indexOf(displayMode()) ? 1 : -1;
    swapView(dir, () => setDisplayModeSignal(mode));
  };
  const segmented = (): boolean => displayMode() === 'segmented';
  const byDate = (): boolean => displayMode() === 'date';
  /** The project a session is filed under, for the By date view's line above the title. */
  const projectName = (projectId: string | null | undefined): string =>
    projectsList().find((project) => project.projectId === projectId)?.name ??
    t('chat.threads.chatGroup');
  const [displayMenuOpen, setDisplayMenuOpen] = createSignal(false);
  let displayAnchorEl: HTMLButtonElement | undefined;
  const [storedSegment, setStoredSegment] = createSignal<string | null>(
    readStoredString(SEGMENT_PROJECT_KEY),
  );
  const [folderState, setFolderState] = createSignal<FolderState>(readFolderState(localStore()));
  const updateFolders = (change: (current: FolderState) => FolderState): void => {
    setFolderState((prev) => {
      const next = change(prev);
      writeFolderState(localStore(), next);
      return next;
    });
  };
  const [closedFolders, setClosedFolders] = createSignal<ReadonlySet<string>>(new Set());
  const [openMenuFolderId, setOpenMenuFolderId] = createSignal<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = createSignal<string | null>(null);
  const [folderDraft, setFolderDraft] = createSignal('');
  const [openMenuThreadId, setOpenMenuThreadId] = createSignal<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = createSignal<string | null>(null);
  const [renameDraft, setRenameDraft] = createSignal('');
  // Renames are shared with the chat header (lib/thread-titles); re-read them as the pane mounts.
  // From an effect apply, not the body: the synced write flushes other effects, and those must not
  // run inside this component's owned scope (REACTIVE_WRITE_IN_OWNED_SCOPE in dev builds).
  createEffect(
    () => undefined,
    () => reloadThreadTitleOverrides(),
  );
  const titleOverrides = threadTitleOverrides;
  const [storedProjects, setStoredProjects] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadProjects'),
  );
  const threadProjects = createMemo(
    (): Readonly<Record<string, string>> => ({ ...props.importedProjects, ...storedProjects() }),
  );
  const [threadWorktrees, setThreadWorktrees] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadWorktrees'),
  );
  const [addProjectOpen, setAddProjectOpen] = createSignal(false);
  const [addingProject, setAddingProject] = createSignal(false);
  let addProjectAnchorEl: HTMLButtonElement | undefined;
  const [threadBranches, setThreadBranches] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadBranches'),
  );
  const [layout, setLayout] = createSignal<SidebarLayout>(readSidebarLayout(localStore()));
  const [closedProjects, setClosedProjects] = createSignal<ReadonlySet<string>>(new Set());
  const [closedGroups, setClosedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [openMenuProjectId, setOpenMenuProjectId] = createSignal<string | null>(null);
  const [openMenuGroupId, setOpenMenuGroupId] = createSignal<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = createSignal<string | null>(null);
  const [groupDraft, setGroupDraft] = createSignal('');
  // Remove project asks first (it takes every session in it). Delete session doesn't: it offers Undo.
  const [pendingRemoval, setPendingRemoval] = createSignal<{
    readonly id: string;
    readonly label: string;
  } | null>(null);
  const [pendingShare, setPendingShare] = createSignal<{
    readonly id: string;
    readonly label: string;
  } | null>(null);
  const confirmShare = (): void => {
    const pending = pendingShare();
    setPendingShare(null);
    if (pending) props.onShareProject?.(pending.id, 'sessions');
  };
  const shareTitle = (): string => {
    const name = pendingShare()?.label ?? '';
    const count = (props.session.threads() ?? []).filter(
      (item) => threadProjects()[item.threadId] === pendingShare()?.id,
    ).length;
    if (count === 0) return t('chat.threads.shareSessionsTitle.none', { name });
    if (count === 1) return t('chat.threads.shareSessionsTitle.one', { name });
    return t('chat.threads.shareSessionsTitle.many', { name, count });
  };
  const confirmRemoval = (): void => {
    const pending = pendingRemoval();
    setPendingRemoval(null);
    if (pending) props.onRemoveProject?.(pending.id);
  };
  const deleteThread = (item: ThreadListItem): void => {
    // The remembered-open subagent list goes with the session (Undo brings it back collapsed).
    if (subagentsOpen()[item.threadId]) toggleSubagents(item.threadId);
    const home = threadProjects()[item.threadId] ?? null;
    props.onDeleteThread?.(
      item.threadId,
      home && projectIds().has(home) ? home : null,
      displayTitle(item),
    );
  };
  let listEl: HTMLDivElement | undefined;
  const topFlipRef = createFlipList();
  const looseFlipRef = createFlipList();

  const projectsList = () => props.workspaceSession?.projects() ?? [];
  const activeProjectId = () => props.workspaceSession?.activeProjectId() ?? null;
  const projectIds = createMemo(() => new Set(projectsList().map((project) => project.projectId)));
  const projectsById = createMemo(
    () => new Map(projectsList().map((project) => [project.projectId, project])),
  );
  // The stored arrangement, fitted to the projects that exist now.
  const fittedLayout = createMemo(() =>
    normalizeSidebarLayout(
      layout(),
      projectsList().map((project) => project.projectId),
    ),
  );
  const topLevelKeys = createMemo(() =>
    fittedLayout().order.map((entry) => `${entry.kind}:${entry.id}`),
  );
  const groupById = (groupId: string) =>
    fittedLayout().groups.find((group) => group.id === groupId);

  // Segmented mode shows one project: the one picked in the footer, else the active project, else
  // the first. An empty string is the Workspace (sessions in no project).
  const segmentProjectId = createMemo((): string => {
    const stored = storedSegment();
    if (stored === '' || (stored !== null && projectIds().has(stored))) return stored;
    const active = activeProjectId();
    if (active && projectIds().has(active)) return active;
    return projectsList()[0]?.projectId ?? '';
  });
  const pickSegment = (projectId: string): void => {
    const current = segmentProjectId();
    writeStoredString(SEGMENT_PROJECT_KEY, projectId);
    if (projectId) void props.workspaceSession?.selectProject(projectId);
    if (projectId === current) {
      setStoredSegment(projectId);
      return;
    }
    // Workspace ('') is first in the picker, then the projects in their listed order.
    const order = ['', ...projectsList().map((project) => project.projectId)];
    const dir = order.indexOf(projectId) >= order.indexOf(current) ? 1 : -1;
    swapView(dir, () => setStoredSegment(projectId));
  };

  const updateLayout = (change: (current: SidebarLayout) => SidebarLayout): void => {
    setLayout((prev) => {
      const ids = projectsList().map((project) => project.projectId);
      // Before the project list has loaded it is empty; normalising against it then would drop
      // every saved membership, so the saved layout is kept as it is until projects arrive.
      const next = change(ids.length === 0 ? prev : normalizeSidebarLayout(prev, ids));
      writeSidebarLayout(localStore(), next);
      return next;
    });
  };

  const toggleInSet = (
    setter: (fn: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void,
    id: string,
  ): void => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Moves a session to a project (null: out of any), and into one of its folders or out of any. */
  const assignThreadProject = (
    threadId: string,
    projectId: string | null,
    folderId: string | null = null,
  ): void => {
    if ((folderState().threadFolders[threadId] ?? null) !== folderId) {
      updateFolders((current) => setThreadFolder(current, threadId, folderId));
    }
    setStoredProjects((prev) => {
      const updated = { ...prev };
      if (projectId !== null) updated[threadId] = projectId;
      // An empty entry keeps an imported chat out of the project it came from.
      else if (props.importedProjects?.[threadId]) updated[threadId] = '';
      else delete updated[threadId];
      writeStoredMap('usagii.threadProjects', updated);
      return updated;
    });
  };

  const assignThreadWorktree = (threadId: string, branchOrPath: string): void => {
    setThreadWorktrees((prev) => {
      const updated = { ...prev, [threadId]: branchOrPath };
      try {
        window.localStorage.setItem('usagii.threadWorktrees', JSON.stringify(updated));
      } catch {
        // Ignore storage quota errors.
      }
      return updated;
    });
  };

  const isWorktreeActive = (): boolean => {
    const wt = props.workspaceSession?.activeWorktreePath() ?? null;
    const root = projectsList().find((p) => p.projectId === activeProjectId())?.rootPath ?? null;
    return Boolean(wt && root && wt !== root);
  };

  // Remember the branch of the open session, so its row can show it after you switch away.
  createEffect(
    () => {
      const threadId = props.session.activeThreadId();
      const branch = props.workspaceSession?.gitStatus()?.branch ?? '';
      const inActiveProject = threadId !== null && threadProjects()[threadId] === activeProjectId();
      return threadId && branch && inActiveProject && !isWorktreeActive()
        ? { threadId, branch }
        : null;
    },
    (seen) => {
      if (!seen) return;
      setThreadBranches((prev) => {
        if (prev[seen.threadId] === seen.branch) return prev;
        const updated = { ...prev, [seen.threadId]: seen.branch };
        writeStoredMap('usagii.threadBranches', updated);
        return updated;
      });
    },
  );

  /** The second line of a session row: its branch, and whether it runs in a worktree. */
  const threadBranch = (item: ThreadListItem): { branch: string; worktree: boolean } | null => {
    const stored = threadWorktrees()[item.threadId];
    if (stored) return { branch: stored, worktree: true };
    const active = props.session.activeThreadId() === item.threadId;
    if (active && isWorktreeActive()) {
      const wt = props.workspaceSession?.activeWorktreePath() ?? '';
      const branch = props.workspaceSession?.gitStatus()?.branch || wt.split(/[\\/]/).pop() || wt;
      return branch ? { branch, worktree: true } : null;
    }
    if (!projectIds().has(threadProjects()[item.threadId] ?? '')) return null;
    const live =
      active && threadProjects()[item.threadId] === activeProjectId()
        ? props.workspaceSession?.gitStatus()?.branch
        : undefined;
    const branch = live || threadBranches()[item.threadId];
    return branch ? { branch, worktree: false } : null;
  };

  const createProjectThread = async (projectId: string, worktree: boolean): Promise<void> => {
    if (!worktree) {
      // A plain new session is a blank draft in the project: its thread is made (and joins this
      // project) when the first message is sent.
      props.session.startNewSession(projectId);
      props.onSessionStarted?.();
      if (projectId !== activeProjectId()) void props.workspaceSession?.selectProject(projectId);
      return;
    }
    const created = await props.onCreateProjectThread?.(projectId, worktree);
    if (!created) return;
    props.onSessionStarted?.();
    assignThreadProject(created.threadId, projectId);
    if (created.branch) assignThreadWorktree(created.threadId, created.branch);
  };

  const displayTitle = (item: ThreadListItem): string =>
    titleOverrides()[item.threadId] || item.title;

  const commitRename = (threadId: string): void => {
    if (renamingThreadId() !== threadId) return;
    const next = renameDraft().trim();
    setRenamingThreadId(null);
    if (!next) return;
    if (props.session.renameThread) void props.session.renameThread(threadId, next);
    else setThreadTitleOverride(threadId, next);
  };

  const canAddProject = (): boolean =>
    Boolean(props.workspaceSession || props.onCreateProjectThread);

  // The archived pane asks the session for archived sessions while it shows, and hands the list
  // back to the active sessions when it goes.
  // A saved archived filter (the app closed with the archive open) or the old pinned-only filter
  // would leave the sessions pane short of rows, so outside the archive it is put back to active.
  // The session can publish its saved filter after this pane mounts, so this watches the filter.
  let requestedFilter: ThreadFilter | null = null;
  const requestFilter = (next: ThreadFilter): void => {
    requestedFilter = next;
    void props.session.setFilter(next);
  };
  createEffect(props.session.filter, (filter) => {
    if (filter === requestedFilter) requestedFilter = null;
    if (untrack(archiveMode)) return;
    if ((filter === 'archived' || filter === 'pinned') && requestedFilter !== 'active') {
      requestFilter('active');
    }
  });
  createEffect(archiveMode, (archived) => {
    if (!archived) return undefined;
    requestFilter('archived');
    return () => {
      requestFilter('active');
    };
  });

  const attachThread = (item: ThreadListItem): void => {
    // In at the composer's caret, like any other attachment.
    const caret = props.session.draftCaret?.();
    props.session.updateCurrentDraft((prev) =>
      attachForgeRef(
        prev,
        {
          refId: `session:${item.threadId}`,
          label: displayTitle(item),
          kindTag: 'session',
        },
        caret,
      ),
    );
  };

  // A new session is only a blank draft until its first message creates the thread. The top button
  // opens one in the shown project in the segmented view, else in the Workspace.
  const handleNewThread = (): void => {
    props.session.startNewSession(segmented() ? segmentProjectId() || null : null);
    props.onSessionStarted?.();
  };

  /** New session in the Workspace (sessions in no project), from its header + or empty row. */
  const handleNewWorkspaceThread = (): void => {
    props.session.startNewSession(null);
    props.onSessionStarted?.();
  };

  /** Goes back to an unsent new session, with its project's Git and explorer beside it. */
  const openDraft = (id: string, projectId: string | null): void => {
    props.session.openNewSessionDraft?.(id);
    props.onSessionStarted?.();
    if (projectId !== null && projectId !== activeProjectId()) {
      void props.workspaceSession?.selectProject(projectId);
    }
  };

  // A draft's first message made its thread: file it under the draft's project.
  createEffect(
    () => props.session.lastNewSessionThread?.() ?? null,
    (created) => {
      if (!created?.projectId) return;
      // Keep a folder the session was moved into since; a reopened pane replays this record.
      const folderId = untrack(folderState).threadFolders[created.threadId] ?? null;
      assignThreadProject(created.threadId, created.projectId, folderId);
      // A draft started in a new worktree shows that worktree's branch, like New worktree does.
      if (created.worktree && created.branch)
        assignThreadWorktree(created.threadId, created.branch);
    },
  );

  const handleNewGroup = (): void => {
    const id = newGroupId();
    const name = t('chat.threads.groupDefaultName');
    updateLayout((current) => addGroup(current, id, name));
    setGroupDraft(name);
    setRenamingGroupId(id);
    listEl?.scrollTo({ top: 0 });
  };

  const commitGroupRename = (groupId: string): void => {
    if (renamingGroupId() !== groupId) return;
    const name = groupDraft();
    setRenamingGroupId(null);
    updateLayout((current) => renameGroup(current, groupId, name));
  };

  const moveProjectTo = (projectId: string, groupId: string | null): void => {
    updateLayout((current) =>
      moveProject(current, projectId, {
        groupId,
        index:
          groupId === null
            ? current.order.length
            : (current.groups.find((group) => group.id === groupId)?.projectIds.length ?? 0),
      }),
    );
  };

  const handleDrop = (item: SidebarDragItem, target: SidebarDropTarget): void => {
    if (item.kind === 'thread') {
      // Only moves inside the session's own project; the drag refuses other drops, and this is
      // the backstop if one gets through.
      const home = homeProjectOf(item.id);
      if (target.kind === 'folder' && target.projectId === home) {
        assignThreadProject(item.id, target.projectId, target.folderId);
      } else if (target.kind === 'project' && target.projectId === home) {
        assignThreadProject(item.id, target.projectId);
      }
      return;
    }
    if (target.kind !== 'slot') return;
    if (item.kind === 'project') {
      updateLayout((current) =>
        moveProject(current, item.id, { groupId: target.groupId, index: target.index }),
      );
    } else if (target.groupId === null) {
      // The pane hides saved projects that have not loaded, so map its index onto the saved order.
      const loaded = new Set(projectsList().map((project) => project.projectId));
      updateLayout((current) =>
        moveGroup(
          current,
          item.id,
          savedTopLevelIndex(
            current,
            target.index,
            (entry) => entry.kind === 'group' || loaded.has(entry.id),
          ),
        ),
      );
    }
  };

  const drag = createSidebarDrag({ onDrop: handleDrop, scrollEl: () => listEl });

  const threadMoveTargets = (item: ThreadListItem): ThreadMoveTarget[] => {
    const current = threadProjects()[item.threadId] ?? null;
    const known = current !== null && projectIds().has(current);
    const currentFolder = known ? folderOfThread(folderState(), item.threadId, current) : null;
    const folderTargets: ThreadMoveTarget[] = known
      ? foldersOfProject(folderState(), current)
          .filter((folder) => folder.id !== currentFolder)
          .map((folder) => ({ projectId: current, folderId: folder.id, label: folder.name }))
      : [];
    if (currentFolder !== null) {
      folderTargets.push({
        projectId: current,
        folderId: null,
        label: t('chat.threads.moveOutOfFolder'),
      });
    }
    // A session stays in its project: it moves between that project's folders like a file, never
    // to another project (its worktree and history belong to the project it started in).
    return folderTargets;
  };

  /** The project a session belongs to, as the drag reads it; null when it is in none. */
  const homeProjectOf = (threadId: string): string | null => {
    const current = threadProjects()[threadId] ?? null;
    return current !== null && projectIds().has(current) ? current : null;
  };

  const projectMoveTargets = (projectId: string): ProjectMoveTarget[] => {
    const current = groupOfProject(fittedLayout(), projectId);
    const targets: ProjectMoveTarget[] = fittedLayout()
      .groups.filter((group) => group.id !== current)
      .map((group) => ({
        groupId: group.id,
        label: group.name,
      }));
    if (current !== null) targets.push({ groupId: null, label: t('chat.threads.moveOutOfGroup') });
    return targets;
  };

  const sortThreads = (list: readonly ThreadListItem[]): ThreadListItem[] =>
    sortThreadList(list, sortMode(), displayTitle);

  // Search hits leave out a session deleted a moment ago too, so it can't be jumped into mid-undo.
  const visibleSearchHits = (): ReturnType<typeof props.session.searchHits> => {
    const hidden = props.hiddenThreadIds;
    const hits = props.session.searchHits();
    return hidden && hidden.size > 0 ? hits.filter((hit) => !hidden.has(hit.threadId)) : hits;
  };
  const visibleThreads = (): ReturnType<typeof props.session.threads> => {
    const hidden = props.hiddenThreadIds;
    const all = props.session.threads();
    return hidden && hidden.size > 0 ? all.filter((item) => !hidden.has(item.threadId)) : all;
  };

  const threadReviewStatus = (item: ThreadListItem): ThreadReviewStatus => {
    if (item.reviewStatus) return item.reviewStatus;
    if (item.activeTurnId !== null) return 'running';
    if (props.session.activeThreadId() !== item.threadId) return 'idle';
    if (props.session.pendingApprovals().length > 0) return 'needs_input';
    const needsReview = props.session.activeThread()?.turns.some((turn) => turn.needsReview);
    return needsReview ? 'needs_review' : 'idle';
  };

  const isDone = (item: ThreadListItem): boolean => Boolean(doneThreads()[item.threadId]);

  /** In segmented mode, whether a session belongs to the project on show (or to the Workspace). */
  const inSegment = (item: ThreadListItem): boolean => {
    if (!segmented()) return true;
    const projectId = threadProjects()[item.threadId] ?? '';
    const segment = segmentProjectId();
    return segment === '' ? !projectIds().has(projectId) : projectId === segment;
  };

  const pinnedThreads = (): ThreadListItem[] =>
    sortThreads(
      visibleThreads().filter(
        (item) => item.pinned && !item.archived && !isDone(item) && inSegment(item),
      ),
    );

  // The list the pane shows, filed by project: archived sessions in the archived pane, else the
  // active sessions (less the pinned ones, which have their own section) or the done ones.
  const viewThreads = createMemo((): ThreadListItem[] => {
    if (archiveMode()) return sortThreads(visibleThreads().filter((item) => item.archived));
    if (showDone())
      return sortThreads(visibleThreads().filter((item) => !item.archived && isDone(item)));
    return sortThreads(
      visibleThreads().filter(
        (item) => !item.archived && !isDone(item) && (!showPinned() || !item.pinned),
      ),
    );
  });

  const workspaceThreads = createMemo(() =>
    viewThreads().filter((item) => !projectIds().has(threadProjects()[item.threadId] ?? '')),
  );

  const projectThreads = (projectId: string): ThreadListItem[] =>
    viewThreads().filter((item) => threadProjects()[item.threadId] === projectId);

  // Unsent new sessions sit above the sessions, in the active list only. A removed project's drafts
  // are not listed: they can't start there, and come back with the project.
  const allDrafts = createMemo(() =>
    (showActive() ? (props.session.newSessionDrafts?.() ?? []) : []).filter(
      (draft) => draft.projectId === null || projectIds().has(draft.projectId),
    ),
  );

  const draftsOf = (projectId: string | null): readonly NewSessionDraft[] =>
    allDrafts().filter((draft) => draft.projectId === projectId);

  const renderDrafts = (
    scope: string | null | ((draft: NewSessionDraft) => boolean),
  ): JSX.Element => (
    <For
      each={typeof scope === 'function' ? allDrafts().filter(scope) : draftsOf(scope)}
      keyed={(draft) => draft.id}
    >
      {(draft) => (
        <DraftRow
          title={draft().title}
          project={byDate() ? projectName(draft().projectId) : undefined}
          selected={props.session.openDraftId?.() === draft().id}
          onSelect={() => openDraft(draft().id, draft().projectId)}
        />
      )}
    </For>
  );

  // By date: sessions outside any group are dated at the top, each group's below in its own block.
  const groupedProjectIds = createMemo(
    () => new Set(fittedLayout().groups.flatMap((g) => g.projectIds)),
  );
  const dateList = (inScope: (projectId: string | undefined) => boolean): JSX.Element => {
    const keep = (draft: NewSessionDraft): boolean => inScope(draft.projectId ?? undefined);
    return (
      <DateGroupedList
        threads={viewThreads().filter((item) => inScope(threadProjects()[item.threadId]))}
        oldestFirst={sortMode() === 'oldest'}
        drafts={() => renderDrafts(keep)}
        hasDrafts={allDrafts().some(keep)}
        renderRow={renderThreadRow}
      />
    );
  };

  const threadFolder = (item: ThreadListItem, projectId: string): string | null =>
    folderOfThread(folderState(), item.threadId, projectId);

  /** The project's sessions that are in none of its folders. */
  const projectLooseThreads = (projectId: string): ThreadListItem[] =>
    projectThreads(projectId).filter((item) => threadFolder(item, projectId) === null);

  const folderThreads = (projectId: string, folderId: string): ThreadListItem[] =>
    projectThreads(projectId).filter((item) => threadFolder(item, projectId) === folderId);

  const handleNewFolder = (projectId: string): void => {
    const id = newFolderId();
    const name = t('chat.threads.folderDefaultName');
    updateFolders((current) => addFolder(current, id, projectId, name));
    setClosedProjects((prev) => {
      const next = new Set(prev);
      next.delete(projectId);
      return next;
    });
    setFolderDraft(name);
    setRenamingFolderId(id);
  };

  const commitFolderRename = (folderId: string): void => {
    if (renamingFolderId() !== folderId) return;
    const name = folderDraft();
    setRenamingFolderId(null);
    updateFolders((current) => renameFolder(current, folderId, name));
  };

  const renderFolders = (projectId: string): JSX.Element => (
    <For
      each={foldersOfProject(folderState(), projectId).filter(
        (folder) => showActive() || folderThreads(projectId, folder.id).length > 0,
      )}
    >
      {(folder) => (
        <ProjectFolderBlock
          folderId={folder.id}
          projectId={projectId}
          name={folder.name}
          threads={folderThreads(projectId, folder.id)}
          open={!closedFolders().has(folder.id)}
          onToggleOpen={() => toggleInSet(setClosedFolders, folder.id)}
          renaming={renamingFolderId() === folder.id}
          renameDraft={folderDraft()}
          onStartRename={() => {
            setFolderDraft(folder.name);
            setRenamingFolderId(folder.id);
          }}
          onRenameDraftChange={setFolderDraft}
          onCommitRename={() => commitFolderRename(folder.id)}
          onCancelRename={() => setRenamingFolderId(null)}
          menuOpen={openMenuFolderId() === folder.id}
          onToggleMenu={() =>
            setOpenMenuFolderId((prev) => (prev === folder.id ? null : folder.id))
          }
          onCloseMenu={() => setOpenMenuFolderId(null)}
          onDelete={() => updateFolders((current) => removeFolder(current, folder.id))}
          renderThreadRow={renderThreadRow}
        />
      )}
    </For>
  );

  const renderThreadRow = (item: ThreadListItem): JSX.Element => {
    const regionId = `${subagentsRegionPrefix}-${item.threadId}`;
    const subagentsShown = (): boolean => Boolean(subagentsOpen()[item.threadId]);
    return (
      <>
        {renderSessionRow(item, regionId)}
        <Show when={props.subagents && subagentCountOf(item) > 0 ? props.subagents : undefined}>
          {(subagents) => (
            <SubagentRows
              id={regionId}
              parentTitle={displayTitle(item)}
              open={subagentsShown()}
              runs={subagents().runsFor(item.threadId)}
              activeRunId={subagents().activeRunId()}
              onOpenRun={(runId) => subagents().open(item.threadId, runId)}
            />
          )}
        </Show>
      </>
    );
  };

  const renderSessionRow = (item: ThreadListItem, regionId: string): JSX.Element => (
    <ThreadRow
      item={item}
      subagentCount={subagentCountOf(item)}
      subagentsExpanded={Boolean(subagentsOpen()[item.threadId])}
      onToggleSubagents={props.subagents ? () => toggleSubagents(item.threadId) : undefined}
      subagentsRegionId={regionId}
      title={displayTitle(item)}
      branch={threadBranch(item)?.branch ?? null}
      worktree={threadBranch(item)?.worktree ?? false}
      project={byDate() ? projectName(threadProjects()[item.threadId]) : undefined}
      draggable={!byDate()}
      homeProjectId={homeProjectOf(item.threadId)}
      moveTargets={threadMoveTargets(item)}
      onMove={(projectId, folderId) =>
        assignThreadProject(item.threadId, projectId, folderId ?? null)
      }
      status={threadReviewStatus(item)}
      selected={props.session.activeThreadId() === item.threadId}
      secondaryOpen={props.secondaryOpenSessionIds?.().has(item.threadId) ?? false}
      onSessionPointerDown={props.onSessionPointerDown}
      menuOpen={openMenuThreadId() === item.threadId}
      renaming={renamingThreadId() === item.threadId}
      renameDraft={renameDraft()}
      onSelect={() => {
        if (props.onSelectSession) {
          props.onSelectSession(item.threadId);
        } else {
          void props.session.selectThread(item.threadId);
        }
      }}
      onToggleMenu={() =>
        setOpenMenuThreadId((prev) => (prev === item.threadId ? null : item.threadId))
      }
      onCloseMenu={() => setOpenMenuThreadId(null)}
      onPinToggle={() => void props.session.pinThread(item.threadId, !item.pinned)}
      onArchiveToggle={() => void props.session.archiveThread(item.threadId, !item.archived)}
      onStartRename={() => {
        setRenameDraft(displayTitle(item));
        setRenamingThreadId(item.threadId);
      }}
      onRenameDraftChange={setRenameDraft}
      onCommitRename={() => commitRename(item.threadId)}
      onCancelRename={() => setRenamingThreadId(null)}
      done={isDone(item)}
      onDoneToggle={() => toggleDone(item.threadId)}
      onAttach={
        props.session.activeThreadId() !== item.threadId ? () => attachThread(item) : undefined
      }
      // A running session can't be deleted; the person stops it first.
      onDelete={
        props.onDeleteThread && item.activeTurnId === null ? () => deleteThread(item) : undefined
      }
    />
  );

  const renderProject = (projectId: string, groupId: string | null, index: () => number) => (
    <Show
      when={(showActive() || projectThreads(projectId).length > 0) && projectsById().get(projectId)}
    >
      {(proj) => (
        <ProjectThreadGroup
          projectId={projectId}
          projectName={proj().name}
          showActive
          threads={projectLooseThreads(projectId)}
          folders={renderFolders(projectId)}
          drafts={renderDrafts(projectId)}
          hasContent={
            draftsOf(projectId).length > 0 ||
            projectThreads(projectId).length > 0 ||
            foldersOfProject(folderState(), projectId).length > 0
          }
          onNewFolder={showActive() ? () => handleNewFolder(projectId) : undefined}
          canCreateThread={showActive() && Boolean(props.onCreateProjectThread)}
          creatingProjectThread={props.creatingProjectThread}
          open={!closedProjects().has(projectId)}
          onToggleOpen={() => toggleInSet(setClosedProjects, projectId)}
          containerGroupId={groupId}
          index={index()}
          topLevel={groupId === null && !segmented()}
          menuOpen={openMenuProjectId() === projectId}
          onToggleMenu={() =>
            setOpenMenuProjectId((prev) => (prev === projectId ? null : projectId))
          }
          onCloseMenu={() => setOpenMenuProjectId(null)}
          moveTargets={projectMoveTargets(projectId)}
          onMoveToGroup={(target) => moveProjectTo(projectId, target)}
          onRemoveProject={
            props.onRemoveProject
              ? () => setPendingRemoval({ id: projectId, label: proj().name })
              : undefined
          }
          sharing={props.projectSharing?.(projectId)}
          onShare={
            props.onShareProject
              ? (share) =>
                  share === 'sessions'
                    ? setPendingShare({ id: projectId, label: proj().name })
                    : props.onShareProject?.(projectId, share)
              : undefined
          }
          onSelectProject={() => void props.workspaceSession?.selectProject(projectId)}
          onCreateThread={(worktree) => void createProjectThread(projectId, worktree)}
          renderThreadRow={renderThreadRow}
        />
      )}
    </Show>
  );

  const renderGroup = (groupId: string, index: () => number, body?: () => JSX.Element) => (
    <Show
      when={
        (showActive() ||
          groupById(groupId)?.projectIds.some((id) => projectThreads(id).length > 0)) &&
        groupById(groupId)
      }
    >
      {(group) => (
        <SidebarGroupBlock
          groupId={groupId}
          name={group().name}
          index={index()}
          projectCount={group().projectIds.length}
          acceptsProjects={!byDate()}
          open={!closedGroups().has(groupId)}
          onToggleOpen={() => toggleInSet(setClosedGroups, groupId)}
          renaming={renamingGroupId() === groupId}
          renameDraft={groupDraft()}
          onStartRename={() => {
            setGroupDraft(group().name);
            setRenamingGroupId(groupId);
          }}
          onRenameDraftChange={setGroupDraft}
          onCommitRename={() => commitGroupRename(groupId)}
          onCancelRename={() => setRenamingGroupId(null)}
          menuOpen={openMenuGroupId() === groupId}
          onToggleMenu={() => setOpenMenuGroupId((prev) => (prev === groupId ? null : groupId))}
          onCloseMenu={() => setOpenMenuGroupId(null)}
          onDelete={() => updateLayout((current) => removeGroup(current, groupId))}
        >
          {body ? (
            body()
          ) : (
            <For each={group().projectIds}>
              {(projectId, projectIndex) => renderProject(projectId, groupId, projectIndex)}
            </For>
          )}
        </SidebarGroupBlock>
      )}
    </Show>
  );

  return (
    <aside
      ref={drag.ref}
      aria-label={t('chat.threads.heading')}
      class="w-sidebar shrink-0 h-full min-h-0 flex flex-col gap-2 px-3 pb-3 pt-0 bg-bg-subtle overflow-hidden"
    >
      {/* The title (or the open search), then Search, Explorer Settings and collapse at the right. */}
      <div class="ura-sidebar-header shrink-0 flex items-center justify-end gap-1">
        <Show when={!archiveMode() && !searchShown()}>
          <h2 class="ura-sidebar-title m-0 flex-1 min-w-0 truncate">{t('chat.threads.heading')}</h2>
        </Show>
        <Show when={archiveMode()}>
          <div
            class={`ura-sidebar-pane-title min-w-0 flex items-center gap-1${searchShown() ? '' : ' flex-1'}`}
          >
            <Show when={props.onToggleArchive}>
              {(onBack) => (
                <ChromeIconButton
                  variant="toolbar"
                  ariaLabel={t('chat.threads.archivedBack')}
                  title={t('chat.threads.archivedBack')}
                  onClick={() => onBack()()}
                  icon={() => (
                    <ChevronLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                  )}
                />
              )}
            </Show>
            <Show when={!searchShown()}>
              <h2 class="m-0 truncate text-caption font-label text-fg-primary">
                {t('chat.threads.archivedPane')}
              </h2>
            </Show>
          </div>
        </Show>
        <SidebarSearch
          open={searchShown()}
          onOpenChange={(open) => {
            setSearchOpen(open);
            if (!open) void props.session.search('');
          }}
          query={props.session.searchQuery()}
          onSearch={(text) => {
            // Once edited here, the field stays open when the query is cleared.
            setSearchOpen(true);
            void props.session.search(text);
          }}
          label={t('chat.threads.searchLabel')}
          placeholder={t('chat.threads.searchPlaceholder')}
          clearLabel={t('primitive.clear')}
        />
        <ChromeIconButton
          ref={(el) => {
            displayAnchorEl = el;
          }}
          variant="toolbar"
          ariaLabel={t('chat.threads.explorerSettings')}
          title={t('chat.threads.explorerSettings')}
          ariaHasPopup="menu"
          ariaExpanded={displayMenuOpen()}
          onClick={() => setDisplayMenuOpen((prev) => !prev)}
          icon={() => <ListSetting class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
        />
        <ContextMenu
          open={displayMenuOpen()}
          onClose={() => setDisplayMenuOpen(false)}
          ariaLabel={t('chat.threads.explorerSettings')}
          placement="down"
          align="end"
          anchorEl={() => displayAnchorEl}
        >
          <ContextMenuGroup heading={t('chat.threads.displayMode')}>
            <ContextMenuItem
              checked={displayMode() === 'grouped'}
              icon={<Folders class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={() => setDisplayMode('grouped')}
            >
              {t('chat.threads.displayMode.grouped')}
            </ContextMenuItem>
            <ContextMenuItem
              checked={displayMode() === 'segmented'}
              icon={<Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={() => setDisplayMode('segmented')}
            >
              {t('chat.threads.displayMode.segmented')}
            </ContextMenuItem>
            <ContextMenuItem
              checked={byDate()}
              icon={<Clock class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={() => setDisplayMode('date')}
            >
              {t('chat.threads.displayMode.date')}
            </ContextMenuItem>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup heading={t('chat.threads.sortBy')}>
            <For each={SORT_OPTIONS}>
              {(option) => (
                <ContextMenuItem
                  checked={sortMode() === option.mode}
                  icon={option.icon()}
                  hint={option.hint}
                  onSelect={() => setSortMode(option.mode)}
                >
                  {t(option.labelKey)}
                </ContextMenuItem>
              )}
            </For>
          </ContextMenuGroup>
          {/* What the list shows, apart from how it is grouped and sorted. */}
          <ContextMenuSeparator />
          <ContextMenuItem
            kind="checkbox"
            checked={showPinned()}
            icon={<Pin class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={() => setShowPinned((prev) => !prev)}
          >
            {t('chat.threads.filter.pinned')}
          </ContextMenuItem>
        </ContextMenu>
        <Show when={props.onCollapse}>
          {(onCollapse) => (
            <ChromeIconButton
              variant="toolbar"
              ariaLabel={t('chat.threads.collapsePane')}
              title={t('chat.threads.collapsePane')}
              onClick={() => onCollapse()()}
              icon={() => <PanelLeftOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            />
          )}
        </Show>
      </div>

      <Show when={!archiveMode()}>
        <div class="ura-sidebar-actions shrink-0">
          <Button
            variant="secondary"
            fullWidth
            class="ura-sidebar-new-btn"
            onClick={handleNewThread}
            leadingIcon={<PenLine class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            trailingIcon={
              props.newSessionShortcut ? (
                <kbd class="ura-sidebar-kbd">{props.newSessionShortcut}</kbd>
              ) : undefined
            }
          >
            {t('chat.threads.new')}
          </Button>
          {/* One tool row: the Active | Done switch, then New project and New group at the right. */}
          <div class="ura-sidebar-toolrow">
            <Show when={props.session.searchQuery().trim().length === 0}>
              <div class="ura-sidebar-view">
                <SegmentedControl
                  ariaLabel={t('chat.threads.viewLabel')}
                  compact
                  value={view()}
                  onChange={setView}
                  options={[
                    {
                      value: 'active',
                      label: t('chat.threads.viewActive'),
                      icon: () => <Pulse class="stroke-icon w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      value: 'done',
                      label: t('chat.threads.done'),
                      icon: () => <CircleCheck class="stroke-icon w-3.5 h-3.5 shrink-0" />,
                    },
                  ]}
                />
              </div>
            </Show>
            <div class="ura-sidebar-toolrow-actions">
              <ChromeIconButton
                ref={(el) => {
                  addProjectAnchorEl = el;
                }}
                variant="toolbar"
                ariaLabel={t('chat.threads.newProject')}
                title={t('chat.threads.newProject')}
                ariaHasPopup="menu"
                ariaExpanded={addProjectOpen()}
                disabled={addingProject() || !canAddProject()}
                onClick={() => setAddProjectOpen((prev) => !prev)}
                icon={() => <FolderPlus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              />
              <ChromeIconButton
                variant="toolbar"
                ariaLabel={t('chat.threads.newGroup')}
                title={t('chat.threads.newGroup')}
                disabled={showDone() || segmented() || byDate()}
                onClick={handleNewGroup}
                icon={() => <Folders class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              />
            </div>
            <Show when={canAddProject()}>
              <AddProjectPopover
                open={addProjectOpen()}
                anchorEl={() => addProjectAnchorEl}
                workspaceSession={props.workspaceSession}
                pickDirectory={props.pickDirectory}
                activeProjectId={activeProjectId()}
                hasCreateProjectThread={Boolean(props.onCreateProjectThread)}
                creatingProjectThread={props.creatingProjectThread}
                onCreateWorktree={(projectId) => void createProjectThread(projectId, true)}
                onImportAgents={props.onImportAgents}
                onBusyChange={setAddingProject}
                onClose={() => setAddProjectOpen(false)}
              />
            </Show>
          </div>
        </div>
      </Show>

      <div class="ura-scrollbar-frame ura-sidebar-scroll flex-1 min-h-0 flex flex-col">
        <div
          ref={listEl}
          class="ura-scrollbar-viewport flex-1 min-h-0 overflow-y-auto flex flex-col gap-1"
        >
          <Show
            when={props.session.searchQuery().trim().length > 0}
            fallback={
              <div class="flex flex-col gap-1">
                <div ref={swapEl} class="flex flex-col gap-1">
                  <Show when={showActive() && showPinned() && pinnedThreads().length > 0}>
                    <div class="ura-sidebar-group">
                      <button
                        type="button"
                        aria-expanded={pinnedOpen() ? 'true' : 'false'}
                        aria-controls={pinnedId}
                        onClick={() => setPinnedOpen((prev) => !prev)}
                        class="ura-sidebar-group-header"
                      >
                        <span class="inline-flex items-center gap-1.5 min-w-0">
                          <span class="ura-sidebar-swap" aria-hidden="true">
                            <Pin class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
                            <ChevronRight
                              class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                              data-open={pinnedOpen() ? 'true' : undefined}
                            />
                          </span>
                          <span class="truncate">{t('chat.threads.section.pinned')}</span>
                        </span>
                      </button>
                      <Collapse id={pinnedId} open={pinnedOpen()}>
                        <div class="ura-sidebar-group-body">
                          <ul class="ura-thread-list">
                            <For each={pinnedThreads()}>{renderThreadRow}</For>
                          </ul>
                        </div>
                      </Collapse>
                    </div>
                  </Show>

                  <Show
                    when={
                      !byDate() &&
                      (!segmented() || segmentProjectId() === '') &&
                      (showActive() || workspaceThreads().length > 0)
                    }
                  >
                    <div class="ura-sidebar-group" data-sb-loose>
                      {/* Same header grammar as a project, with a hover + that starts a Workspace
                          session. */}
                      <div class="ura-sidebar-group-header ura-sidebar-project-header">
                        <button
                          type="button"
                          aria-label={t('chat.threads.chatGroup')}
                          aria-expanded={groupOpen() ? 'true' : 'false'}
                          aria-controls={groupId}
                          data-icon-size="14"
                          onClick={() => setGroupOpen((prev) => !prev)}
                          class="ura-sidebar-group-toggle ura-icon-pressable"
                        >
                          <span class="ura-sidebar-swap" aria-hidden="true">
                            <Archive2 class="ura-sidebar-swap-rest stroke-icon w-3.5 h-3.5 shrink-0" />
                            <ChevronRight
                              class="ura-sidebar-swap-hover ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                              data-open={groupOpen() ? 'true' : undefined}
                            />
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-expanded={groupOpen() ? 'true' : 'false'}
                          aria-controls={groupId}
                          onClick={() => setGroupOpen((prev) => !prev)}
                          class="flex-1 min-w-0 inline-flex items-center border-0 bg-transparent p-0 text-left text-caption font-label text-fg-primary cursor-pointer"
                        >
                          <span class="truncate">{t('chat.threads.chatGroup')}</span>
                        </button>
                        <Show when={showActive()}>
                          <div class="ura-sidebar-group-trail">
                            <div class="ura-sidebar-project-actions">
                              <button
                                type="button"
                                aria-label={t('chat.threads.newInProject', {
                                  project: t('chat.threads.chatGroup'),
                                })}
                                title={t('chat.threads.newInProject', {
                                  project: t('chat.threads.chatGroup'),
                                })}
                                data-icon-size="14"
                                onClick={handleNewWorkspaceThread}
                                class="ura-sidebar-group-action ura-icon-pressable"
                              >
                                <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </Show>
                      </div>

                      <Collapse id={groupId} open={groupOpen()}>
                        <div class="ura-sidebar-group-body">
                          <Show
                            when={workspaceThreads().length > 0 || draftsOf(null).length > 0}
                            fallback={
                              <button
                                type="button"
                                data-sidebar-new-row="true"
                                title={t('chat.threads.empty')}
                                onClick={handleNewWorkspaceThread}
                                class="ura-sidebar-new-row"
                              >
                                <DashedOutline />
                                <PenLine
                                  class="stroke-icon w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span class="truncate">
                                  {t('chat.threads.newInProject', {
                                    project: t('chat.threads.chatGroup'),
                                  })}
                                </span>
                              </button>
                            }
                          >
                            <ul class="ura-thread-list" ref={looseFlipRef}>
                              {renderDrafts(null)}
                              <For each={workspaceThreads()}>{renderThreadRow}</For>
                            </ul>
                          </Show>
                        </div>
                      </Collapse>
                    </div>
                  </Show>

                  <Show when={byDate()}>
                    {dateList((projectId) => !groupedProjectIds().has(projectId ?? ''))}
                    <ByDateGroups
                      keys={topLevelKeys()}
                      renderGroup={(groupId, index) =>
                        renderGroup(groupId, index, () =>
                          dateList(
                            (id) => groupById(groupId)?.projectIds.includes(id ?? '') === true,
                          ),
                        )
                      }
                    />
                  </Show>
                  <Show
                    when={segmented()}
                    fallback={
                      <Show when={!byDate()}>
                        <div
                          class="ura-sidebar-tree"
                          ref={topFlipRef}
                          data-sb-root
                          data-sb-count={String(topLevelKeys().length)}
                        >
                          <For each={topLevelKeys()}>
                            {(key, index) =>
                              key.startsWith('group:')
                                ? renderGroup(key.slice('group:'.length), index)
                                : renderProject(key.slice('project:'.length), null, index)
                            }
                          </For>
                        </div>
                      </Show>
                    }
                  >
                    <Show when={segmentProjectId() !== '' && segmentProjectId()} keyed>
                      {(projectId) => (
                        <div class="ura-sidebar-tree" data-sb-segment={projectId}>
                          {renderProject(projectId, null, () => 0)}
                        </div>
                      )}
                    </Show>
                  </Show>

                  <Show
                    when={
                      !showActive() &&
                      (segmented()
                        ? viewThreads().filter(inSegment).length === 0
                        : viewThreads().length === 0)
                    }
                  >
                    <p class="m-0 px-2 py-1.5 text-caption text-fg-muted">
                      {archiveMode() ? t('chat.threads.archiveEmpty') : t('chat.threads.doneEmpty')}
                    </p>
                  </Show>
                </div>
              </div>
            }
          >
            <Show
              when={visibleSearchHits().length > 0}
              fallback={
                <p class="m-0 text-caption text-fg-muted">{t('chat.threads.searchEmpty')}</p>
              }
            >
              <For each={visibleSearchHits()}>
                {(hit: SearchHitItem) => (
                  <button
                    type="button"
                    onClick={() => {
                      void props.session.jumpToSearchHit(hit);
                    }}
                    class="text-left p-2 rounded-panel border border-solid border-border-subtle bg-bg-elevated hover:bg-element-fill-hover flex flex-col gap-1 cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                  >
                    <span class="text-body font-heading text-fg-primary truncate">
                      {titleOverrides()[hit.threadId] || hit.title}
                    </span>
                    <span class="text-caption text-fg-secondary break-words">{hit.excerpt}</span>
                  </button>
                )}
              </For>
            </Show>
          </Show>
        </div>
        <FloatingScrollbar viewport={() => listEl} />
      </div>

      <SidebarFooter
        envKind={props.envKind}
        onToggleEnv={props.onToggleEnv}
        onToggleArchive={props.onToggleArchive}
        archiveOpen={archiveMode()}
        segment={
          segmented()
            ? {
                value: segmentProjectId(),
                options: [
                  { id: '', label: t('chat.threads.chatGroup') },
                  ...projectsList().map((project) => ({
                    id: project.projectId,
                    label: project.name,
                  })),
                ],
                onChange: pickSegment,
              }
            : undefined
        }
      />

      <ModalShell
        open={pendingShare() !== null}
        size="sm"
        closeLabel={t('primitive.close')}
        title={shareTitle()}
        onClose={() => setPendingShare(null)}
        footer={
          <>
            <Button size="xs" variant="secondary" onClick={() => setPendingShare(null)}>
              {t('chat.threads.removalCancel')}
            </Button>
            <Button size="xs" variant="primary" onClick={confirmShare}>
              {t('chat.threads.shareSessionsConfirm')}
            </Button>
          </>
        }
      >
        <ul class="m-0 flex list-disc flex-col gap-2 pl-4 text-caption text-fg-secondary">
          <li>{t('chat.threads.shareSessionsPoint.all')}</li>
          <li>{t('chat.threads.shareSessionsPoint.secrets')}</li>
          <li>{t('chat.threads.shareSessionsPoint.signIns')}</li>
        </ul>
      </ModalShell>
      <ModalShell
        open={pendingRemoval() !== null}
        size="sm"
        closeLabel={t('primitive.close')}
        title={t('chat.threads.removeProjectConfirmTitle', { name: pendingRemoval()?.label ?? '' })}
        description={t(
          (props.projectSharing?.(pendingRemoval()?.id ?? '') ?? 'nothing') !== 'nothing'
            ? 'chat.threads.removeSharedProjectConfirmBody'
            : 'chat.threads.removeProjectConfirmBody',
        )}
        onClose={() => setPendingRemoval(null)}
        footer={
          <>
            <Button size="xs" variant="secondary" onClick={() => setPendingRemoval(null)}>
              {t('chat.threads.removalCancel')}
            </Button>
            <Button size="xs" variant="destructive" onClick={confirmRemoval}>
              {t('chat.threads.removeProject')}
            </Button>
          </>
        }
      />
    </aside>
  );
}
