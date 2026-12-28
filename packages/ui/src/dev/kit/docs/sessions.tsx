import type { JSX } from '@solidjs/web';
import type { ProjectRecord, SearchHitItem, ThreadFilter, ThreadListItem } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import { DraftTargetBar } from '../../../components/chat/composer/DraftTargetBar';
import {
  addGroup,
  moveProject,
  readSidebarLayout,
  writeSidebarLayout,
} from '../../../components/chat/sidebar/sidebar-layout';
import { ThreadSidebar } from '../../../components/chat/ThreadSidebar';
import { type ChatSession, createChatSession } from '../../../lib/chat-session';
import type { ComposerStoragePort } from '../../../lib/composer-preferences';
import { createDraftTarget } from '../../../lib/draft-target';
import { createEngineIpc } from '../../../lib/engine-ipc';
import { createOrderedDraft } from '../../../lib/ordered-draft';
import { createSyncedSignal } from '../../../lib/sync-signal';
import type { WorkspaceSession } from '../../../lib/workspace-session';
import { SegmentedControl, Switch, toast } from '../../../primitives';
import { formatForDisplay } from '../../../primitives/hotkeys';
import { appHotkeys } from '../../../registries/appHotkeys';
import { type ComponentDocEntry, type KitFrameHeight, kitFrameHeightClass } from '../types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Sample projects for the kit. Their ids start with kit- so they never match a real project. */
const kitProject = (projectId: string, name: string, defaultBranch: string): ProjectRecord => ({
  projectId,
  name,
  rootPath: `C:/Users/you/projects/${name}`,
  envKind: 'windows',
  distro: null,
  defaultBranch,
  createdAt: 0,
  updatedAt: 0,
});
const KIT_PROJECTS: readonly ProjectRecord[] = [
  kitProject('kit-usagii', 'usagii', 'dev'),
  kitProject('kit-site', 'usagii-site', 'main'),
  kitProject('kit-notes', 'nihongo-notes', 'main'),
];

/** The sample group the kit files the two usagii projects under. */
const KIT_GROUP = { id: 'kit-group-work', name: 'Work', projectIds: ['kit-usagii', 'kit-site'] };

interface KitThread extends ThreadListItem {
  /** The sample project this chat belongs to, if any. */
  readonly project?: string;
  /** The worktree branch shown on the row, if any. */
  readonly worktree?: string;
  /** The branch of a chat that works in the project folder itself (no worktree). */
  readonly branch?: string;
}

function sampleThreads(now: number): KitThread[] {
  const base = { archived: false, pinned: false, activeTurnId: null } as const;
  return [
    {
      ...base,
      threadId: 'kit-composer',
      title: 'Composer and model picker redesign',
      updatedAt: now - 2 * MINUTE,
      activeTurnId: 'kit-turn',
      project: 'kit-usagii',
      worktree: 'feat/composer-redesign',
      diffStats: { additions: 1840, deletions: 612 },
    },
    {
      ...base,
      threadId: 'kit-explorer',
      title: 'Folder tree file explorer',
      updatedAt: now - 25 * MINUTE,
      reviewStatus: 'needs_review',
      project: 'kit-usagii',
      worktree: 'feat/folder-tree',
      diffStats: { additions: 420, deletions: 96 },
    },
    {
      ...base,
      threadId: 'kit-approval',
      title: 'Add Experiential Labs to providers',
      updatedAt: now - 3 * HOUR,
      reviewStatus: 'needs_input',
      project: 'kit-usagii',
      branch: 'dev',
    },
    {
      ...base,
      threadId: 'kit-landing',
      title: 'Landing page hero copy',
      updatedAt: now - 6 * HOUR,
      project: 'kit-site',
      branch: 'main',
    },
    {
      ...base,
      threadId: 'kit-kana',
      title: 'Spaced repetition for kana cards',
      updatedAt: now - 2 * DAY,
      project: 'kit-notes',
      branch: 'main',
    },
    {
      ...base,
      threadId: 'kit-pinned',
      title: 'Release checklist',
      pinned: true,
      updatedAt: now - 5 * DAY,
      lastReply: 'Everything on the list is done except the changelog, which needs your notes.',
    },
    {
      ...base,
      threadId: 'kit-loose',
      title: 'Quick question about Solid effects',
      updatedAt: now - 40 * MINUTE,
      lastReply: 'Yes. In Solid 2 an effect has a compute part and an apply part.',
    },
    {
      ...base,
      threadId: 'kit-old',
      title: 'Old CI timeout investigation',
      archived: true,
      updatedAt: now - 20 * DAY,
      project: 'kit-usagii',
    },
  ];
}

