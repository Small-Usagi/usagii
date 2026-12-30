import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import type { GithubBranchPr, ProjectRecord, ThreadListItem } from '@usagii/shared';
import { flush } from 'solid-js';
import { LimitedThreadList } from '../src/components/chat/sidebar/LimitedThreadList';
import { archiveAll } from '../src/components/chat/sidebar/project-bulk';
import { ThreadSidebar, type ThreadSidebarProps } from '../src/components/chat/ThreadSidebar';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession } from '../src/lib/chat-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { setThreadsDone, threadDoneMap } from '../src/lib/thread-done';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { GlobalToastStack, PrimitiveI18nProvider } from '../src/primitives/shared';

const item = (index: number, extra: Partial<ThreadListItem> = {}): ThreadListItem => ({
  threadId: `t${index}`,
  title: `Session ${index}`,
  archived: false,
  pinned: false,
  updatedAt: Date.now() - index * 1000,
  activeTurnId: null,
  ...extra,
});

function show(items: readonly ThreadListItem[], extra: Partial<ThreadSidebarProps> = {}) {
  window.localStorage.setItem(
    'usagii.threadProjects',
    JSON.stringify(Object.fromEntries(items.map((entry) => [entry.threadId, 'p']))),
  );
  window.localStorage.setItem(
    'usagii.threadWorktrees',
    JSON.stringify(Object.fromEntries(items.map((entry) => [entry.threadId, 'feat/start']))),
  );
  const [threads, setThreads] = createSyncedSignal(items);
  const [active, setActive] = createSyncedSignal<string | null>(null);
  const session = {
    threads,
    activeThreadId: active,
    activeThread: () => null,
    pendingApprovals: () => [],
    filter: () => 'active',
    searchQuery: () => '',
    searchHits: () => [],
    search: async () => {},
    setFilter: async () => {},
    selectThread: async (id: string) => setActive(id),
    archiveThread: async (id: string, archived: boolean) =>
      setThreads(
        threads().map((entry) => (entry.threadId === id ? { ...entry, archived } : entry)),
      ),
  } as unknown as ChatSession;
  const workspace = {
    projects: () =>
      [
        {
          projectId: 'p',
          name: 'app',
          rootPath: 'C:\\\\repo\\\\app',
          distro: null,
          defaultBranch: 'main',
        },
      ] as unknown as ProjectRecord[],
    activeProjectId: () => 'p',
    activeWorktreePath: () => null,
    gitStatus: () => null,
    errorCode: () => null,
    selectProject: async () => {},
  } as unknown as WorkspaceSession;
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <ThreadSidebar
        session={session}
        workspaceSession={workspace}
        envKind="local"
        onToggleEnv={() => {}}
        {...extra}
      />
    </PrimitiveI18nProvider>
  ));
  flush();
  const names = () =>
    [...view.container.querySelectorAll('li[data-sb-id]')].map((row) =>
      row.getAttribute('data-sb-id'),
    );
  const row = (id: string) =>
    view.container.querySelector(`li[data-sb-id="${id}"]`) as HTMLLIElement;
  return { ...view, names, row, threads, setActive };
}

const many = (count: number) => Array.from({ length: count }, (_, index) => item(index + 1));

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('Sessions per list', () => {
  test('a list shows 6 sessions; Show more shows the rest and Show less folds them', async () => {
    const view = show(many(9));
    expect(view.names()).toHaveLength(6);
    const more = view.getByRole('button', { name: 'Show 3 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(view.names()).toHaveLength(9);
    fireEvent.click(view.getByRole('button', { name: 'Show less' }));
    await waitFor(() => expect(view.row('t9').closest('[hidden]')).toBeTruthy());
  });

  test('the open session and ones that run stay in view past the limit', () => {
    const view = show([...many(7), item(8, { activeTurnId: 'turn' }), item(9)]);
    expect(view.names()).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't8']);
    view.setActive('t9');
    flush();
    expect(view.names()).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't8', 't9']);
    expect(view.getByRole('button', { name: 'Show 1 more' })).toBeTruthy();
  });

  test('Session settings changes the limit and keeps it', async () => {
    const view = show(many(9));
    fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
    const sub = await screen.findByRole('menuitem', { name: /Sessions per list/ });
    expect(sub.textContent).toContain('6');
    fireEvent.click(sub);
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'All' }));
    expect(view.names()).toHaveLength(9);
    expect(view.queryByRole('button', { name: /Show/ })).toBeNull();
    expect(window.localStorage.getItem('usagii.sidebarListLimit')).toBe('0');
  });
});

test('an open list can still be folded after its order changed', () => {
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>(many(9));
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <LimitedThreadList
        threads={threads()}
        limit={6}
        keepShown={() => false}
        renderRow={(entry) => <li>{entry().title}</li>}
      />
    </PrimitiveI18nProvider>
  ));
  fireEvent.click(view.getByRole('button', { name: 'Show 3 more' }));
  setThreads(threads().toReversed());
  flush();
  fireEvent.click(view.getByRole('button', { name: 'Show less' }));
  flush();
  expect(view.getByRole('button', { name: 'Show 3 more' })).toBeTruthy();
});

