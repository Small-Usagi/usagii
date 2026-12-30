import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { ProjectRecord, ProjectSharing, ThreadListItem } from '@usagii/shared';
import { flush } from 'solid-js';
import { resolveSidebarDrop } from '../src/components/chat/sidebar/sidebar-drag';
import {
  addFolder,
  EMPTY_FOLDERS,
  fileSentDraft,
  folderOfThread,
  foldersOfProject,
  readFolderState,
  removeFolder,
  renameFolder,
  setThreadFolder,
  writeFolderState,
} from '../src/components/chat/sidebar/sidebar-folders';
import { readSidebarLayout } from '../src/components/chat/sidebar/sidebar-layout';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { createI18n } from '../src/i18n/catalog';
import { EN_CATALOG } from '../src/i18n/locales/en';
import type { ChatSession } from '../src/lib/chat-session';
import type { NewSessionDraft } from '../src/lib/new-session-drafts';
import { createOrderedDraft, type OrderedDraftState } from '../src/lib/ordered-draft';
import { createSyncedSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

const project = (projectId: string, name: string): ProjectRecord =>
  ({
    projectId,
    name,
    rootPath: `/repo/${name}`,
    envKind: 'windows',
    distro: null,
    defaultBranch: 'main',
    createdAt: 0,
    updatedAt: 0,
  }) as ProjectRecord;

const thread = (threadId: string, title: string): ThreadListItem => ({
  threadId,
  title,
  archived: false,
  pinned: false,
  updatedAt: Date.now(),
  activeTurnId: null,
});

function makeSessions(archived: readonly string[] = [], savedFilter = 'active') {
  const [threads] = createSyncedSignal<readonly ThreadListItem[]>(
    [
      thread('t-wt', 'Worktree session'),
      thread('t-main', 'Main folder session'),
      thread('t-loose', 'Loose session'),
    ].map((item) => ({
      ...item,
      archived: archived.includes(item.threadId),
      ...(item.threadId === 't-loose' ? { lastReply: 'The fix is in parser.ts now.' } : {}),
    })),
  );
  const [active, setActive] = createSyncedSignal<string | null>(null);
  const session = {
    threads,
    activeThreadId: active,
    activeThread: () => null,
    pendingApprovals: () => [],
    filter: () => savedFilter,
    searchQuery: () => '',
    searchHits: () => [],
    search: async () => {},
    setFilter: async () => {},
    selectThread: async (id: string) => setActive(id),
    pinThread: async () => {},
    archiveThread: async () => {},
    createAndOpenThread: async () => 't-new',
    startNewSession: () => setActive(null),
  } as unknown as ChatSession;
  const workspace = {
    projects: () => [project('p-app', 'app'), project('p-site', 'site')],
    activeProjectId: () => 'p-app',
    activeWorktreePath: () => null,
    gitStatus: () => null,
    errorCode: () => null,
    selectProject: async () => {},
  } as unknown as WorkspaceSession;
  return { session, workspace };
}

interface SidebarOptions {
  readonly onDeleteThread?: (threadId: string) => void;
  readonly onRemoveProject?: (projectId: string) => void;
  readonly projectSharing?: (projectId: string) => ProjectSharing | undefined;
  readonly onShareProject?: (projectId: string, share: ProjectSharing) => void;
  readonly filters?: string[];
  readonly noWorkspace?: boolean;
  readonly archived?: readonly string[];
  readonly mode?: 'sessions' | 'archive';
  readonly onToggleArchive?: () => void;
  readonly active?: string;
  readonly drafts?: unknown[];
  readonly savedFilter?: string;
  readonly hiddenThreadIds?: ReadonlySet<string>;
  /** Puts the list in search mode with these hits. */
  readonly searchHits?: readonly { threadId: string; title: string; excerpt: string }[];
  readonly newSessionShortcut?: string;
  /** A search query that the session really stores, so clearing it shows. */
  readonly liveSearch?: string;
}

function renderSidebar(onCollapse?: () => void, options: SidebarOptions = {}) {
  const { session, workspace } = makeSessions(options.archived, options.savedFilter);
  if (options.active) void session.selectThread(options.active);
  if (options.searchHits) {
    const hits = options.searchHits;
    Object.assign(session, { searchQuery: () => 'hit', searchHits: () => hits });
  }
  if (options.liveSearch !== undefined) {
    const [query, setQuery] = createSyncedSignal(options.liveSearch);
    Object.assign(session, {
      searchQuery: query,
      search: async (text: string) => setQuery(text),
    });
  }
  if (options.drafts) {
    const drafts = options.drafts;
    (session as unknown as { updateCurrentDraft: unknown }).updateCurrentDraft = (
      updater: (prev: OrderedDraftState) => OrderedDraftState,
    ) => {
      drafts.push(updater(createOrderedDraft()));
    };
  }
  if (options.filters) {
    const filters = options.filters;
    (session as unknown as { setFilter: (f: string) => Promise<void> }).setFilter = async (f) => {
      filters.push(f);
    };
  }
  const i18n = createI18n('en');
  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ThreadSidebar
        session={session}
        workspaceSession={options.noWorkspace ? undefined : workspace}
        onCreateProjectThread={options.noWorkspace ? undefined : async () => null}
        envKind="local"
        onToggleEnv={() => {}}
        onCollapse={onCollapse}
        onDeleteThread={options.onDeleteThread}
        hiddenThreadIds={options.hiddenThreadIds}
        onRemoveProject={options.onRemoveProject}
        projectSharing={options.projectSharing}
        onShareProject={options.onShareProject}
        mode={options.mode}
        onToggleArchive={options.onToggleArchive}
        newSessionShortcut={options.newSessionShortcut}
      />
    </PrimitiveI18nProvider>
  ));
}

const rowOf = (container: HTMLElement, title: string): HTMLElement => {
  const row = [...container.querySelectorAll<HTMLElement>('.ura-thread-row')].find((el) =>
    el.textContent?.includes(title),
  );
  if (!row) throw new Error(`no row for ${title}`);
  return row;
};

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(
    'usagii.threadProjects',
    JSON.stringify({ 't-wt': 'p-app', 't-main': 'p-app' }),
  );
  window.localStorage.setItem('usagii.threadWorktrees', JSON.stringify({ 't-wt': 'feat/tree' }));
  window.localStorage.setItem('usagii.threadBranches', JSON.stringify({ 't-main': 'dev' }));
});

afterEach(() => cleanup());