/**
 * The sidebar remembers which project and worktree each chat belongs to in local storage. The kit
 * adds its own kit- chats to those maps, keeping every other entry, so the sample chats sit under
 * their projects without touching real ones.
 */
function seedStoredMap(key: string, entries: Record<string, string>): void {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    const current =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    window.localStorage.setItem(key, JSON.stringify({ ...current, ...entries }));
  } catch {
    // Storage may be off; the chats then show under Chats instead of their projects.
  }
}

function seedThreadMaps(threads: readonly KitThread[]): void {
  const projects: Record<string, string> = {};
  const worktrees: Record<string, string> = {};
  const branches: Record<string, string> = {};
  for (const thread of threads) {
    if (thread.project) projects[thread.threadId] = thread.project;
    if (thread.worktree) worktrees[thread.threadId] = thread.worktree;
    if (thread.branch) branches[thread.threadId] = thread.branch;
  }
  seedStoredMap('usagii.threadProjects', projects);
  seedStoredMap('usagii.threadWorktrees', worktrees);
  seedStoredMap('usagii.threadBranches', branches);
  seedKitGroup();
}

/**
 * Files the usagii projects under a sample Work group, once: if the stored layout already places
 * any kit project (you moved one, or deleted the group), the kit leaves your arrangement alone.
 */
function seedKitGroup(): void {
  try {
    const storage = window.localStorage;
    const layout = readSidebarLayout(storage);
    const kitIds = new Set(KIT_PROJECTS.map((project) => project.projectId));
    const placed =
      layout.order.some((entry) => kitIds.has(entry.id)) ||
      layout.groups.some(
        (group) => group.id === KIT_GROUP.id || group.projectIds.some((id) => kitIds.has(id)),
      );
    if (placed) return;
    let next = addGroup(layout, KIT_GROUP.id, KIT_GROUP.name);
    for (const [index, projectId] of KIT_GROUP.projectIds.entries()) {
      next = moveProject(next, projectId, { groupId: KIT_GROUP.id, index });
    }
    writeSidebarLayout(storage, next);
  } catch {
    // Storage may be off; the projects then show without the group.
  }
}

const strip = ({ project: _p, worktree: _w, branch: _b, ...item }: KitThread): ThreadListItem =>
  item;

/**
 * A chat session for the sidebar, backed by the sample chats above. Selecting, pinning, archiving,
 * new chats and search change the list in memory the way the engine's replies would. Every other
 * request fails, as the kit has no engine.
 */
