import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { GitCommitEntry, GitStatusEntry, ProjectRecord } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { ProjectDetailsCard } from '../src/features/inspector/ProjectDetailsCard';
import { shortRefLabel } from '../src/features/inspector/ProjectTimeline';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import type { WorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => cleanup());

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

const commit = (id: string, subject: string, refs: readonly string[] = []): GitCommitEntry => ({
  oid: id.padEnd(40, '0'),
  shortOid: id.padEnd(7, '0'),
  author: 'a',
  dateIso: new Date(0).toISOString(),
  subject,
  refs: [...refs],
});

function renderCard(opts: {
  readonly branch: string;
  readonly entries?: readonly GitStatusEntry[];
  readonly commits: readonly GitCommitEntry[];
  readonly onOpenGit?: () => void;
  readonly syncGit?: (action: string) => Promise<boolean>;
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
  const kinds = () =>
    Array.from(view.container.querySelectorAll('[data-commit]')).map((node) =>
      node.getAttribute('data-tl-kind'),
    );
  return { view, kinds };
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

  test('a commit row has its branch tag top right, then its short id and age underneath', () => {
    const { view } = renderCard({
      branch: 'feat/composer-redesign',
      commits: [
        commit('f1', 'tip', ['HEAD', 'feat/composer-redesign']),
        commit('b1', 'base', ['dev']),
      ],
    });
    const row = view.container.querySelector('[data-commit="f100000"]');
    const line = row?.querySelector('.ura-git-tl-line');
    expect(line?.querySelector('.ura-git-tl-subject')?.textContent).toBe('tip');
    const ref = line?.querySelector('.ura-git-tl-ref');
    expect(ref?.textContent).toBe('compose…');
    expect(ref?.getAttribute('title')).toBe('feat/composer-redesign');
    const meta = row?.querySelector('.ura-git-tl-meta');
    expect(meta?.firstElementChild?.textContent).toBe('f100000');
    expect(meta?.lastElementChild?.textContent).toMatch(/^\d+[mhd]$|^now$/);
  });

  test('short branch tags keep the last part of the name, up to 8 characters', () => {
    expect(shortRefLabel('dev')).toBe('dev');
    expect(shortRefLabel('origin/main')).toBe('main');
    expect(shortRefLabel('feat/composer-redesign')).toBe('compose…');
    expect(shortRefLabel('fix/abcdefgh')).toBe('abcdefgh');
  });

  test('a clean default branch marks no fork and no branch commits', () => {
    const { kinds } = renderCard({
      branch: 'dev',
      commits: [commit('b2', 'tip', ['HEAD', 'dev']), commit('b1', 'older')],
    });
    expect(kinds()).toEqual(['base', 'base']);
  });

  test('a feature branch marks its own commits and the fork point', () => {
    const { kinds } = renderCard({
      branch: 'feat/x',
      commits: [commit('f2', 'two'), commit('f1', 'one'), commit('b1', 'base', ['origin/dev'])],
    });
    expect(kinds()).toEqual(['branch', 'branch', 'fork']);
  });

  test('when the base branch has moved on, no commit is claimed for the branch', () => {
    const { kinds } = renderCard({
      branch: 'feat/x',
      commits: [commit('f1', 'one'), commit('b1', 'shared ancestor')],
    });
    expect(kinds()).toEqual(['base', 'base']);
  });

  test('the fork point is found past the display limit', () => {
    const commits = [
      ...Array.from({ length: 6 }, (_, i) => commit(`f${i}`, `feature ${i}`)),
      commit('b1', 'base', ['dev']),
    ];
    const { kinds } = renderCard({ branch: 'feat/x', commits });
    expect(kinds()).toEqual(['branch', 'branch', 'branch', 'branch', 'branch']);
  });
});
