import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ProjectRecord, ThreadListItem } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { SessionHeading } from '../src/components/chat/SessionHeading';
import { EN_CATALOG } from '../src/i18n/locales/en';
import type { ChatSession } from '../src/lib/chat-session';
import { reloadThreadDoneMap, THREAD_DONE_STORAGE_KEY } from '../src/lib/thread-done';
import { reloadThreadTitleOverrides, THREAD_TITLES_STORAGE_KEY } from '../src/lib/thread-titles';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { GlassToastHost } from '../src/primitives/overlay';

const SAMPLE_PROJECT: ProjectRecord = {
  projectId: 'proj-1',
  name: 'usagii',
  rootPath: '/workspace/usagii',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'dev',
  createdAt: 1,
  updatedAt: 1,
};

const HOME = { project: SAMPLE_PROJECT.rootPath, folder: SAMPLE_PROJECT.rootPath };

function makeThreadItem(overrides: Partial<ThreadListItem> = {}): ThreadListItem {
  return {
    threadId: 'thread-1',
    title: 'Refactor auth flow',
    updatedAt: 1,
    archived: false,
    pinned: false,
    activeTurnId: null,
    ...overrides,
  };
}

function makeChatSession(
  opts: {
    threadId?: string | null;
    item?: ThreadListItem;
    /** False when the sidebar's filter leaves the open session out of the list. */
    listed?: boolean;
    draftProjectId?: string;
    onRename?: (id: string, title: string) => void;
    onPin?: (id: string, pinned: boolean) => void;
    onArchive?: (id: string, archived: boolean) => void;
  } = {},
): ChatSession {
  const tid = opts.threadId === undefined ? 'thread-1' : opts.threadId;
  const item = opts.item ?? makeThreadItem({ threadId: tid ?? 'thread-1' });
  const [threads] = createSignal<readonly ThreadListItem[]>(
    tid && opts.listed !== false ? [item] : [],
  );
  const [activeId] = createSignal<string | null>(tid);
  const [activeThread] = createSignal(
    tid
      ? {
          threadId: tid,
          title: item.title,
          archived: item.archived,
          pinned: item.pinned,
          turns: [],
        }
      : null,
  );
  return {
    threads,
    activeThreadId: activeId,
    activeThread,
    newSessionProjectId: () => opts.draftProjectId ?? null,
    renameThread: async (id: string, title: string) => {
      opts.onRename?.(id, title);
    },
    pinThread: async (id: string, pinned: boolean) => {
      opts.onPin?.(id, pinned);
    },
    archiveThread: async (id: string, archived: boolean) => {
      opts.onArchive?.(id, archived);
    },
  } as unknown as ChatSession;
}

function makeWorkspaceSession(
  opts: {
    project?: ProjectRecord | null;
    branch?: string | null;
    branches?: readonly string[];
    onLoadBranches?: () => void;
    onCheckout?: (branch: string) => Promise<boolean>;
    onCreate?: (branch: string) => Promise<boolean>;
  } = {},
): WorkspaceSession {
  const project = opts.project === undefined ? SAMPLE_PROJECT : opts.project;
  const [projects] = createSignal<readonly ProjectRecord[]>(project ? [project] : []);
  const [activeProjectId] = createSignal<string | null>(project?.projectId ?? null);
  const [branches] = createSignal<readonly string[]>(
    opts.branches ?? ['dev', 'main', 'feat/session-heading'],
  );
  const [gitStatus] = createSignal(
    project
      ? {
          repoPath: project.rootPath,
          branch: opts.branch === undefined ? 'feat/session-heading' : opts.branch,
          headOid: 'abc1234',
          dirty: false,
          ahead: 0,
          behind: 0,
          worktrees: [],
        }
      : null,
  );
  return {
    projects,
    activeProjectId,
    activeWorktreePath: () => project?.rootPath ?? null,
    branches,
    gitStatus,
    loadBranches: async () => {
      opts.onLoadBranches?.();
    },
    checkoutBranch: async (branch: string) => (opts.onCheckout ? opts.onCheckout(branch) : true),
    createBranch: async (branch: string) => (opts.onCreate ? opts.onCreate(branch) : true),
  } as unknown as WorkspaceSession;
}

beforeEach(() => {
  window.localStorage.removeItem(THREAD_DONE_STORAGE_KEY);
  window.localStorage.removeItem(THREAD_TITLES_STORAGE_KEY);
  reloadThreadDoneMap();
  reloadThreadTitleOverrides();
});