function createKitSessions(options: { readonly empty: () => boolean }): {
  readonly session: ChatSession;
  readonly workspace: WorkspaceSession;
  readonly createProjectThread: (projectId: string) => Promise<{ threadId: string } | null>;
  readonly deleteThread: (threadId: string) => void;
  readonly removeProject: (projectId: string) => void;
} {
  const initial = sampleThreads(Date.now());
  seedThreadMaps(initial);
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>(initial.map(strip));
  const [activeId, setActiveId] = createSyncedSignal<string | null>('kit-composer');
  const [filter, setFilterValue] = createSyncedSignal<ThreadFilter>('active');
  const [query, setQuery] = createSyncedSignal('');
  const [projects, setProjects] = createSyncedSignal<readonly ProjectRecord[]>(KIT_PROJECTS);
  const [activeProject, setActiveProject] = createSyncedSignal<string | null>('kit-usagii');
  let counter = 0;

  let saved: string | null = null;
  const composerStorage: ComposerStoragePort = {
    load: () => saved,
    save: (preferences) => {
      saved = JSON.stringify(preferences);
    },
  };
  const [draftOpen, setDraftOpen] = createSyncedSignal(false);
  const base = createChatSession(
    createEngineIpc(async () => {
      throw new Error('The component kit has no engine.');
    }),
    { composerStorage },
  );

  const visible = (): readonly ThreadListItem[] => {
    if (options.empty()) return [];
    const list = threads();
    switch (filter()) {
      case 'all':
        return list;
      case 'archived':
        return list.filter((item) => item.archived);
      case 'pinned':
        return list.filter((item) => item.pinned && !item.archived);
      default:
        return list.filter((item) => !item.archived);
    }
  };
  const update = (threadId: string, change: Partial<ThreadListItem>): void => {
    setThreads((list) =>
      list.map((item) => (item.threadId === threadId ? { ...item, ...change } : item)),
    );
  };
  const addThread = (title: string): string => {
    counter += 1;
    const threadId = `kit-new-${counter}`;
    setThreads((list) => [
      {
        threadId,
        title,
        archived: false,
        pinned: false,
        updatedAt: Date.now(),
        activeTurnId: null,
      },
      ...list,
    ]);
    setActiveId(threadId);
    return threadId;
  };
  const hits = (): readonly SearchHitItem[] => {
    const q = query().trim().toLowerCase();
    if (!q) return [];
    return visible()
      .filter((item) => item.title.toLowerCase().includes(q))
      .slice(0, 8)
      .map((item, index) => ({
        sourceId: `kit-hit-${index}`,
        threadId: item.threadId,
        seq: String(index),
        caret: 0,
        title: item.title,
        excerpt: `…a message in ${item.title} that mentions ${query().trim()}…`,
      }));
  };

  const session: ChatSession = {
    ...base,
    threads: visible,
    activeThreadId: activeId,
    activeThread: () => null,
    pendingApprovals: () => [],
    filter,
    setFilter: async (next) => {
      setFilterValue(next);
    },
    searchQuery: query,
    searchHits: hits,
    search: async (next) => {
      setQuery(next);
    },
    jumpToSearchHit: async (hit) => {
      setActiveId(hit.threadId);
      setQuery('');
    },
    selectThread: async (threadId) => {
      setActiveId(threadId);
    },
    pinThread: async (threadId, pinned) => update(threadId, { pinned }),
    archiveThread: async (threadId, archived) => update(threadId, { archived }),
    createAndOpenThread: async (title) => addThread(title),
    // The thread only exists once a message is sent, so the kit just leaves the open session.
    startNewSession: (projectId?: string | null) => {
      setActiveId(null);
      setDraftOpen(false);
      const project = projects().find((item) => item.projectId === projectId);
      toast.info(
        project
          ? `New session in ${project.name}: a blank draft opens, and the session is created on the first message`
          : 'New session: a blank chat opens, and the session is created on the first message',
      );
    },
    // One unsent new session, to show its row.
    newSessionDrafts: () =>
      options.empty()
        ? []
        : [{ id: 'kit-draft', projectId: null, title: 'Compare the two parsers' }],
    openDraftId: () => (activeId() === null && draftOpen() ? 'kit-draft' : null),
    openNewSessionDraft: () => {
      setActiveId(null);
      setDraftOpen(true);
    },
    // There is no composer on this page, so attaching a session says what it attached.
    updateCurrentDraft: (updater) => {
      const attached = updater(createOrderedDraft()).parts.find(
        (part) => part.kind === 'forge_ref',
      );
      if (attached && 'label' in attached) toast.info(`Attached ${attached.label} as context`);
    },
  };

  const workspace = {
    projects,
    activeProjectId: activeProject,
    activeWorktreePath: () => null,
    gitStatus: () => null,
    errorCode: () => null,
    selectProject: async (projectId: string) => {
      setActiveProject(projectId);
    },
    importProject: async (rootPath: string) => {
      const name = rootPath.split(/[\\/]/).filter(Boolean).pop() ?? rootPath;
      counter += 1;
      setProjects((list) => [
        ...list,
        { ...KIT_PROJECTS[0], projectId: `kit-added-${counter}`, name, rootPath } as ProjectRecord,
      ]);
      return true;
    },
    createProject: async (input: { rootPath: string; name?: string }) => {
      const name = input.name ?? input.rootPath.split(/[\\/]/).filter(Boolean).pop() ?? 'project';
      counter += 1;
      setProjects((list) => [
        ...list,
        {
          ...KIT_PROJECTS[0],
          projectId: `kit-added-${counter}`,
          name,
          rootPath: input.rootPath,
        } as ProjectRecord,
      ]);
      return true;
    },
  } as unknown as WorkspaceSession;

  const createProjectThread = async (projectId: string): Promise<{ threadId: string } | null> => {
    const threadId = addThread('New chat');
    seedStoredMap('usagii.threadProjects', { [threadId]: projectId });
    return { threadId };
  };

  const deleteThread = (threadId: string): void => {
    setThreads((list) => list.filter((item) => item.threadId !== threadId));
  };
  const removeProject = (projectId: string): void => {
    setProjects((list) => list.filter((project) => project.projectId !== projectId));
  };

  return { session, workspace, createProjectThread, deleteThread, removeProject };
}

