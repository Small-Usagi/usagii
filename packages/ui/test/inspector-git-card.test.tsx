import './setup-dom';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { GitCommitEntry, GitStatusEntry, ProjectRecord } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { GIT_TREE_VIEW_STORAGE_KEY } from '../src/features/inspector/git-tree-view';
import { ProjectDetailsCard } from '../src/features/inspector/ProjectDetailsCard';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { toast } from '../src/primitives/overlay/GlassToastHost';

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
  readonly syncGit?: (action: string, ...rest: unknown[]) => Promise<boolean>;
  readonly workspace?: Record<string, unknown>;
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
      <ProjectDetailsCard
        session={session}
        workspaceSession={workspace}
        onOpenGit={opts.onOpenGit ?? (() => {})}
      />
    </PrimitiveI18nProvider>
  ));
  const lanes = () =>
    Array.from(view.container.querySelectorAll('[data-commit-id]')).map((node) =>
      node.getAttribute('data-lane'),
    );
  return { view, lanes };
}

describe('Inspector git card', () => {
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

  test('a commit row has its age top right, then its branch tag bottom left and short id bottom right', () => {
    const { view } = renderCard({
      branch: 'feat/composer-redesign',
      commits: [
        commit('f1', 'tip', ['HEAD', 'feat/composer-redesign'], ['b1']),
        commit('b1', 'base', ['dev']),
      ],
    });
    const row = view.container.querySelector(`[data-commit-id="${'f1'.padEnd(40, '0')}"]`);
    const top = row?.querySelector('.ura-cg-inline-top');
    expect(top?.querySelector('.ura-cg-subject')?.textContent).toBe('tip');
    expect(top?.lastElementChild?.textContent).toMatch(/^\d+[mhd]$|^now$/);
    const refs = row?.querySelector('.ura-cg-inline-refs');
    expect(refs?.textContent).toBe('composer…');
    expect(row?.querySelector('.ura-cg-inline-stats')?.textContent).toBe('f100000');
  });

  test('the git tree menu switches between Detailed, Compact and Hide and remembers the choice', async () => {
    const commits = [
      commit('f1', 'tip', ['HEAD', 'feat/composer-redesign'], ['b1']),
      commit('b1', 'base', ['dev']),
    ];
    const tipId = `[data-commit-id="${'f1'.padEnd(40, '0')}"]`;
    const { view } = renderCard({ branch: 'feat/composer-redesign', commits });
    // Detailed by default: branch tag and short id on the second line.
    expect(view.container.querySelector(`${tipId} .ura-cg-inline-bottom`)).toBeTruthy();

    const openMenu = () => fireEvent.click(view.getByRole('button', { name: 'Git tree' }));
    openMenu();
    const detailed = await waitFor(() => view.getByRole('menuitemradio', { name: /Detailed/ }));
    expect(detailed.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(view.getByRole('menuitemradio', { name: /Compact/ }));
    await waitFor(() =>
      expect(view.container.querySelector(`${tipId} .ura-cg-inline-bottom`)).toBeNull(),
    );
    // Compact keeps the subject and age, drops the branch tag and the short id.
    expect(view.container.querySelector(`${tipId} .ura-cg-subject`)?.textContent).toBe('tip');
    expect(view.container.querySelector(`${tipId} .ura-cg-sha`)).toBeNull();
    expect(view.container.querySelector(`${tipId} .ura-cg-ref`)).toBeNull();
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

  test('a branch runs on its own lane and curves back into the base line at the fork', () => {
    const { view, lanes } = renderCard({
      branch: 'feat/x',
      entries: [{ path: 'a.ts', indexStatus: 'M', worktreeStatus: ' ' }],
      commits: [
        commit('f2', 'two', [], ['f1']),
        commit('f1', 'one', [], ['b1']),
        commit('b1', 'base', ['origin/dev']),
      ],
    });
    expect(lanes()).toEqual(['1', '1', '1', '0']);
    const curves = [...view.container.querySelectorAll('.ura-cg-edge')].filter((edge) =>
      edge.getAttribute('d')?.includes('C'),
    );
    expect(curves.length).toBe(1);
    expect(
      view.container.querySelector('[data-project-timeline]')?.hasAttribute('data-split'),
    ).toBe(true);
  });

  test('a clean default branch stays on one lane', () => {
    const { view, lanes } = renderCard({
      branch: 'dev',
      commits: [commit('b2', 'tip', ['HEAD', 'dev'], ['b1']), commit('b1', 'older')],
    });
    expect(lanes()).toEqual(['0', '0']);
    expect(
      view.container.querySelector('[data-project-timeline]')?.hasAttribute('data-split'),
    ).toBe(false);
  });

  test('without uncommitted changes the branch commits still take their own lane', () => {
    const { lanes } = renderCard({
      branch: 'feat/x',
      commits: [
        commit('f2', 'two', [], ['f1']),
        commit('f1', 'one', [], ['b1']),
        commit('b1', 'base', ['origin/dev']),
      ],
    });
    expect(lanes()).toEqual(['1', '1', '0']);
  });

  test('when the base branch has moved on, no commit is claimed for the branch', () => {
    const { lanes } = renderCard({
      branch: 'feat/x',
      commits: [commit('f1', 'one', [], ['b1']), commit('b1', 'shared ancestor')],
    });
    expect(lanes()).toEqual(['0', '0']);
  });

  test('the fork point is found past the display limit', () => {
    const commits = [
      ...Array.from({ length: 6 }, (_, i) => commit(`f${i}`, `feature ${i}`)),
      commit('b1', 'base', ['dev']),
    ];
    const { lanes } = renderCard({ branch: 'feat/x', commits });
    expect(lanes()).toEqual(['1', '1', '1', '1', '1']);
  });
});
