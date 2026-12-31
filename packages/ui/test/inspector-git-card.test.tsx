import './setup-dom';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { GitCommitEntry, GitStatusEntry, ProjectRecord } from '@usagii/shared';
import { GIT_TREE_VIEW_STORAGE_KEY } from '../src/features/inspector/git-tree-view';
import { ProjectDetailsCard } from '../src/features/inspector/ProjectDetailsCard';
import { createI18n } from '../src/i18n/catalog';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { toast } from '../src/primitives/overlay/GlassToastHost';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(GIT_TREE_VIEW_STORAGE_KEY);
});

const PROJECT: ProjectRecord = {
  projectId: 'p1',
  name: 'repo',
  rootPath: 'C:/repo',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'dev',
  createdAt: 0,
  updatedAt: 0,
};

const commit = (
  id: string,
  subject: string,
  refs: readonly string[] = [],
  parents: readonly string[] = [],
): GitCommitEntry => ({
  oid: id.padEnd(40, '0'),
  shortOid: id.padEnd(7, '0'),
  author: 'a',
  dateIso: new Date(0).toISOString(),
  subject,
  refs: [...refs],
  parents: parents.map((parent) => parent.padEnd(40, '0')),
});

function renderCard(opts: {
  readonly branch: string;
  readonly entries?: readonly GitStatusEntry[];
  readonly commits: readonly GitCommitEntry[];
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  readonly syncGit?: (action: string, ...rest: unknown[]) => Promise<boolean>;
  readonly workspace?: Record<string, unknown>;
  readonly settings?: AppSettings;
}) {
  const workspace = {
    activeProjectId: () => PROJECT.projectId,
    projects: () => [PROJECT],
    activeWorktreePath: () => PROJECT.rootPath,
    gitStatus: () => ({
      repoPath: PROJECT.rootPath,
      envKind: 'windows',
      branch: opts.branch,
      headOid: opts.commits[0]?.oid ?? null,
      indexVersion: '0'.repeat(64),
      entries: opts.entries ?? [],
      worktrees: [],
    }),
    diffFiles: () => [],
    diffFileDetails: () => ({}),
    commits: () => opts.commits,
    loadLog: async () => {},
    loadFileDiff: async () => null,
    applyHunk: async () => {},
    selectWorktree: async () => {},
    syncGit: opts.syncGit ?? (async () => true),
    ...opts.workspace,
  } as unknown as WorkspaceSession;
  const session = createChatSession(
    createEngineIpc(async () => {
      throw new Error('no engine');
    }),
  );
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <AppSettingsContext value={opts.settings ?? null}>
        <ProjectDetailsCard
          session={session}
          workspaceSession={workspace}
          onOpenGit={opts.onOpenGit ?? (() => {})}
          onOpenHistory={opts.onOpenHistory}
        />
      </AppSettingsContext>
    </PrimitiveI18nProvider>
  ));
  const lanes = () =>
    Array.from(view.container.querySelectorAll('.ura-commit-dot')).map((node) =>
      node.getAttribute('data-lane'),
    );
  return { view, lanes };
}