/** A bordered box of the app's sidebar height, since the pane fills its parent. */
const frame = (body: JSX.Element, height: KitFrameHeight = 560): JSX.Element => (
  <div
    class={`${kitFrameHeightClass(height)} w-fit flex rounded-panel border border-solid border-border-subtle bg-bg-canvas overflow-hidden`}
  >
    {body}
  </div>
);

function SessionsDemo(): JSX.Element {
  const [env, setEnv] = createSignal<'local' | 'wsl'>('local');
  const [empty, setEmpty] = createSignal(false);
  const [withProjects, setWithProjects] = createSignal(true);
  const [pane, setPane] = createSignal<'sessions' | 'archive'>('sessions');
  const kit = createKitSessions({ empty });
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-4">
        <SegmentedControl
          ariaLabel="Environment"
          compact
          value={env()}
          onChange={setEnv}
          options={[
            { value: 'local', label: 'Local' },
            { value: 'wsl', label: 'WSL' },
          ]}
        />
        <Switch label="Projects" checked={withProjects()} onChange={setWithProjects} />
        <Switch label="No chats" checked={empty()} onChange={setEmpty} />
      </div>
      {frame(
        // The archived pane is a second left pane, so it takes the sidebar's place. Like the
        // app, no onCollapse: the canvas Toggle sidebar dock collapses the pane there.
        <Show
          when={pane() === 'archive'}
          fallback={
            <ThreadSidebar
              session={kit.session}
              workspaceSession={withProjects() ? kit.workspace : undefined}
              onCreateProjectThread={withProjects() ? kit.createProjectThread : undefined}
              envKind={env()}
              onToggleEnv={() => setEnv((prev) => (prev === 'local' ? 'wsl' : 'local'))}
              onDeleteThread={kit.deleteThread}
              onRemoveProject={withProjects() ? kit.removeProject : undefined}
              onToggleArchive={() => setPane('archive')}
              newSessionShortcut={formatForDisplay(appHotkeys['thread.new'].hotkey ?? 'Mod+N')}
            />
          }
        >
          <ThreadSidebar
            mode="archive"
            session={kit.session}
            workspaceSession={withProjects() ? kit.workspace : undefined}
            envKind={env()}
            onToggleEnv={() => setEnv((prev) => (prev === 'local' ? 'wsl' : 'local'))}
            onDeleteThread={kit.deleteThread}
            onToggleArchive={() => setPane('sessions')}
          />
        </Show>,
      )}
    </div>
  );
}