describe('ThreadSidebar redesign', () => {
  test('rows show the branch on a second line, with the worktree icon only for worktrees', () => {
    const { container } = renderSidebar();
    const wt = rowOf(container, 'Worktree session');
    expect(wt.getAttribute('data-two-line')).toBe('true');
    expect(wt.querySelector('.ura-thread-row-meta')?.textContent).toContain('feat/tree');
    expect(wt.querySelector('[role="img"][aria-label="Worktree"]')).not.toBeNull();

    const main = rowOf(container, 'Main folder session');
    expect(main.querySelector('.ura-thread-row-meta')?.textContent).toContain('dev');
    expect(main.querySelector('[aria-label="Worktree"]')).toBeNull();

    // A session with no branch shows the start of its last reply on its second line instead.
    const loose = rowOf(container, 'Loose session');
    expect(loose.getAttribute('data-two-line')).toBe('true');
    expect(loose.querySelector('.ura-thread-row-preview')?.textContent).toBe(
      'The fix is in parser.ts now.',
    );
  });

  test('a full-width New session button, then a tool row with Active / Done and New project / New group', () => {
    const { container, getByRole } = renderSidebar();
    const actions = container.querySelector('.ura-sidebar-actions');
    expect(actions).not.toBeNull();
    const newSession = getByRole('button', { name: 'New session' });
    expect(actions?.firstElementChild?.firstElementChild).toBe(newSession);
    const toolRow = actions?.querySelector('.ura-sidebar-toolrow');
    expect(toolRow).not.toBeNull();
    expect(toolRow?.contains(newSession)).toBe(false);
    // The switch leads the row; the two create buttons sit at its right.
    expect(toolRow?.firstElementChild?.classList.contains('ura-sidebar-view')).toBe(true);
    const labels = [
      ...(toolRow?.querySelectorAll('.ura-sidebar-toolrow-actions button') ?? []),
    ].map((el) => el.getAttribute('aria-label'));
    expect(labels).toEqual(['New project', 'New group']);
    // Each segment carries a decorative icon; its label stays the accessible name.
    const active = getByRole('button', { name: 'Active' });
    expect(active.querySelector('.ura-segmented-icon')?.getAttribute('aria-hidden')).toBe('true');
    // The search sits in the header, before the buttons.
    const search = getByRole('button', { name: 'Search sessions' });
    expect(
      search && actions
        ? search.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0,
    ).toBeTruthy();
  });

  test('the New session key hint shows the effective binding, and hides when unbound', () => {
    const bound = renderSidebar(undefined, { newSessionShortcut: 'Ctrl+Shift+N' });
    expect(
      bound.container.querySelector('.ura-sidebar-new-btn .ura-sidebar-kbd')?.textContent,
    ).toBe('Ctrl+Shift+N');
    bound.unmount();
    const unbound = renderSidebar();
    expect(unbound.container.querySelector('.ura-sidebar-new-btn')).not.toBeNull();
    expect(unbound.container.querySelector('.ura-sidebar-kbd')).toBeNull();
  });

  test('the header names the pane, and an empty project offers its first session', () => {
    const { container } = renderSidebar();
    expect(container.querySelector('.ura-sidebar-header .ura-sidebar-title')?.textContent).toBe(
      'Sessions',
    );
    const site = container.querySelector('[data-sb-project="p-site"]');
    const newRow = site?.querySelector('[data-sidebar-new-row="true"]');
    expect(newRow?.textContent).toBe('No sessions yet');
    expect(newRow?.getAttribute('title')).toBe('New session in site');
    expect(newRow?.tagName).toBe('BUTTON');
  });

  test('unsent new sessions are rows at the top of their project, marked with a pencil', () => {
    const { session, workspace } = makeSessions();
    const [drafts, setDrafts] = createSyncedSignal<readonly NewSessionDraft[]>([]);
    const [open, setOpen] = createSyncedSignal<string | null>(null);
    Object.assign(session, {
      newSessionDrafts: drafts,
      openDraftId: open,
      openNewSessionDraft: setOpen,
    });
    const { container, getByRole } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar
          session={session}
          workspaceSession={workspace}
          onCreateProjectThread={async () => null}
          envKind="local"
          onToggleEnv={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    const site = () => container.querySelector('[data-sb-project="p-site"]');
    expect(container.querySelector('[data-draft]')).toBeNull();
    setDrafts([
      { id: 'd-1', projectId: 'p-site', title: 'Fix the' },
      { id: 'd-2', projectId: null, title: 'Loose idea' },
      { id: 'd-3', projectId: 'p-gone', title: 'Removed project' },
    ]);
    flush();
    // The empty project's "No sessions yet" line gives way to the draft.
    expect(site()?.querySelector('[data-sidebar-new-row]')).toBeNull();
    const row = getByRole('button', { name: 'Draft Session Fix the' });
    expect(site()?.contains(row)).toBe(true);
    // The title is italic, and a pencil with a "Draft Session" hover label takes the old word's place.
    expect(row.querySelector('.ura-thread-row-title')?.classList.contains('italic')).toBe(true);
    const mark = row.querySelector('.ura-thread-draft-mark');
    expect(mark?.getAttribute('title')).toBe('Draft Session');
    expect(mark?.querySelector('svg')).toBeTruthy();
    expect(row.textContent).not.toContain('Draft');
    const loose = container.querySelector('[data-sb-loose] .ura-thread-list');
    expect(loose?.firstElementChild?.textContent).toContain('Loose idea');
    expect(container.textContent).not.toContain('Removed project');

    fireEvent.click(row);
    expect(open()).toBe('d-1');
    expect(row.getAttribute('aria-current')).toBe('true');
    // Typing on changes the title in place; erasing removes the row.
    setDrafts([{ id: 'd-1', projectId: 'p-site', title: 'Fix the footer' }]);
    flush();
    expect(row.isConnected).toBe(true);
    expect(row.textContent).toContain('Fix the footer');
    setDrafts([]);
    flush();
    expect(container.querySelector('[data-draft]')).toBeNull();
    expect(site()?.querySelector('[data-sidebar-new-row]')).not.toBeNull();
  });

  test('the collapse button sits at the top right and hides the pane', () => {
    let collapsed = 0;
    const { container, getByRole } = renderSidebar(() => {
      collapsed += 1;
    });
    const button = getByRole('button', { name: 'Collapse sidebar' });
    expect(container.querySelector('.ura-sidebar-header')?.contains(button)).toBe(true);
    fireEvent.click(button);
    expect(collapsed).toBe(1);
  });

  test('without onCollapse the header stays empty', () => {
    const { queryByRole } = renderSidebar();
    expect(queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
  });

  test('headers show no counts, and the folder icon and arrow share one spot', () => {
    const { container } = renderSidebar();
    expect(container.querySelector('.ura-sidebar-group-count')).toBeNull();
    const header = container.querySelector('[data-sb-project] .ura-sidebar-group-header');
    const toggle = header?.querySelector('.ura-sidebar-group-toggle');
    const swap = toggle?.querySelector('.ura-sidebar-swap');
    expect(swap?.querySelector('.ura-sidebar-swap-rest')).not.toBeNull();
    expect(swap?.querySelector('.ura-sidebar-swap-hover')).not.toBeNull();
    // No second folder icon beside the name.
    expect(header?.querySelectorAll('svg').length).toBe(
      (header?.querySelectorAll('.ura-sidebar-project-actions svg').length ?? 0) + 2,
    );
  });

  test("the list scrolls under a floating scrollbar in the pane's edge", () => {
    const { container } = renderSidebar();
    const frame = container.querySelector('.ura-sidebar-scroll');
    expect(frame?.classList.contains('ura-scrollbar-frame')).toBe(true);
    expect(frame?.querySelector(':scope > .ura-scrollbar-viewport')).not.toBeNull();
    expect(frame?.querySelector(':scope > .ura-scrollbar-track')).not.toBeNull();
  });

  test('New group adds a group, asks for its name, and keeps it between visits', async () => {
    const { container, getByRole } = renderSidebar();
    fireEvent.click(getByRole('button', { name: 'New group' }));
    const input = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>('input[aria-label="Group name"]');
      if (!el) throw new Error('no name box');
      return el;
    });
    fireEvent.input(input, { target: { value: 'Clients' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(container.querySelector('[data-sb-group]')?.textContent).toContain('Clients');
    });
    const stored = readSidebarLayout(window.localStorage);
    expect(stored.groups.map((group) => group.name)).toEqual(['Clients']);
    expect(stored.order[0]).toEqual({ kind: 'group', id: stored.groups[0]?.id ?? '' });
  });

  test('a project moves into a group and back out from its menu', async () => {
    const { container, getByRole } = renderSidebar();
    fireEvent.click(getByRole('button', { name: 'New group' }));
    const input = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>('input[aria-label="Group name"]');
      if (!el) throw new Error('no name box');
      return el;
    });
    fireEvent.input(input, { target: { value: 'Work' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move to' })));
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Work' })));
    await waitFor(() => {
      const group = container.querySelector('[data-sb-group]');
      expect(group?.querySelector('[data-sb-project="p-site"]')).not.toBeNull();
      expect(group?.getAttribute('data-sb-count')).toBe('1');
    });

    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move to' })));
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move out of group' })));
    await waitFor(() => {
      const site = container.querySelector('[data-sb-project="p-site"]');
      expect(site?.getAttribute('data-sb-container')).toBe('');
      expect(site?.hasAttribute('data-sb-entry')).toBe(true);
    });
  });

  test('a session moves between folders of its own project and never to another project', async () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: {},
    });
    const { container, getByRole, queryByRole } = renderSidebar();
    const openMenu = () => {
      const more = rowOf(container, 'Main folder session').querySelector<HTMLButtonElement>(
        '.ura-thread-more-btn',
      );
      if (!more) throw new Error('no menu button');
      fireEvent.click(more);
    };
    openMenu();
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move to' })));
    await waitFor(() => getByRole('menuitem', { name: 'Docs' }));
    // Other projects and "out of the project" are not offered.
    expect(queryByRole('menuitem', { name: 'site' })).toBeNull();
    expect(queryByRole('menuitem', { name: 'Move out of project' })).toBeNull();
    fireEvent.click(getByRole('menuitem', { name: 'Docs' }));
    await waitFor(() => {
      const folder = container.querySelector('[data-sb-project="p-app"] [data-sb-folder="f1"]');
      expect(folder?.textContent).toContain('Main folder session');
    });
    openMenu();
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move to' })));
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Move out of folder' })));
    await waitFor(() => {
      const folder = container.querySelector('[data-sb-project="p-app"] [data-sb-folder="f1"]');
      expect(folder?.textContent ?? '').not.toContain('Main folder session');
    });
    expect(JSON.parse(window.localStorage.getItem('usagii.threadProjects') ?? '{}')).toEqual({
      't-wt': 'p-app',
      't-main': 'p-app',
    });
  });

  test('a session in no project offers no Move to', async () => {
    const { container, getByRole, queryByRole } = renderSidebar();
    const more = rowOf(container, 'Loose session').querySelector<HTMLButtonElement>(
      '.ura-thread-more-btn',
    );
    if (!more) throw new Error('no menu button');
    fireEvent.click(more);
    await waitFor(() => getByRole('menuitem', { name: 'Archive session' }));
    expect(queryByRole('menuitem', { name: 'Move to' })).toBeNull();
  });

  test('the session menu: Move to opens a nested menu, Archive and Delete come last', async () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: {},
    });
    const deleted: string[] = [];
    const { container, getByRole, getAllByRole } = renderSidebar(undefined, {
      onDeleteThread: (id) => deleted.push(id),
    });
    const more = rowOf(container, 'Main folder session').querySelector<HTMLButtonElement>(
      '.ura-thread-more-btn',
    );
    if (!more) throw new Error('no menu button');
    fireEvent.click(more);
    const menu = await waitFor(() => getByRole('menu', { name: 'More session actions' }));
    // A context menu, not a plain popover: its own tighter surface.
    expect(menu.classList.contains('ura-context-menu')).toBe(true);
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(items).toEqual([
      'Attach session as context',
      'Pin session',
      'Rename session',
      'Mark as done',
      'Move to',
      'Copy session ID',
      'Archive session',
      'Delete session',
    ]);
    // The projects are not in the menu itself, only in the nested one.
    expect(getAllByRole('menuitem').some((el) => el.textContent === 'Docs')).toBe(false);
    const moveTo = getByRole('menuitem', { name: 'Move to' });
    expect(moveTo.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(moveTo);
    await waitFor(() => getByRole('menu', { name: 'Move to' }));
    expect(moveTo.getAttribute('aria-expanded')).toBe('true');

    const del = getByRole('menuitem', { name: 'Delete session' });
    expect(del.classList.contains('is-danger')).toBe(true);
    fireEvent.click(del);
    // One click deletes, with no confirm dialog: the host offers Undo in a toast instead.
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(deleted).toEqual(['t-main']));
  });

  test('a session deleted a moment ago (still undoable) leaves the list', () => {
    const shown = renderSidebar(undefined, { onDeleteThread: () => {} });
    expect(shown.queryByText('Main folder session')).not.toBeNull();
    cleanup();
    const hidden = renderSidebar(undefined, {
      onDeleteThread: () => {},
      hiddenThreadIds: new Set(['t-main']),
    });
    expect(hidden.queryByText('Main folder session')).toBeNull();
  });

  test('search hits leave out a session deleted a moment ago too', () => {
    const view = renderSidebar(undefined, {
      hiddenThreadIds: new Set(['t-main']),
      searchHits: [
        { threadId: 't-main', title: 'Main folder session', excerpt: 'gone hit' },
        { threadId: 't-docs', title: 'Docs hit', excerpt: 'kept hit' },
      ],
    });
    expect(view.queryByText('gone hit')).toBeNull();
    expect(view.queryByText('kept hit')).not.toBeNull();
  });

  test('without onDeleteThread the menu has no Delete', async () => {
    const { container, getByRole, queryByRole } = renderSidebar();
    const more = rowOf(container, 'Loose session').querySelector<HTMLButtonElement>(
      '.ura-thread-more-btn',
    );
    if (!more) throw new Error('no menu button');
    fireEvent.click(more);
    await waitFor(() => getByRole('menuitem', { name: 'Archive session' }));
    expect(queryByRole('menuitem', { name: 'Delete session' })).toBeNull();
  });

  test('Mark as done moves a session under Done, with no tick, and keeps it between visits', async () => {
    const { container, getByRole } = renderSidebar();
    const more = rowOf(container, 'Loose session').querySelector<HTMLButtonElement>(
      '.ura-thread-more-btn',
    );
    if (!more) throw new Error('no menu button');
    fireEvent.click(more);
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Mark as done' })));
    // It leaves the active list.
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.ura-thread-row')].some((el) =>
          el.textContent?.includes('Loose session'),
        ),
      ).toBe(false),
    );
    expect(JSON.parse(window.localStorage.getItem('usagii.threadDone') ?? '{}')).toEqual({
      't-loose': '1',
    });
    // Done lists it, filed under Workspace, with no tick before its name.
    fireEvent.click(getByRole('button', { name: 'Done' }));
    const row = await waitFor(() => rowOf(container, 'Loose session'));
    expect(row.querySelector('.ura-thread-row-title svg')).toBeNull();
    expect(container.querySelector('[data-sb-loose]')?.contains(row)).toBe(true);
    const doneMore = row.querySelector<HTMLButtonElement>('.ura-thread-more-btn');
    if (!doneMore) throw new Error('no menu button');
    fireEvent.click(doneMore);
    fireEvent.click(await waitFor(() => getByRole('menuitem', { name: 'Mark as not done' })));
    await waitFor(() => expect(container.textContent).toContain('No done sessions'));
  });

  test('Attach session as context shows for a session other than the open one', async () => {
    const drafts: unknown[] = [];
    const { container, getByRole, queryByRole } = renderSidebar(undefined, {
      active: 't-main',
      drafts,
    });
    const openMenu = async (title: string) => {
      const more = rowOf(container, title).querySelector<HTMLButtonElement>('.ura-thread-more-btn');
      if (!more) throw new Error('no menu button');
      fireEvent.click(more);
      return waitFor(() => getByRole('menu', { name: 'More session actions' }));
    };
    // The open session's own menu has no attach item.
    await openMenu('Main folder session');
    expect(queryByRole('menuitem', { name: 'Attach session as context' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(queryByRole('menu', { name: 'More session actions' })).toBeNull());

    const menu = await openMenu('Loose session');
    const first = menu.querySelector('[role="menuitem"]');
    expect(first?.textContent).toBe('Attach session as context');
    if (first) fireEvent.click(first);
    expect(drafts).toHaveLength(1);
    const parts = (drafts[0] as OrderedDraftState).parts;
    expect(parts).toContainEqual(
      expect.objectContaining({ kind: 'forge_ref', refId: 'session:t-loose', kindTag: 'session' }),
    );
  });

  test('right-clicking a session, a project or a group opens its menu', async () => {
    const { container, getByRole } = renderSidebar(undefined, { onRemoveProject: () => {} });
    const row = rowOf(container, 'Loose session');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    row.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => getByRole('menu', { name: 'More session actions' }));
    expect(row.dataset.menuOpen).toBe('true');

    const head = container.querySelector<HTMLElement>('[data-sb-project="p-site"] [data-sb-head]');
    if (!head) throw new Error('no site header');
    fireEvent.contextMenu(head);
    await waitFor(() => getByRole('menu', { name: 'Options for site' }));

    fireEvent.click(getByRole('button', { name: 'New group' }));
    const input = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>('input[aria-label="Group name"]');
      if (!el) throw new Error('no name box');
      return el;
    });
    fireEvent.keyDown(input, { key: 'Enter' });
    const groupHead = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-sb-group] [data-sb-head]');
      if (!el) throw new Error('no group header');
      return el;
    });
    fireEvent.contextMenu(groupHead);
    await waitFor(() => getByRole('menuitem', { name: 'Delete group' }));
  });

  test('clicking the project line opens and closes the project', async () => {
    const { container } = renderSidebar();
    const head = container.querySelector<HTMLElement>('[data-sb-project="p-app"] [data-sb-head]');
    const line = [...(head?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (el) => el.textContent === 'app',
    );
    if (!line) throw new Error('no project line');
    expect(line.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(line);
    await waitFor(() => expect(line.getAttribute('aria-expanded')).toBe('false'));
    fireEvent.click(line);
    await waitFor(() => expect(line.getAttribute('aria-expanded')).toBe('true'));
  });

  test('a project can be shared with all profiles, or kept to this one', async () => {
    const asked: unknown[] = [];
    const { container, getByRole } = renderSidebar(undefined, {
      projectSharing: (id) => (id === 'p-site' ? 'project' : 'nothing'),
      onShareProject: (id, share) => asked.push([id, share]),
    });
    const globes = [...container.querySelectorAll('[aria-label="Shared with all profiles"]')];
    expect(
      globes.map((el) => el.closest('[data-sb-project]')?.getAttribute('data-sb-project')),
    ).toEqual(['p-site']);
    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    const group = await waitFor(() => getByRole('group', { name: 'Share with all profiles' }));
    const choices = [...group.querySelectorAll('[role="menuitemradio"]')];
    expect(choices.map((el) => [el.textContent, el.getAttribute('aria-checked')])).toEqual([
      ['Nothing', 'false'],
      ['Project', 'true'],
      ['Project and its sessions', 'false'],
    ]);
    fireEvent.click(getByRole('menuitemradio', { name: 'Nothing' }));
    fireEvent.click(getByRole('button', { name: 'Options for app' }));
    fireEvent.click(await waitFor(() => getByRole('menuitemradio', { name: 'Project' })));
    expect(asked).toEqual([
      ['p-site', 'nothing'],
      ['p-app', 'project'],
    ]);
  });

  test('sharing the sessions of a project is confirmed first', async () => {
    const asked: unknown[] = [];
    const { getByRole } = renderSidebar(undefined, {
      projectSharing: () => 'nothing',
      onShareProject: (id, share) => asked.push([id, share]),
    });
    const ask = async (button: string) => {
      fireEvent.click(getByRole('button', { name: 'Options for site' }));
      fireEvent.click(
        await waitFor(() => getByRole('menuitemradio', { name: 'Project and its sessions' })),
      );
      const dialog = await waitFor(() => screen.getByRole('dialog'));
      expect(dialog.textContent).toMatch(/Share .site. and its/);
      expect(dialog.textContent).toContain('Sign-ins are never shared.');
      const target = [...dialog.querySelectorAll('button')].find((el) => el.textContent === button);
      if (target) fireEvent.click(target);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    await ask('Cancel');
    expect(asked).toEqual([]);
    await ask('Share');
    expect(asked).toEqual([['p-site', 'sessions']]);
  });

  test('with one profile there is nothing about sharing', async () => {
    const { getByRole, queryByRole } = renderSidebar(undefined, {
      projectSharing: () => undefined,
      onShareProject: () => {},
      onRemoveProject: () => {},
    });
    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    await waitFor(() => getByRole('menuitem', { name: 'Remove project' }));
    expect(queryByRole('group', { name: 'Share with all profiles' })).toBeNull();
  });

  test('Remove project is last in the project menu, in red', async () => {
    const removed: string[] = [];
    const { getByRole } = renderSidebar(undefined, { onRemoveProject: (id) => removed.push(id) });
    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    const menu = await waitFor(() => getByRole('menu', { name: 'Options for site' }));
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    const last = items[items.length - 1];
    expect(last?.textContent).toBe('Remove project');
    expect(last?.classList.contains('is-danger')).toBe(true);
    if (last) fireEvent.click(last);
    const confirm = await waitFor(() => screen.getByRole('dialog'));
    expect(removed).toEqual([]);
    const cancel = [...confirm.querySelectorAll('button')].find(
      (el) => el.textContent === 'Cancel',
    );
    if (cancel) fireEvent.click(cancel);
    expect(removed).toEqual([]);
    fireEvent.click(getByRole('button', { name: 'Options for site' }));
    const again = await waitFor(() => getByRole('menu', { name: 'Options for site' }));
    const items2 = [...again.querySelectorAll('[role="menuitem"]')];
    fireEvent.click(items2[items2.length - 1] as HTMLElement);
    const confirm2 = await waitFor(() => screen.getByRole('dialog'));
    const removeButton = [...confirm2.querySelectorAll('button')].find(
      (el) => el.textContent === 'Remove project',
    );
    if (!removeButton) throw new Error('no confirm button');
    fireEvent.click(removeButton);
    await waitFor(() => expect(removed).toEqual(['p-site']));
  });

  test('the Active and Done switch sits in the tool row above the list and swaps it', async () => {
    const filters: string[] = [];
    const { container, getByRole } = renderSidebar(undefined, { filters });
    const view = container.querySelector('.ura-sidebar-view');
    expect(container.querySelector('.ura-sidebar-toolrow')?.contains(view)).toBe(true);
    expect(container.querySelector('.ura-scrollbar-viewport')?.contains(view)).toBe(false);
    expect(container.querySelector('[data-sb-project="p-app"]')).not.toBeNull();
    fireEvent.click(getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(container.querySelector('[data-sb-project="p-app"]')).toBeNull());
    expect(container.textContent).toContain('No done sessions');
    expect((getByRole('button', { name: 'New group' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(getByRole('button', { name: 'Active' }));
    await waitFor(() =>
      expect(container.querySelector('[data-sb-project="p-app"]')).not.toBeNull(),
    );
    // Done is kept in this sidebar, so switching asks the session for nothing.
    expect(filters).toEqual([]);
  });

  test('a filter saved as archived goes back to active when the sessions pane opens', () => {
    const filters: string[] = [];
    renderSidebar(undefined, { filters, savedFilter: 'archived' });
    expect(filters).toEqual(['active']);
  });

  test('Workspace sits right under Pinned, above the projects', () => {
    const { container } = renderSidebar();
    const loose = container.querySelector('[data-sb-loose]');
    const tree = container.querySelector('[data-sb-root]');
    expect(
      loose && tree ? loose.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
    ).toBeTruthy();
  });

  test('the archived pane files archived sessions by project, under a back button', async () => {
    const filters: string[] = [];
    let toggles = 0;
    const { container, getByRole, queryByRole, unmount } = renderSidebar(undefined, {
      archived: ['t-main'],
      mode: 'archive',
      filters,
      onToggleArchive: () => {
        toggles += 1;
      },
    });
    expect(filters).toEqual(['archived']);
    await waitFor(() => {
      const app = container.querySelector('[data-sb-project="p-app"]');
      expect(app?.textContent).toContain('Main folder session');
    });
    expect(getByRole('heading', { name: 'Archived sessions' })).toBeTruthy();
    // Projects and Workspace with nothing archived stay out of the way, and so do the
    // new-session buttons and the Active and Done switch.
    expect(container.querySelector('[data-sb-project="p-site"]')).toBeNull();
    expect(container.querySelector('[data-sb-loose]')).toBeNull();
    expect(container.querySelector('.ura-sidebar-actions')).toBeNull();
    expect(container.querySelector('.ura-sidebar-view')).toBeNull();
    expect(queryByRole('button', { name: 'New session' })).toBeNull();
    const row = rowOf(container, 'Main folder session');
    expect(row.querySelector('button[aria-label="Restore session"]')).not.toBeNull();
    fireEvent.click(getByRole('button', { name: 'Back to sessions' }));
    expect(toggles).toBe(1);
    // The archive button in the bottom row is lit here, and goes back too.
    const archiveBtn = getByRole('button', { name: 'Archived sessions' });
    expect(archiveBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(archiveBtn);
    expect(toggles).toBe(2);
    unmount();
    expect(filters).toEqual(['archived', 'active']);
  });

  test('the bottom row: the archive button, then an environment button with a menu', async () => {
    let toggles = 0;
    const { container, getByRole } = renderSidebar(undefined, {
      onToggleArchive: () => {
        toggles += 1;
      },
    });
    const footer = container.querySelector<HTMLElement>('.ura-sidebar-footer');
    const buttons = [...(footer?.querySelectorAll('button') ?? [])].map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(buttons).toEqual(['Archived sessions', 'Environment: Local']);
    fireEvent.click(getByRole('button', { name: 'Archived sessions' }));
    expect(toggles).toBe(1);
    fireEvent.click(getByRole('button', { name: 'Environment: Local' }));
    const menu = await waitFor(() => getByRole('menu', { name: 'Switch execution environment' }));
    expect(menu.classList.contains('ura-context-menu')).toBe(true);
    const local = getByRole('menuitemradio', { name: 'Local' });
    const wsl = getByRole('menuitemradio', { name: 'WSL' });
    expect(local.getAttribute('aria-checked')).toBe('true');
    // Local and WSL have different icons.
    expect(local.querySelector('svg')?.innerHTML).not.toBe(wsl.querySelector('svg')?.innerHTML);
  });

  test('a selected session name is not bold', () => {
    const { container } = renderSidebar();
    const main = rowOf(container, 'Loose session').querySelector<HTMLButtonElement>(
      '.ura-thread-row-main',
    );
    if (!main) throw new Error('no row button');
    fireEvent.click(main);
    const title = rowOf(container, 'Loose session').querySelector('.ura-thread-row-title');
    expect(title?.classList.contains('font-heading')).toBe(false);
    expect(title?.classList.contains('text-fg-primary')).toBe(true);
  });

  test('New project and New group show even when no project can be added', () => {
    const { getByRole } = renderSidebar(undefined, { noWorkspace: true });
    expect((getByRole('button', { name: 'New project' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole('button', { name: 'New group' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('dragging in the sessions pane', () => {
  test('dragging a session onto a folder of its project moves it there, and the click after is swallowed', async () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: {},
    });
    const { container } = renderSidebar();
    const row = rowOf(container, 'Main folder session');
    const target = container.querySelector('[data-sb-project="p-app"] [data-sb-folder="f1"]');
    if (!target) throw new Error('no folder');
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      const main = row.querySelector('.ura-thread-row-main') as HTMLElement;
      fireEvent.pointerDown(main, { button: 0, clientX: 10, clientY: 10, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 12, clientY: 11, pointerType: 'mouse' });
      // Under the slop distance nothing starts.
      expect(document.querySelector('.ura-sb-drag-ghost')).toBeNull();
      fireEvent.pointerMove(window, { clientX: 30, clientY: 40, pointerType: 'mouse' });
      expect(document.querySelector('.ura-sb-drag-ghost')?.textContent).toBe('Main folder session');
      expect(row.getAttribute('data-drag-source')).toBe('true');
      fireEvent.pointerUp(window, { clientX: 30, clientY: 40, pointerType: 'mouse' });
      expect(document.querySelector('.ura-sb-drag-ghost')).toBeNull();
      const moved = await waitFor(() => {
        const el = rowOf(container, 'Main folder session');
        expect(el.closest('[data-sb-folder="f1"]')).not.toBeNull();
        return el;
      });
      expect(moved.hasAttribute('data-drag-source')).toBe(false);
      expect(container.querySelector('[data-drop]')).toBeNull();
      // The click that ends the drag does not open the session.
      fireEvent.click(moved.querySelector('.ura-thread-row-main') as HTMLElement);
      expect(moved.classList.contains('is-selected')).toBe(false);
      expect(readFolderState(window.localStorage).threadFolders).toMatchObject({ 't-main': 'f1' });
    } finally {
      document.elementFromPoint = original;
    }
  });

  test('dragging a session onto another project leaves it where it was', async () => {
    const { container } = renderSidebar();
    const row = rowOf(container, 'Main folder session');
    const target = container.querySelector('[data-sb-project="p-site"] [data-sb-head]');
    if (!target) throw new Error('no site header');
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      const main = row.querySelector('.ura-thread-row-main') as HTMLElement;
      fireEvent.pointerDown(main, { button: 0, clientX: 10, clientY: 10, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 30, clientY: 40, pointerType: 'mouse' });
      expect(
        container.querySelector('[data-sb-project="p-site"]')?.getAttribute('data-drop'),
      ).toBeNull();
      fireEvent.pointerUp(window, { clientX: 30, clientY: 40, pointerType: 'mouse' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(
        rowOf(container, 'Main folder session').closest('[data-sb-project="p-app"]'),
      ).not.toBeNull();
      expect(
        JSON.parse(window.localStorage.getItem('usagii.threadProjects') ?? '{}'),
      ).toMatchObject({ 't-main': 'p-app' });
    } finally {
      document.elementFromPoint = original;
    }
  });

  test('Escape cancels a drag without moving anything', () => {
    const { container } = renderSidebar();
    const head = container.querySelector('[data-sb-project="p-app"] [data-sb-head]') as HTMLElement;
    const target = container.querySelector('[data-sb-project="p-site"] [data-sb-head]');
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      fireEvent.pointerDown(head, { button: 0, clientX: 0, clientY: 0, pointerType: 'mouse' });
      fireEvent.pointerMove(window, { clientX: 0, clientY: 30, pointerType: 'mouse' });
      expect(document.querySelector('.ura-sb-drag-ghost')).not.toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(document.querySelector('.ura-sb-drag-ghost')).toBeNull();
      fireEvent.pointerUp(window, { clientX: 0, clientY: 30, pointerType: 'mouse' });
      expect(readSidebarLayout(window.localStorage).order).toEqual([]);
    } finally {
      document.elementFromPoint = original;
    }
  });
});

describe('ThreadSidebar sort menu and new session', () => {
  // A drag test before this one leaves its one-shot click swallower until the next tick.
  beforeEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  afterEach(() => cleanup());

  test('Session settings holds the sort under a Sort by heading, kept between visits', async () => {
    const view = renderSidebar();
    expect(view.queryByRole('button', { name: 'Session sort' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
    const menu = await waitFor(() => view.getByRole('menu', { name: 'Session settings' }));
    expect(menu.classList.contains('ura-context-menu')).toBe(true);
    const group = view.getByRole('group', { name: 'Sort by' });
    const radios = [...group.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios.map((el) => el.querySelector('.ura-context-menu-label')?.textContent)).toEqual([
      'Newest',
      'Oldest',
      'Time created',
      'Ascending',
      'Descending',
    ]);
    expect(
      radios.map((el) => el.querySelector('.ura-context-menu-hint')?.textContent ?? ''),
    ).toEqual(['', '', '', 'A-Z', 'Z-A']);
    expect(radios[0]?.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(view.getByRole('menuitemradio', { name: 'Descending' }));
    expect(
      view.getByRole('menuitemradio', { name: 'Descending' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(window.localStorage.getItem('usagii.threadSort')).toBe('za');
    // The display mode and the Pinned toggle share the same menu.
    expect(view.getByRole('group', { name: 'Display mode' })).toBeTruthy();
    expect(
      view.getByRole('menuitemcheckbox', { name: 'Pinned' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  test('the chosen sort is read back on the next visit', async () => {
    window.localStorage.setItem('usagii.threadSort', 'oldest');
    const view = renderSidebar();
    fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
    await waitFor(() => view.getByRole('menu', { name: 'Session settings' }));
    expect(view.getByRole('menuitemradio', { name: 'Oldest' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  test('Descending lists sessions Z to A', async () => {
    window.localStorage.removeItem('usagii.threadProjects');
    window.localStorage.setItem('usagii.threadSort', 'za');
    const { container } = renderSidebar();
    const titles = [...container.querySelectorAll<HTMLElement>('.ura-thread-row')].map(
      (row) => row.textContent ?? '',
    );
    const order = ['Worktree session', 'Main folder session', 'Loose session'].map((title) =>
      titles.findIndex((text) => text.includes(title)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('New session leaves the open session for a blank chat instead of creating one', () => {
    const view = renderSidebar(undefined, { active: 't-main' });
    const current = () => view.container.querySelector('[aria-current="true"]');
    expect(current()?.textContent).toContain('Main folder session');
    fireEvent.click(view.getByRole('button', { name: 'New session' }));
    expect(current()).toBeNull();
  });

  test('the new project menu is a context menu with a second line per row', async () => {
    const view = renderSidebar();
    fireEvent.click(view.getByRole('button', { name: 'New project' }));
    const menu = await waitFor(() => view.getByRole('menu', { name: 'Add project' }));
    expect(menu.classList.contains('ura-context-menu')).toBe(true);
    const local = view.getByRole('menuitem', { name: /Import from local folder/ });
    expect(local.querySelector('.ura-context-menu-description')?.textContent).toBe(
      'Pick an existing folder on disk',
    );
  });
});

describe('resolveSidebarDrop', () => {
  // Header rows 20px tall, stacked from y = 0, so a header's midline sits at top + 10.
  const pane = document.createElement('aside');
  pane.innerHTML = `
    <div data-sb-root data-sb-count="2">
      <div data-sb-group="g" data-sb-count="1" data-sb-index="0" data-sb-entry>
        <div data-sb-head data-top="0"></div>
        <div data-sb-project="p1" data-sb-container="g" data-sb-index="0">
          <div data-sb-head data-top="20"></div>
          <ul><li data-sb-drag="thread" data-sb-id="t1"></li></ul>
        </div>
      </div>
      <div data-sb-project="p2" data-sb-container="" data-sb-index="1" data-sb-entry>
        <div data-sb-head data-top="40"></div>
      </div>
    </div>
    <div data-sb-loose><p>Chats</p></div>`;
  for (const head of pane.querySelectorAll<HTMLElement>('[data-sb-head]')) {
    const top = Number(head.getAttribute('data-top'));
    head.getBoundingClientRect = () => ({ top, height: 20, bottom: top + 20 }) as DOMRect;
  }
  const q = (selector: string) => pane.querySelector(selector);

  test('a session lands in the project under the pointer, or out of any project', () => {
    const into = resolveSidebarDrop(
      { kind: 'thread', id: 't9' },
      q('[data-sb-project="p2"] [data-sb-head]'),
      45,
      pane,
    );
    expect(into?.target).toEqual({ kind: 'project', projectId: 'p2' });
    expect(into?.position).toBe('into');
    const out = resolveSidebarDrop({ kind: 'thread', id: 't1' }, q('[data-sb-loose] p'), 100, pane);
    expect(out?.target).toEqual({ kind: 'loose' });
  });

  test('a project lands before or after another by the header midline, or into a group', () => {
    const p2Head = q('[data-sb-project="p2"] [data-sb-head]');
    const before = resolveSidebarDrop({ kind: 'project', id: 'p1' }, p2Head, 44, pane);
    expect(before?.target).toEqual({ kind: 'slot', groupId: null, index: 1 });
    expect(before?.position).toBe('before');
    const after = resolveSidebarDrop({ kind: 'project', id: 'p1' }, p2Head, 56, pane);
    expect(after?.target).toEqual({ kind: 'slot', groupId: null, index: 2 });

    const inGroup = resolveSidebarDrop(
      { kind: 'project', id: 'p2' },
      q('[data-sb-project="p1"] [data-sb-head]'),
      22,
      pane,
    );
    expect(inGroup?.target).toEqual({ kind: 'slot', groupId: 'g', index: 0 });

    const onGroupHead = resolveSidebarDrop(
      { kind: 'project', id: 'p2' },
      q('[data-sb-group] > [data-sb-head]'),
      5,
      pane,
    );
    expect(onGroupHead?.target).toEqual({ kind: 'slot', groupId: 'g', index: 1 });
    expect(onGroupHead?.position).toBe('into');

    const toEnd = resolveSidebarDrop(
      { kind: 'project', id: 'p1' },
      q('[data-sb-loose] p'),
      100,
      pane,
    );
    expect(toEnd?.target).toEqual({ kind: 'slot', groupId: null, index: 2 });

    // Never onto itself.
    expect(resolveSidebarDrop({ kind: 'project', id: 'p2' }, p2Head, 45, pane)).toBeNull();
  });

  test('a group moves among top-level blocks only, never into a group', () => {
    const p1Head = q('[data-sb-project="p1"] [data-sb-head]');
    // Over a project inside the group, the target is the group block itself, which is the dragged one.
    expect(resolveSidebarDrop({ kind: 'group', id: 'g' }, p1Head, 25, pane)).toBeNull();
    const after = resolveSidebarDrop(
      { kind: 'group', id: 'g' },
      q('[data-sb-project="p2"] [data-sb-head]'),
      56,
      pane,
    );
    expect(after?.target).toEqual({ kind: 'slot', groupId: null, index: 2 });
  });
});

describe('folders inside projects', () => {
  beforeEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  afterEach(() => cleanup());

  test('folder state helpers add, rename, move into and delete a folder', () => {
    let state = addFolder(EMPTY_FOLDERS, 'f1', 'p-app', 'Docs');
    state = renameFolder(state, 'f1', '  Notes  ');
    expect(foldersOfProject(state, 'p-app').map((f) => f.name)).toEqual(['Notes']);
    expect(renameFolder(state, 'f1', '   ')).toBe(state);
    state = setThreadFolder(state, 't-main', 'f1');
    expect(folderOfThread(state, 't-main', 'p-app')).toBe('f1');
    // A folder only holds a session while the session stays in that folder's project.
    expect(folderOfThread(state, 't-main', 'p-site')).toBeNull();
    state = removeFolder(state, 'f1');
    expect(foldersOfProject(state, 'p-app')).toEqual([]);
    expect(folderOfThread(state, 't-main', 'p-app')).toBeNull();
    // A sent draft hands its folder to its session, and a session moved since keeps its own.
    const draft = setThreadFolder(EMPTY_FOLDERS, 'd-1', 'f1');
    expect(fileSentDraft(draft, 't-new', 'd-1').threadFolders).toEqual({
      'd-1': 'f1',
      't-new': 'f1',
    });
    const moved = setThreadFolder(draft, 't-new', 'f2');
    expect(fileSentDraft(moved, 't-new', 'd-1').threadFolders['t-new']).toBe('f2');
    writeFolderState(window.localStorage, setThreadFolder(state, 't-wt', null));
    expect(readFolderState(window.localStorage)).toEqual({ folders: [], threadFolders: {} });
  });

  test('a saved folder shows its sessions under the project and not with the loose ones', () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: { 't-main': 'f1' },
    });
    const { container } = renderSidebar();
    const folder = container.querySelector('[data-sb-project="p-app"] [data-sb-folder="f1"]');
    expect(folder?.textContent).toContain('Docs');
    expect(folder?.textContent).toContain('Main folder session');
    const projectRows = container.querySelectorAll(
      '[data-sb-project="p-app"] [data-sb-folder] .ura-thread-row',
    );
    expect(projectRows.length).toBe(1);
  });

  test("a folder's + starts a draft there, and the sent session stays in the folder", () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: {},
    });
    const { session, workspace } = makeSessions();
    const [drafts, setDrafts] = createSyncedSignal<readonly NewSessionDraft[]>([]);
    const [sent, setSent] = createSyncedSignal<unknown>(null);
    const started: unknown[] = [];
    Object.assign(session, {
      newSessionDrafts: drafts,
      openDraftId: () => 'd-1',
      startNewSession: (projectId: string | null) => started.push(projectId),
      lastNewSessionThread: sent,
    });
    const { container, getByRole } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar
          session={session}
          workspaceSession={workspace}
          onCreateProjectThread={async () => null}
          envKind="local"
          onToggleEnv={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    const folder = () => container.querySelector('[data-sb-folder="f1"]');
    expect(folder()?.textContent).toContain('No sessions yet');
    const add = getByRole('button', { name: 'New session in Docs' });
    // The menu button comes first, then the +.
    expect(add.previousElementSibling?.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(add);
    expect(started).toEqual(['p-app']);
    setDrafts([{ id: 'd-1', projectId: 'p-app', title: 'Write the guide' }]);
    flush();
    expect(folder()?.querySelector('[data-draft]')?.textContent).toContain('Write the guide');
    expect(container.querySelectorAll('[data-draft]')).toHaveLength(1);
    expect(folder()?.textContent).not.toContain('No sessions yet');
    setSent({ threadId: 't-new', projectId: 'p-app', draftKey: '__new__:d-1' });
    flush();
    // Until the message is accepted the draft may still come back, so it keeps its folder.
    expect(readFolderState(window.localStorage).threadFolders).toEqual({
      'd-1': 'f1',
      't-new': 'f1',
    });
    setDrafts([]);
    flush();
    expect(readFolderState(window.localStorage).threadFolders).toEqual({ 't-new': 'f1' });
    // The New session button takes the same blank draft again, outside the folder.
    fireEvent.click(add);
    expect(readFolderState(window.localStorage).threadFolders['d-1']).toBe('f1');
    fireEvent.click(getByRole('button', { name: /^New session$/ }));
    expect(readFolderState(window.localStorage).threadFolders).toEqual({ 't-new': 'f1' });
    // The project's own + starts outside the folder, also when it takes the same blank draft again.
    fireEvent.click(getByRole('button', { name: 'New session in app' }));
    expect(readFolderState(window.localStorage).threadFolders).toEqual({ 't-new': 'f1' });
  });

  test('a renamed folder or session keeps its element, so the list does not animate it in as new', () => {
    writeFolderState(window.localStorage, {
      folders: [{ id: 'f1', projectId: 'p-app', name: 'Docs' }],
      threadFolders: { 't-main': 'f1' },
    });
    const { session, workspace } = makeSessions();
    const [threads, setThreads] = createSyncedSignal(session.threads());
    Object.assign(session, { threads });
    const { container, getByText, getByRole, queryByRole } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar
          session={session}
          workspaceSession={workspace}
          envKind="local"
          onToggleEnv={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    const folder = container.querySelector('[data-sb-folder="f1"]');
    const row = rowOf(container, 'Main folder session');
    fireEvent.dblClick(getByText('Docs'));
    expect(queryByRole('textbox', { name: 'Folder name' })).toBeNull();
    fireEvent.contextMenu(getByText('Docs'));
    fireEvent.click(getByRole('menuitem', { name: EN_CATALOG['chat.threads.folderRename'] }));
    const field = getByRole('textbox', { name: 'Folder name' });
    fireEvent.input(field, { target: { value: 'Specs' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(folder?.isConnected).toBe(true);
    expect(folder?.textContent).toContain('Specs');
    // The engine's answer to a rename is a new item object for the same session.
    setThreads(
      threads().map((item) => (item.threadId === 't-main' ? { ...item, title: 'Renamed' } : item)),
    );
    flush();
    expect(row.isConnected).toBe(true);
    expect(row.textContent).toContain('Renamed');
  });

  test('renaming keeps the row: its second line, age and icon stay, only the name is a field', () => {
    const { container, getByRole } = renderSidebar();
    const row = rowOf(container, 'Worktree session');
    const second = row.querySelector('.ura-thread-row-meta')?.textContent;
    fireEvent.contextMenu(row);
    fireEvent.click(getByRole('menuitem', { name: /Rename/ }));
    flush();
    expect(row.isConnected).toBe(true);
    expect(row.getAttribute('data-renaming')).toBe('true');
    expect(row.querySelector('.ura-thread-row-title input')).toBeTruthy();
    expect(row.querySelector('.ura-thread-row-meta')?.textContent).toBe(second);
    expect(row.querySelector('.ura-thread-age')).toBeTruthy();
  });

  test('New folder in the project menu adds a folder and starts its rename', async () => {
    const view = renderSidebar();
    fireEvent.click(view.getAllByRole('button', { name: 'Options for app' })[0] as HTMLElement);
    fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: 'New folder' })));
    const input = (await waitFor(() =>
      view.getByRole('textbox', { name: 'Folder name' }),
    )) as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'Specs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const saved = readFolderState(window.localStorage);
    expect(saved.folders.map((f) => [f.projectId, f.name])).toEqual([['p-app', 'Specs']]);
  });

  test('a session dropped on a folder lands in that folder', () => {
    const pane = document.createElement('aside');
    pane.innerHTML = `
      <div data-sb-root data-sb-count="1">
        <div data-sb-project="p1" data-sb-container="" data-sb-index="0" data-sb-entry>
          <div data-sb-head></div>
          <div data-sb-folder="f1" data-sb-folder-project="p1"><p>Docs</p></div>
        </div>
      </div>`;
    const drop = resolveSidebarDrop(
      { kind: 'thread', id: 't9' },
      pane.querySelector('[data-sb-folder] p'),
      0,
      pane,
    );
    expect(drop?.target).toEqual({ kind: 'folder', projectId: 'p1', folderId: 'f1' });
  });
});

describe('sidebar display mode', () => {
  beforeEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  afterEach(() => cleanup());

  test('One project shows one project at a time with a picker in the footer', async () => {
    const view = renderSidebar();
    expect(view.queryByRole('button', { name: /Project to show/ })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
    const menu = await waitFor(() => view.getByRole('menu', { name: 'Session settings' }));
    expect(menu.classList.contains('ura-context-menu')).toBe(true);
    expect(
      view.getByRole('menuitemradio', { name: 'All projects' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(view.getByRole('menuitemradio', { name: 'One project' }));
    expect(window.localStorage.getItem('usagii.sidebarDisplayMode')).toBe('segmented');

    const picker = await waitFor(() => view.getByRole('button', { name: 'Project to show: app' }));
    expect(view.container.textContent).toContain('Main folder session');
    expect(view.container.textContent).not.toContain('Loose session');
    expect(view.getByRole('button', { name: 'New group' }).hasAttribute('disabled')).toBe(true);

    fireEvent.click(picker);
    fireEvent.click(await waitFor(() => view.getByRole('menuitemradio', { name: 'General' })));
    await waitFor(() => view.getByRole('button', { name: 'Project to show: General' }));
    expect(view.container.textContent).toContain('Loose session');
    expect(view.container.textContent).not.toContain('Main folder session');
  });
});

describe('ThreadSidebar header search', () => {
  afterEach(() => cleanup());

  test('the Search button opens a field in the title place; Escape clears, then closes it', async () => {
    const view = renderSidebar();
    expect(document.getElementById('chat-thread-search')).toBeNull();
    expect(view.getByRole('heading', { name: 'Sessions' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Search sessions' }));
    flush();
    const field = document.getElementById('chat-thread-search') as HTMLInputElement;
    expect(field).toBeTruthy();
    expect(field.closest('.ura-sidebar-header')).toBeTruthy();
    expect(view.queryByRole('heading', { name: 'Sessions' })).toBeNull();
    // Search sits left of Session settings.
    const settings = view.getByRole('button', { name: 'Session settings' });
    expect(field.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    flush();
    expect(document.getElementById('chat-thread-search')).toBeNull();
    expect(view.getByRole('button', { name: 'Search sessions' })).toBeTruthy();
  });

  test('Escape first clears a query and keeps the field, then closes it and refocuses Search', async () => {
    const view = renderSidebar(undefined, { liveSearch: 'parser' });
    const field = document.getElementById('chat-thread-search') as HTMLInputElement;
    expect(field.value).toBe('parser');
    fireEvent.keyDown(field, { key: 'Escape' });
    flush();
    const still = document.getElementById('chat-thread-search') as HTMLInputElement;
    expect(still).toBeTruthy();
    expect(still.value).toBe('');
    fireEvent.keyDown(still, { key: 'Escape' });
    flush();
    expect(document.getElementById('chat-thread-search')).toBeNull();
    const button = view.getByRole('button', { name: 'Search sessions' });
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test('a running search keeps the field open', () => {
    const view = renderSidebar(undefined, {
      searchHits: [{ threadId: 't-main', title: 'Main folder session', excerpt: 'hit' }],
    });
    const field = document.getElementById('chat-thread-search') as HTMLInputElement;
    expect(field?.value).toBe('hit');
    expect(view.getByRole('button', { name: 'Clear' })).toBeTruthy();
  });
});

describe('ThreadSidebar By date view', () => {
  // The chosen view is saved; leave the next test file on the default one.
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem('usagii.sidebarDisplayMode');
  });

  test('Session settings names the three views; By date lists sessions under day headings', async () => {
    const view = renderSidebar();
    fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
    const group = await waitFor(() => view.getByRole('group', { name: 'Display mode' }));
    const names = [...group.querySelectorAll('[role="menuitemradio"]')].map(
      (el) => el.querySelector('.ura-context-menu-label')?.textContent,
    );
    expect(names).toEqual(['All projects', 'One project', 'By date']);
    fireEvent.click(view.getByRole('menuitemradio', { name: 'By date' }));
    flush();
    await waitFor(() => expect(view.container.querySelector('[data-sb-dates]')).not.toBeNull());
    expect(window.localStorage.getItem('usagii.sidebarDisplayMode')).toBe('date');
    // No project folders here: one Today heading over every project's sessions.
    expect(view.container.querySelector('[data-sb-project]')).toBeNull();
    expect(view.getByRole('heading', { name: 'Today' })).toBeTruthy();
    const row = rowOf(view.container, 'Main folder session');
    expect(row.querySelector('.ura-thread-row-project')?.textContent).toBe('app');
    expect(row.getAttribute('data-three-line')).toBe('true');
    expect(row.hasAttribute('data-sb-drag')).toBe(false);
    // A session in no project shows the Workspace's name, and with no branch its last reply.
    const loose = rowOf(view.container, 'Loose session');
    expect(loose.querySelector('.ura-thread-row-project')?.textContent).toBe('General');
    expect(loose.getAttribute('data-three-line')).toBe('true');
    const preview = loose.querySelector('.ura-thread-row-preview');
    expect(preview?.textContent).toBe('The fix is in parser.ts now.');
    expect(preview?.hasAttribute('data-empty')).toBe(false);
  });

  test('groups keep their All projects block, with their own date headings inside', () => {
    window.localStorage.setItem('usagii.sidebarDisplayMode', 'date');
    window.localStorage.setItem(
      'usagii.sidebarLayout',
      JSON.stringify({
        groups: [{ id: 'g1', name: 'Client work', projectIds: ['p-app'] }],
        order: [
          { kind: 'group', id: 'g1' },
          { kind: 'project', id: 'p-site' },
        ],
      }),
    );
    const view = renderSidebar();
    const group = view.container.querySelector<HTMLElement>('[data-sb-group="g1"]');
    expect(group?.textContent).toContain('Client work');
    // Groups can be dragged here too, by their place in the full saved order (group, then site).
    expect(group?.hasAttribute('data-sb-entry')).toBe(true);
    expect(group?.getAttribute('data-sb-index')).toBe('0');
    expect(group?.querySelector('[data-sb-drag="group"]')).not.toBeNull();
    const root = group?.closest('[data-sb-root]');
    expect(root?.getAttribute('data-sb-count')).toBe('2');
    expect(root?.classList.contains('ura-sidebar-tree')).toBe(true);
    // The group's projects' sessions sit in it under their own Today; the rest are dated above it.
    expect(group?.querySelector('[data-sb-dates] [data-date-group="today"]')).not.toBeNull();
    expect(group?.contains(rowOf(view.container, 'Main folder session'))).toBe(true);
    // Projects can't be dragged in this view, so it offers no new group to drag them into.
    expect(view.getByRole('button', { name: 'New group' }).hasAttribute('disabled')).toBe(true);
    const loose = rowOf(view.container, 'Loose session');
    expect(group?.contains(loose)).toBe(false);
    expect(
      loose.compareDocumentPosition(group as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test('By date shows drafts for Workspace and active projects, but hides removed-project drafts', () => {
    window.localStorage.setItem('usagii.sidebarDisplayMode', 'date');
    const { session, workspace } = makeSessions();
    const [drafts] = createSyncedSignal<readonly NewSessionDraft[]>([
      { id: 'd-ws', projectId: null, title: 'Workspace draft' },
      { id: 'd-app', projectId: 'p-app', title: 'App draft' },
      { id: 'd-gone', projectId: 'p-removed', title: 'Removed project draft' },
    ]);
    Object.assign(session, { newSessionDrafts: drafts });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar
          session={session}
          workspaceSession={workspace}
          onCreateProjectThread={async () => null}
          envKind="local"
          onToggleEnv={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    expect(view.container.textContent).toContain('Workspace draft');
    expect(view.container.textContent).toContain('App draft');
    expect(view.container.textContent).not.toContain('Removed project draft');
  });
});