afterEach(() => {
  cleanup();
});

describe('SessionHeading', () => {
  test('renders project name / branch name below the session title without code font', () => {
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession()}
        chatHome={HOME}
        workspaceSession={makeWorkspaceSession()}
        sessionTitle="Refactor auth flow"
      />
    ));

    const title = container.querySelector<HTMLInputElement>('.ura-title-input input');
    expect(title?.value).toBe('Refactor auth flow');

    const projectName = container.querySelector('[data-session-project-name="true"]');
    expect(projectName?.textContent).toBe('usagii');

    const branchBtn = container.querySelector('[data-session-branch-btn="true"]');
    expect(branchBtn?.textContent).toContain('feat/session-heading');
    expect(branchBtn?.className).not.toContain('font-code');
  });

  test('hides project / branch row when there is no active project', () => {
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession()}
        chatHome={HOME}
        workspaceSession={makeWorkspaceSession({ project: null })}
      />
    ));

    expect(container.querySelector('[data-session-context-row="true"]')).toBeNull();
  });

  test('clicking branch name opens branch menu and checks out the selected branch', async () => {
    let loaded = 0;
    const checkedOut: string[] = [];
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession()}
        chatHome={HOME}
        workspaceSession={makeWorkspaceSession({
          onLoadBranches: () => {
            loaded += 1;
          },
          onCheckout: async (branch) => {
            checkedOut.push(branch);
            return true;
          },
        })}
      />
    ));

    const branchBtn = container.querySelector<HTMLButtonElement>(
      '[data-session-branch-btn="true"]',
    );
    if (!branchBtn) throw new Error('expected branch button');
    fireEvent.click(branchBtn);
    expect(loaded).toBe(1);

    const devOption = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ).find((el) => el.textContent?.includes('dev'));
    if (!devOption) throw new Error('expected dev option');
    fireEvent.click(devOption);
    expect(checkedOut).toEqual(['dev']);
  });

  test('context menu supports rename, mark as done (circle-check icon), pin, archive, open git, and delete', () => {
    const calls: string[] = [];
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession({
          onRename: (id, title) => calls.push(`rename:${id}:${title}`),
          onPin: (id, pinned) => calls.push(`pin:${id}:${pinned}`),
          onArchive: (id, archived) => calls.push(`archive:${id}:${archived}`),
        })}
        chatHome={HOME}
        workspaceSession={makeWorkspaceSession()}
        onOpenGit={() => calls.push('openGit')}
        onDeleteThread={(id, projectId, title) => calls.push(`delete:${id}:${projectId}:${title}`)}
      />
    ));

    const openMenu = () => {
      const moreBtn = container.querySelector<HTMLButtonElement>('[data-session-more-btn="true"]');
      if (!moreBtn) throw new Error('expected more button');
      fireEvent.click(moreBtn);
    };

    const clickMenuItem = (label: string) => {
      const item = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((el) => el.textContent?.includes(label));
      if (!item) throw new Error(`expected menu item ${label}`);
      fireEvent.click(item);
    };

    // Mark as done shows circle-check icon to the left of title
    expect(container.querySelector('[data-session-status="done"]')).toBeNull();
    openMenu();
    clickMenuItem('Mark as done');
    flush();
    expect(container.querySelector('[data-session-status="done"]')).not.toBeNull();
    expect(JSON.parse(window.localStorage.getItem(THREAD_DONE_STORAGE_KEY) ?? '{}')).toEqual({
      'thread-1': '1',
    });

    // Rename inline
    openMenu();
    clickMenuItem('Rename session');
    const renameInput = container.querySelector<HTMLInputElement>('.ura-title-input input');
    if (!renameInput) throw new Error('expected rename input');
    renameInput.focus();
    fireEvent.input(renameInput, { target: { value: 'New session name' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    expect(calls).toContain('rename:thread-1:New session name');
    // The caret leaving saves; Escape and an empty name do not.
    renameInput.focus();
    fireEvent.input(renameInput, { target: { value: 'Saved by leaving' } });
    fireEvent.blur(renameInput);
    expect(calls).toContain('rename:thread-1:Saved by leaving');
    const saved = calls.length;
    renameInput.focus();
    fireEvent.input(renameInput, { target: { value: 'Never mind' } });
    fireEvent.keyDown(renameInput, { key: 'Escape' });
    expect(calls).toHaveLength(saved);
    expect(renameInput.value).toBe('Refactor auth flow');
    renameInput.focus();
    fireEvent.input(renameInput, { target: { value: '  ' } });
    fireEvent.blur(renameInput);
    expect(calls).toHaveLength(saved);
    expect(renameInput.value).toBe('Refactor auth flow');

    // Pin, Open Git, Archive, Delete
    openMenu();
    clickMenuItem('Pin session');
    openMenu();
    clickMenuItem('Open Git');
    openMenu();
    clickMenuItem('Archive session');
    openMenu();
    clickMenuItem('Delete session');

    expect(calls).toContain('pin:thread-1:true');
    expect(calls).toContain('openGit');
    expect(calls).toContain('archive:thread-1:true');
    expect(calls).toContain('delete:thread-1:proj-1:Refactor auth flow');
  });

  test('shows archived icon to the left of title for archived sessions and hides delete while running', () => {
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession({
          item: makeThreadItem({ archived: true, activeTurnId: 'turn-1' }),
        })}
        onDeleteThread={() => undefined}
      />
    ));

    expect(container.querySelector('[data-session-status="archived"]')).not.toBeNull();

    const moreBtn = container.querySelector<HTMLButtonElement>('[data-session-more-btn="true"]');
    if (!moreBtn) throw new Error('expected more button');
    fireEvent.click(moreBtn);
    const deleteItem = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes('Delete session'));
    expect(deleteItem).toBeUndefined();
  });

  test('never offers a branch of a checkout the chat does not run in', () => {
    const branchButton = (home: { project: string; folder: string } | null) => {
      const { container, unmount } = render(() => (
        <SessionHeading
          session={makeChatSession()}
          workspaceSession={makeWorkspaceSession()}
          chatHome={home}
        />
      ));
      const found = {
        project: container.querySelector('[data-session-project-name="true"]')?.textContent,
        branch: container.querySelector('[data-session-branch-btn="true"]') !== null,
      };
      unmount();
      return found;
    };
    expect(branchButton(HOME)).toEqual({ project: 'usagii', branch: true });
    // A chat without a project, while the panels still show one.
    expect(branchButton(null)).toEqual({ project: undefined, branch: false });
    // The chat works in a worktree, the panels show the project's own folder.
    expect(branchButton({ ...HOME, folder: '/workspace/tree' })).toEqual({
      project: 'usagii',
      branch: false,
    });
  });

  test('a project draft names its project and leaves the branch to the composer', () => {
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession({ threadId: null, draftProjectId: 'proj-1' })}
        workspaceSession={makeWorkspaceSession()}
      />
    ));
    expect(container.querySelector('[data-session-project-name="true"]')?.textContent).toBe(
      'usagii',
    );
    expect(container.querySelector('[data-session-branch-btn="true"]')).toBeNull();
  });

  test('an archived session the sidebar filter hides can still be restored', () => {
    const calls: boolean[] = [];
    const { container } = render(() => (
      <SessionHeading
        session={makeChatSession({
          item: makeThreadItem({ archived: true }),
          listed: false,
          onArchive: (_id, archived) => calls.push(archived),
        })}
      />
    ));
    expect(container.querySelector('[data-session-status="archived"]')).not.toBeNull();
    const more = container.querySelector<HTMLButtonElement>('[data-session-more-btn="true"]');
    if (!more) throw new Error('expected more button');
    fireEvent.click(more);
    const restore = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes(EN_CATALOG['chat.threads.unarchive']));
    if (!restore) throw new Error('expected restore item');
    fireEvent.click(restore);
    expect(calls).toEqual([false]);
  });

  test('a branch that could not be checked out is reported', async () => {
    const { container } = render(() => (
      <>
        <SessionHeading
          session={makeChatSession()}
          chatHome={HOME}
          workspaceSession={makeWorkspaceSession({ onCheckout: async () => false })}
        />
        <GlassToastHost />
      </>
    ));
    const branchBtn = container.querySelector<HTMLButtonElement>(
      '[data-session-branch-btn="true"]',
    );
    if (!branchBtn) throw new Error('expected branch button');
    fireEvent.click(branchBtn);
    const option = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ).find((el) => el.textContent?.includes('main'));
    if (!option) throw new Error('expected main option');
    fireEvent.click(option);
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        EN_CATALOG['chat.draftTarget.checkoutFailed'].replace('{branch}', 'main'),
      ),
    );
  });
});