export const sessionsDocs: readonly ComponentDocEntry[] = [
  {
    id: 'thread-sidebar',
    name: 'ThreadSidebar',
    section: 'workspace',
    status: 'canonical',
    summary:
      "The sessions pane on the left of the chat. Its header names the pane (Sessions) and holds a Search button and the Explorer Settings button at the right. Search opens a pill field in the title's place, like the Settings search: Escape clears it, then closes it, and it stays open while a search is running. Explorer Settings holds the display mode, the Sort by choices and Show pinned. The display mode is one of three views: All projects (every project, filed in your groups), One project (one project at a time, picked at the bottom of the pane) and By date (every session under a Today, Yesterday, 3 days ago, 2 weeks ago… heading by its last activity, with its project's name above its title; every row there, drafts included, has three lines (project, name, then the branch or the last reply's start), so all rows are the same height; your groups keep the same block, order and open state as in All projects, with their own date headings inside, and sessions outside any group are dated above them; drafts lead Today; sessions can't be dragged there because it has no folders, but groups can, and moving one moves it in All projects too). Sort by still orders the sessions inside each date, and Oldest runs the dates oldest first too. Under the header sits a full-width 32px New session pill with its New session shortcut (Ctrl+N, or ⌘N on macOS; it follows a rebinding in Settings → Keybindings and hides when unbound) as a key hint at its right edge, then 12px below, one tool row: the 32px Active and Done switch, each segment with its icon, and New project and New group as toolbar icons at the right. No divider: spacing separates the actions from the list. Active shows pinned sessions first, then Workspace (sessions with no project), then your groups and projects, and Done shows the sessions you marked as done, filed the same way. A row shows the session name and, under it, its branch, with the worktree icon when it runs in its own worktree; a session with no branch shows the start of its last reply there instead, fading out at the end of the line (No reply yet before the first one), and a draft says Not sent yet, so every row has two lines. Drag a session into or out of a folder in its own project, a project into or out of a group, or a group to a new place; a session never leaves its project, because its worktree and history belong there; everything springs into place, and the order is saved between visits. Click a project or group line to open or close it; its folder icon turns into the open arrow on hover. An empty Workspace or project shows a dashed New session in … row that starts one there, and the Workspace header has the same hover + as a project, and the collapse arrow has no hover fill of its own. Show pinned sits last in the Explorer Settings menu, below its own separator. The selected session has the amber row fill and no outline; top-level projects and groups sit 6px apart. The ••• menus, which right-clicking also opens, are context menus: Attach session as context (when another session is open), Move to with a nested menu of the folders in the session's own project, and Archive and Delete last. Delete session and Remove project ask first in a dialog. New session opens the project's own blank draft, so each project keeps the half-written message you left there. The bottom row has an archive button, which opens the archived sessions pane in the sidebar's place, and an environment button whose icon shows Local or WSL and whose menu switches between them. In the app the title bar's sidebar toggle collapses the pane. The sample sessions live in memory, so pinning, archiving, deleting, new sessions, groups, dragging and search all work here.",
    importStatement: "import { ThreadSidebar } from '../components/chat/ThreadSidebar';",
    sourcePath: 'packages/ui/src/components/chat/ThreadSidebar.tsx',
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description:
          'Supplies the chats, the selected chat, the filter and search, and the actions to select, pin, archive and start chats.',
      },
      {
        name: 'workspaceSession',
        type: 'WorkspaceSession',
        description:
          'Optional. Supplies the projects for the project groups and the Add project menu. Without it, all chats sit under one group.',
      },
      {
        name: 'onCreateProjectThread',
        type: '(projectId: string, worktree: boolean) => Promise<{ threadId: string; branch?: string } | null>',
        description:
          'Optional. Adds a New chat button to each project group, and a new worktree option to the Add project menu.',
      },
      {
        name: 'creatingProjectThread',
        type: 'boolean',
        description: 'Disables the project New chat buttons while a chat is being made.',
      },
      {
        name: 'pickDirectory',
        type: 'DirectoryPickerFn',
        description:
          'Optional. Opens the system folder picker for Add project. Without it, the menu asks for a path instead.',
      },
      {
        name: 'envKind',
        type: "'local' | 'wsl'",
        description: 'Which environment the switcher at the bottom shows.',
      },
      {
        name: 'onToggleEnv',
        type: '() => void',
        description: 'Called when the environment switcher is pressed.',
      },
      {
        name: 'onCollapse',
        type: '() => void',
        description:
          'Optional. Adds a collapse button to the header, which hides the pane. The app shell does not pass it: it collapses the pane with the canvas Toggle sidebar dock.',
      },
      {
        name: 'onDeleteThread',
        type: '(threadId: string) => void',
        description:
          "Optional. Adds Delete session, in red and last, to each session menu. It runs only after the person confirms in a dialog. A running session can't be deleted until it is stopped.",
      },
      {
        name: 'onRemoveProject',
        type: '(projectId: string) => void',
        description:
          'Optional. Adds Remove project, in red and last, to each project menu. It runs only after the person confirms in a dialog; the folder on disk stays.',
      },
      {
        name: 'mode',
        type: "'sessions' | 'archive'",
        description:
          "Optional. 'archive' makes it the archived sessions pane: a back button and title at the top, the archived sessions filed by project, and no new-session buttons. In the app it is its own left pane.",
      },
      {
        name: 'onToggleArchive',
        type: '() => void',
        description:
          'Optional. Adds the archive button to the bottom row, beside the environment button. It opens the archived pane, and in the archived pane it and the back button go back.',
      },
    ],
    guidelines: {
      doUse: [
        'Give it a parent with a fixed height: the list scrolls inside and the bottom row stays at the bottom.',
        'Share one chat session with the timeline, so selecting a row opens that chat.',
        'Use groups for projects you work on together; groups hold projects, and projects hold sessions.',
        'Use folders to sort sessions inside a project; Move to and drag only offer folders of the same project.',
        "Call session.startNewSession(projectId) for a project's New session, so it opens a blank draft there; drafts with anything in them are listed from session.newSessionDrafts().",
      ],
      avoid: [
        'Moving a session to another project: it keeps running in the worktree it started in, so the pane refuses that move.',
        'Deleting or removing without the confirm dialog; both are permanent from the pane.',
        'Do not set its width: it uses the sidebar width token so it lines up with the drawer.',
        'Do not filter the chat list before passing it in: the pane splits pinned, project and archived chats itself.',
      ],
    },
    playground: () => <SessionsDemo />,
    examples: [
      {
        title: 'Without projects',
        description: 'With no workspace session, every chat sits under one Chats group.',
        render: () => {
          const kit = createKitSessions({ empty: () => false });
          return frame(
            <ThreadSidebar session={kit.session} envKind="local" onToggleEnv={() => undefined} />,
            420,
          );
        },
      },
      {
        title: 'No chats yet',
        render: () => {
          const kit = createKitSessions({ empty: () => true });
          return frame(
            <ThreadSidebar
              session={kit.session}
              workspaceSession={kit.workspace}
              envKind="local"
              onToggleEnv={() => undefined}
            />,
            320,
          );
        },
      },
    ],
    keywords: [
      'sessions',
      'threads',
      'chats',
      'sidebar',
      'projects',
      'pinned',
      'archived',
      'search',
      'groups',
      'drag',
      'worktree',
      'branch',
    ],
  },
  {
    id: 'draft-target-bar',
    name: 'DraftTargetBar',
    section: 'chat',
    status: 'canonical',
    summary:
      'The row under the composer on a blank new-session draft, saying where its first turn will run: Project ▾, Branch ▾ and a Local / New worktree toggle, as quiet 24px pill chips split by short hairlines. The project menu lists Workspace and your projects, then a separator and New project…, which opens the Add project flow and picks the project it adds. Picking a project carries what you typed over and moves Git, the explorer and the Inspector to it; picking Workspace hides the branch and mode chips, since a Workspace session has no project. The branch menu lists the project branches with the current one marked, then a separator and New branch…, which turns the chip into an inline name field (Enter creates and switches to it, Escape cancels). Local runs in the project folder (on the picked branch, checked out when you send); New worktree gives the session its own worktree started from the picked branch. Nothing happens until the first message is sent, and the picks reset on any other draft, project or session. The sample data lives in memory.',
    importStatement: "import { DraftTargetBar } from '../components/chat/composer/DraftTargetBar';",
    sourcePath: 'packages/ui/src/components/chat/composer/DraftTargetBar.tsx',
    props: [
      {
        name: 'session',
        type: 'ChatSession',
        description:
          'Supplies the open draft project (newSessionProjectId) and moves the draft with retargetNewSession.',
      },
      {
        name: 'workspaceSession',
        type: 'WorkspaceSession',
        description:
          'Supplies the projects, branches and current branch, and creates branches and follows the picked project.',
      },
      {
        name: 'target',
        type: 'DraftTarget',
        description:
          'The branch and Local / New worktree picks (createDraftTarget in lib/draft-target.ts), shared with the Inspector and the hook that starts the session.',
      },
      {
        name: 'pickDirectory',
        type: 'DirectoryPickerFn',
        description: 'Optional. The system folder picker for New project….',
      },
      {
        name: 'onError',
        type: '(message: string) => void',
        description:
          'Optional. Reports a branch that could not be created (the app shows a toast).',
      },
    ],
    guidelines: {
      doUse: [
        'Show it only while a blank draft is open (no active thread); the session keeps its checkout after the first message.',
        'Apply the picks in the thread-creation hook, and throw there if a checkout fails so the draft stays to retry.',
      ],
      avoid: [
        'Checking out a branch as soon as it is picked: the project folder only changes when the session starts.',
        'Showing the branch or mode chips for the Workspace: it has no project, so there is nothing to check out.',
      ],
    },
    playground: () => <DraftTargetDemo />,
    keywords: ['composer', 'draft', 'new session', 'project', 'branch', 'worktree', 'local'],
  },
];