test('another limit folds an open list and applies at once', async () => {
  const view = show(many(9));
  fireEvent.click(view.getByRole('button', { name: 'Show 3 more' }));
  fireEvent.click(view.getByRole('button', { name: 'Session settings' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Sessions per list/ }));
  const choices = await screen.findAllByRole('menuitemradio', { name: /^\d+$/ });
  const other = choices.find((choice) => Number(choice.textContent) < 6) as HTMLElement;
  fireEvent.click(other);
  flush();
  const more = view.getByRole('button', { name: `Show ${9 - Number(other.textContent)} more` });
  expect(more.getAttribute('aria-expanded')).toBe('false');
});

describe('session and project menus', () => {
  const openProjectMenu = async (view: ReturnType<typeof show>) => {
    const head = view.container.querySelector('[data-sb-project="p"] [data-sb-head]') as Element;
    fireEvent.contextMenu(head);
    return screen.findByRole('menu', { name: /app/ });
  };

  test('Open in split pane is there for every session but the open one', async () => {
    const opened: string[] = [];
    const view = show(many(2), { onOpenBeside: (id) => opened.push(id) });
    fireEvent.contextMenu(view.row('t2'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in split pane' }));
    expect(opened).toEqual(['t2']);
    view.setActive('t1');
    flush();
    fireEvent.contextMenu(view.row('t1'));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Open in split pane' })).toBeNull();
  });

  test('a project can be edited and opened in Explorer', async () => {
    const calls: string[] = [];
    const view = show(many(1), {
      onEditProject: (id) => calls.push(`edit ${id}`),
      onRevealProject: (id) => calls.push(`reveal ${id}`),
    });
    fireEvent.click(
      within(await openProjectMenu(view)).getByRole('menuitem', { name: 'Edit project' }),
    );
    fireEvent.click(
      within(await openProjectMenu(view)).getByRole('menuitem', { name: 'Open in Explorer' }),
    );
    expect(calls).toEqual(['edit p', 'reveal p']);
  });

  test('marks or archives all sessions of a project', async () => {
    const view = show(many(8));
    fireEvent.click(
      within(await openProjectMenu(view)).getByRole('menuitem', {
        name: 'Mark all sessions as done',
      }),
    );
    expect(view.threads().every((entry) => threadDoneMap()[entry.threadId])).toBe(true);
    fireEvent.click(
      within(await openProjectMenu(view)).getByRole('menuitem', { name: 'Archive all sessions' }),
    );
    await waitFor(() => expect(view.threads().every((entry) => entry.archived)).toBe(true));
  });
});

test('Archive all sessions in the Done view leaves the others alone', async () => {
  const view = show(many(3));
  setThreadsDone(['t2'], true);
  fireEvent.click(view.getByRole('button', { name: 'Done' }));
  flush();
  fireEvent.contextMenu(
    view.container.querySelector('[data-sb-project="p"] [data-sb-head]') as Element,
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive all sessions' }));
  await waitFor(() => expect(view.threads().filter((entry) => entry.archived)).toHaveLength(1));
  expect(view.threads().find((entry) => entry.archived)?.threadId).toBe('t2');
});

test('Archive all says how many it could not archive, and Undo restores only its own', async () => {
  const i18n = createI18n('en');
  const calls: string[] = [];
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>(many(3));
  render(() => <GlobalToastStack />);
  await archiveAll(
    i18n.t,
    {
      threads,
      archiveThread: async (id, archived) => {
        calls.push(`${id} ${archived}`);
        // The session layer swallows a failure, so the list is the only sign of it.
        if (id !== 't2') {
          setThreads(
            threads().map((entry) => (entry.threadId === id ? { ...entry, archived } : entry)),
          );
        }
      },
    },
    threads(),
  );
  flush();
  expect(document.body.textContent).toContain('2 sessions archived');
  expect(document.body.textContent).toContain("1 session couldn't be archived.");
  calls.length = 0;
  const toast = [...document.querySelectorAll<HTMLElement>('.ura-toast-card')].find((entry) =>
    entry.textContent?.includes('2 sessions archived'),
  ) as HTMLElement;
  fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(calls).toEqual(['t1 false', 't3 false']));
});

test('the hover card shows the last reply, the branch and its pull requests, asked for once open', async () => {
  const asked: string[] = [];
  const pr: GithubBranchPr = {
    repo: 'acme/app',
    number: 12,
    title: 'Faster start',
    state: 'merged',
    draft: false,
  };
  const view = show([item(1, { lastReply: 'It starts twice as fast now.' })], {
    findPullRequests: async (_root, branch) => {
      asked.push(branch);
      return [pr];
    },
  });
  fireEvent.pointerEnter(view.row('t1'));
  flush();
  expect(asked).toEqual([]);
  const card = await screen.findByRole('tooltip');
  expect(card.textContent).toContain('It starts twice as fast now.');
  expect(card.textContent).toContain('feat/start');
  await waitFor(() => expect(card.textContent).toContain('#12'));
  expect(card.textContent).toContain('Merged');
  expect(asked).toEqual(['feat/start']);
  // Moving from the row onto the card does not keep it open.
  fireEvent.pointerLeave(view.row('t1'));
  fireEvent.pointerEnter(card);
  await waitFor(() => expect(view.row('t1').querySelector('[aria-describedby]')).toBeNull());
});