describe('Inspector git card', () => {
  test('the project wears its own icon and color, over a branch whose whole name can be read', () => {
    const settings = {
      setting: () => ({
        value: (root: string) =>
          root === PROJECT.rootPath ? { icon: 'rocket', color: 'violet' } : null,
      }),
    } as unknown as AppSettings;
    const { view } = renderCard({ branch: 'feat/x', commits: [], settings });
    const mark = view.container.querySelector('.ura-ctx-project-header [data-project-icon]');
    expect(mark?.getAttribute('data-project-icon')).toBe('rocket');
    expect(mark?.getAttribute('data-role-color')).toBe('violet');
    expect(view.getByRole('button', { name: 'Branch: feat/x' }).title).toBe('feat/x');
  });

  test('staged-only changes still offer Commit changes in the Git actions menu', async () => {
    const { view } = renderCard({
      branch: 'feat/x',
      entries: [{ path: 'a.ts', indexStatus: 'M', worktreeStatus: ' ' }],
      commits: [commit('f1', 'feature work'), commit('b1', 'base', ['dev'])],
    });
    expect(view.queryByRole('button', { name: 'Commit changes' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    await waitFor(() =>
      expect(view.getByRole('menuitem', { name: /Commit changes/ })).toBeTruthy(),
    );
    expect(view.queryByRole('menuitem', { name: /Create PR/ })).toBeNull();
    expect(view.getByRole('menuitem', { name: /Open Git pane/ })).toBeTruthy();
    expect(view.getByText('1 uncommitted file')).toBeTruthy();
  });

  test('the uncommitted row opens the changes pane and the menu runs git actions', async () => {
    const opened: string[] = [];
    const synced: string[] = [];
    const { view } = renderCard({
      branch: 'feat/x',
      entries: [
        { path: 'a.ts', indexStatus: ' ', worktreeStatus: 'M' },
        { path: 'b.ts', indexStatus: '?', worktreeStatus: '?' },
      ],
      commits: [commit('f1', 'feature work'), commit('b1', 'base', ['dev'])],
      onOpenGit: () => opened.push('git'),
      syncGit: async (action: string) => {
        synced.push(action);
        return true;
      },
    });
    fireEvent.click(view.getByRole('button', { name: /^2 uncommitted files/ }));
    expect(opened).toEqual(['git']);
    expect(view.queryByRole('button', { name: /a\.ts/ })).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Push/ })));
    expect(synced).toEqual(['push']);
  });

  test('Git menu actions are tied to the worktree and branch the card shows', async () => {
    const calls: unknown[][] = [];
    const { view } = renderCard({
      branch: 'feat/x',
      commits: [commit('f1', 'feature work'), commit('b1', 'base', ['dev'])],
      syncGit: async (...args: unknown[]) => {
        calls.push(args);
        return false;
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Pull/ })));
    expect(calls).toEqual([['pull', undefined, PROJECT.rootPath, 'feat/x']]);
  });

  test("a failed action's Open Git returns to the project it ran in, not only its folder", async () => {
    let projectId = PROJECT.projectId;
    const selected: unknown[][] = [];
    const worktreeOnly: unknown[] = [];
    const opened: string[] = [];
    let onAction: (() => void) | undefined;
    const spy = spyOn(toast, 'error').mockImplementation((_message, _label, action) => {
      onAction = action;
      return 0;
    });
    try {
      const { view } = renderCard({
        branch: 'feat/x',
        commits: [commit('f1', 'feature work')],
        syncGit: async () => false,
        onOpenGit: () => opened.push(projectId),
        workspace: {
          activeProjectId: () => projectId,
          activeWorktreePath: () => (projectId === PROJECT.projectId ? PROJECT.rootPath : 'C:/b'),
          selectProject: async (...args: unknown[]) => {
            selected.push(args);
            projectId = args[0] as string;
          },
          selectWorktree: async (path: string) => {
            worktreeOnly.push(path);
          },
        },
      });
      fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
      fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Fetch/ })));
      await waitFor(() => expect(onAction).toBeDefined());
      // Another project is picked before Open Git is pressed.
      projectId = 'p2';
      onAction?.();
      await waitFor(() => expect(opened).toEqual([PROJECT.projectId]));
      expect(selected).toEqual([[PROJECT.projectId, PROJECT.rootPath]]);
      expect(worktreeOnly).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("Open Git never opens another project's pane when the failed one was removed", async () => {
    let projectId = PROJECT.projectId;
    let removed = false;
    const opened: string[] = [];
    const messages: string[] = [];
    let onAction: (() => void) | undefined;
    const spy = spyOn(toast, 'error').mockImplementation((message, _label, action) => {
      messages.push(String(message));
      if (action) onAction = action;
      return 0;
    });
    try {
      const { view } = renderCard({
        branch: 'feat/x',
        commits: [commit('f1', 'feature work')],
        syncGit: async () => false,
        onOpenGit: () => opened.push(projectId),
        workspace: {
          activeProjectId: () => projectId,
          projects: () => (removed ? [] : [PROJECT]),
          activeWorktreePath: () => 'C:/b',
          // The project was removed, so selecting it changes nothing.
          selectProject: async () => {},
          selectWorktree: async () => {},
        },
      });
      fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
      fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Fetch/ })));
      await waitFor(() => expect(onAction).toBeDefined());
      projectId = 'p2';
      removed = true;
      onAction?.();
      await waitFor(() => expect(messages).toHaveLength(2));
      expect(messages[1]).toContain("isn't open any more");
      expect(opened).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test('Open Git stays quiet when another project was picked while it switched back', async () => {
    let projectId = PROJECT.projectId;
    const opened: string[] = [];
    const messages: string[] = [];
    let onAction: (() => void) | undefined;
    const spy = spyOn(toast, 'error').mockImplementation((message, _label, action) => {
      messages.push(String(message));
      if (action) onAction = action;
      return 0;
    });
    try {
      const { view } = renderCard({
        branch: 'feat/x',
        commits: [commit('f1', 'feature work')],
        syncGit: async () => false,
        onOpenGit: () => opened.push(projectId),
        workspace: {
          activeProjectId: () => projectId,
          activeWorktreePath: () => 'C:/b',
          // The user picks a third project before this selection finishes.
          selectProject: async () => {
            projectId = 'p3';
            return 'superseded';
          },
          selectWorktree: async () => {},
        },
      });
      fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
      fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Fetch/ })));
      await waitFor(() => expect(onAction).toBeDefined());
      projectId = 'p2';
      onAction?.();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(messages).toHaveLength(1);
      expect(opened).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("Open Git says so when the failed action's project can't be opened again", async () => {
    let projectId = PROJECT.projectId;
    const opened: string[] = [];
    const messages: string[] = [];
    let onAction: (() => void) | undefined;
    const spy = spyOn(toast, 'error').mockImplementation((message, _label, action) => {
      messages.push(String(message));
      if (action) onAction = action;
      return 0;
    });
    try {
      const { view } = renderCard({
        branch: 'feat/x',
        commits: [commit('f1', 'feature work')],
        syncGit: async () => false,
        onOpenGit: () => opened.push(projectId),
        workspace: {
          activeProjectId: () => projectId,
          activeWorktreePath: () => 'C:/b',
          // The project is still listed, but its folder can't be opened.
          selectProject: async () => 'failed',
          selectWorktree: async () => {},
        },
      });
      fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
      fireEvent.click(await waitFor(() => view.getByRole('menuitem', { name: /^Fetch/ })));
      await waitFor(() => expect(onAction).toBeDefined());
      projectId = 'p2';
      onAction?.();
      await waitFor(() => expect(messages).toHaveLength(2));
      expect(messages[1]).toContain("couldn't be opened");
      expect(opened).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test('Push and Pull wait for a confirmed branch from Git status', async () => {
    const calls: unknown[][] = [];
    const { view } = renderCard({
      branch: '',
      commits: [commit('f1', 'feature work')],
      syncGit: async (...args: unknown[]) => {
        calls.push(args);
        return true;
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    const push = await waitFor(() => view.getByRole('menuitem', { name: /^Push/ }));
    expect(push.getAttribute('aria-disabled') === 'true' || push.hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.click(push);
    expect(calls).toEqual([]);
  });

  test('a branch shows as an icon that names it, and the checked-out one is not repeated', () => {
    const { view } = renderCard({
      branch: 'feat/composer-redesign',
      commits: [
        commit('f1', 'tip', ['HEAD', 'feat/composer-redesign'], ['b1']),
        commit('b1', 'base', ['origin/feat/a-very-long-branch-name']),
      ],
    });
    const [tip, base] = view.container.querySelectorAll('.ura-commit-row');
    expect(tip?.querySelector('.ura-commit-subject')?.textContent).toBe('tip');
    expect(tip?.querySelector('.ura-commit-meta code')?.textContent).toBe('f100000');
    expect(tip?.querySelector('.ura-commit-branch')).toBeNull();
    expect(base?.querySelector('.ura-commit-branch')?.getAttribute('title')).toBe(
      'origin/feat/a-very-long-branch-name',
    );
    expect(view.container.querySelector('.ura-commit-tag')).toBeNull();
  });

  test('a commit opens History on that commit; View history opens it as it was', () => {
    const calls: string[] = [];
    const { view } = renderCard({
      branch: 'dev',
      commits: [commit('b2', 'tip', [], ['b1']), commit('b1', 'older')],
      onOpenGit: () => calls.push('git'),
      onOpenHistory: () => calls.push('history'),
      workspace: {
        history: { openCommit: (oid: string) => calls.push(oid.slice(0, 2)), loadDetail() {} },
      },
    });
    fireEvent.click(view.getByRole('button', { name: /^older/ }));
    expect(calls).toEqual(['b1', 'history']);
    fireEvent.click(view.getByRole('button', { name: 'View history' }));
    expect(calls).toEqual(['b1', 'history', 'history']);
  });

  test('the git tree menu switches between Detailed, Compact and Hide and remembers the choice', async () => {
    const commits = [
      commit('f1', 'tip', ['HEAD', 'feat/composer-redesign'], ['b1']),
      commit('b1', 'base', ['dev']),
    ];
    const { view } = renderCard({ branch: 'feat/composer-redesign', commits });
    // Detailed by default: author and short id on the second line.
    expect(view.container.querySelectorAll('.ura-commit-meta')).toHaveLength(2);

    const openMenu = () => fireEvent.click(view.getByRole('button', { name: 'Git tree' }));
    openMenu();
    const detailed = await waitFor(() => view.getByRole('menuitemradio', { name: /Detailed/ }));
    expect(detailed.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(view.getByRole('menuitemradio', { name: /Compact/ }));
    await waitFor(() => expect(view.container.querySelector('.ura-commit-meta')).toBeNull());
    // Compact keeps the subject, age and lines.
    expect(view.container.querySelector('.ura-commit-subject')?.textContent).toBe('tip');
    expect(view.container.querySelectorAll('.ura-commit-dot')).toHaveLength(2);
    expect(window.localStorage.getItem(GIT_TREE_VIEW_STORAGE_KEY)).toBe('compact');

    openMenu();
    fireEvent.click(await waitFor(() => view.getByRole('menuitemradio', { name: /Hide/ })));
    await waitFor(() => expect(view.container.querySelector('[data-project-timeline]')).toBeNull());
    // The Git actions menu is still there with the tree hidden.
    expect(view.getByRole('button', { name: 'Git actions' })).toBeTruthy();
    cleanup();

    // A new card opens on the saved choice.
    const again = renderCard({ branch: 'feat/composer-redesign', commits });
    expect(again.view.container.querySelector('[data-project-timeline]')).toBeNull();
  });

  test('opening the git tree menu closes the Git actions menu', async () => {
    const { view } = renderCard({ branch: 'dev', commits: [commit('b1', 'base', ['dev'])] });
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    await waitFor(() => expect(view.getByRole('menuitem', { name: /^Fetch/ })).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: 'Git tree' }));
    await waitFor(() => expect(view.getByRole('menuitemradio', { name: /Detailed/ })).toBeTruthy());
    await waitFor(() => expect(view.queryByRole('menuitem', { name: /^Fetch/ })).toBeNull());
    expect(view.getByRole('button', { name: 'Git actions' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  test('opening Git actions closes the git tree menu', async () => {
    const { view } = renderCard({ branch: 'dev', commits: [commit('b1', 'base', ['dev'])] });
    fireEvent.click(view.getByRole('button', { name: 'Git tree' }));
    await waitFor(() => expect(view.getByRole('menuitemradio', { name: /Detailed/ })).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: 'Git actions' }));
    await waitFor(() => expect(view.getByRole('menuitem', { name: /^Fetch/ })).toBeTruthy());
    await waitFor(() => expect(view.queryByRole('menuitemradio', { name: /Detailed/ })).toBeNull());
    expect(view.getByRole('button', { name: 'Git tree' }).getAttribute('aria-expanded')).toBe(
      'false',
    );
  });

  test('an unknown stored git tree view falls back to Detailed', () => {
    window.localStorage.setItem(GIT_TREE_VIEW_STORAGE_KEY, 'tiny');
    const { view } = renderCard({
      branch: 'dev',
      commits: [commit('b1', 'base', ['dev'])],
    });
    expect(view.container.querySelector('[data-project-timeline]')?.getAttribute('data-view')).toBe(
      'detailed',
    );
  });

  test('a merged branch gets a lane of its own, and only listed commits are joined', () => {
    const { view, lanes } = renderCard({
      branch: 'dev',
      entries: [{ path: 'a.ts', indexStatus: 'M', worktreeStatus: ' ' }],
      commits: [
        // Its first parent is not listed, so no line may lead there.
        commit('m2', "Merge branch 'dev' into x", [], ['ee', 'm1']),
        commit('m1', 'Merge pull request #7 from Org/feat/y', [], ['b1', 'f1']),
        commit('f1', 'feature', ['feat/y'], ['ee']),
        commit('b1', 'base', [], ['ee']),
      ],
    });
    expect(lanes()).toEqual(['0', '0', '0', '1', '0']);
    expect(view.getByText('Merged feat/y #7')).toBeTruthy();
    const rows = [...view.container.querySelectorAll('.ura-commit-row')];
    expect(rows[3]?.querySelector('.ura-commit-branch')?.getAttribute('data-lane')).toBe('1');
    // The last commit has a line from above and none leading out of the card.
    expect(rows[4]?.querySelectorAll('.ura-commit-lane')).toHaveLength(1);
  });
});