/** In-memory session and workspace with two projects and a few branches, for the draft row. */
function DraftTargetDemo(): JSX.Element {
  const projects = KIT_PROJECTS.slice(0, 2) as readonly ProjectRecord[];
  const [projectId, setProjectId] = createSyncedSignal<string | null>(
    projects[0]?.projectId ?? null,
  );
  const [branches, setBranches] = createSyncedSignal<readonly string[]>([
    'main',
    'dev',
    'feat/sidebar-tidy',
  ]);
  const [current, setCurrent] = createSyncedSignal('dev');
  const target = createDraftTarget();
  const session = {
    activeThreadId: () => null,
    newSessionProjectId: projectId,
    retargetNewSession: (id: string | null) => {
      setProjectId(id);
      target.reset();
    },
  } as unknown as ChatSession;
  const workspace = {
    projects: () => projects,
    activeProjectId: projectId,
    activeWorktreePath: () => null,
    gitStatus: () => ({ branch: current() }),
    branches,
    loadBranches: async () => undefined,
    selectProject: async () => true,
    createBranch: async (name: string) => {
      setBranches((list) => [...list, name]);
      setCurrent(name);
      return true;
    },
  } as unknown as WorkspaceSession;
  return (
    <div class="w-full flex flex-col gap-3">
      <div class="rounded-panel border border-solid border-border-subtle bg-bg-canvas p-3">
        <DraftTargetBar
          session={session}
          workspaceSession={workspace}
          target={target}
          onError={(message) => toast.error(message)}
        />
      </div>
      <p class="text-caption text-fg-muted m-0">
        {projectId() === null
          ? 'Workspace: no branch or checkout.'
          : `${target.mode() === 'worktree' ? 'New worktree from' : 'Runs on'} ${target.branch() ?? current()}`}
      </p>
    </div>
  );
}
