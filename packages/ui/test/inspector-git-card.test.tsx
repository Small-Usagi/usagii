import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import type { GitCommitEntry, GitStatusEntry, ProjectRecord } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { ProjectDetailsCard } from '../src/features/inspector/ProjectDetailsCard';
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
  } as unknown as WorkspaceSession;
  const session = createChatSession(
    createEngineIpc(async () => {
      throw new Error('no engine');
    }),
  );
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <ProjectDetailsCard session={session} workspaceSession={workspace} onOpenGit={() => {}} />
    </PrimitiveI18nProvider>
  ));
  const kinds = () =>
    Array.from(view.container.querySelectorAll('[data-commit]')).map((node) =>
      node.getAttribute('data-tl-kind'),
    );
  return { view, kinds };
}

describe('Inspector git card', () => {
  test('staged-only changes still offer Commit changes', () => {
    const { view } = renderCard({
      branch: 'feat/x',
      entries: [{ path: 'a.ts', indexStatus: 'M', worktreeStatus: ' ' }],
      commits: [commit('f1', 'feature work'), commit('b1', 'base', ['dev'])],
    });
    expect(view.getByRole('button', { name: 'Commit changes' })).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Create PR' })).toBeNull();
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
