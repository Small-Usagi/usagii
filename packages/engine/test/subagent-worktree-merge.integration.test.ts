import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSubagentWorktreePath,
  createIsolatedWorktree,
  type GitCommandRunner,
  mergeSubagentWorktree,
  resolveSubagentWorktreePath,
  snapshotWorkingTreeBase,
} from '../src/parallel/worktrees';
import { makeRepo as createGitRepo, runGit as git } from './helpers/git-repo';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker({ realpath: true });

afterEach(() => {
  temps.cleanup();
});

function makeRepo(): string {
  return createGitRepo({
    prefix: 'usagii-sub-merge-',
    realpath: true,
    tracker: temps,
    files: {
      'a.txt': 'a\nb\nc\n',
      'other.txt': 'other\n',
    },
  });
}

describe('buildSubagentWorktreePath', () => {
  test('WSL repos get a POSIX path under the git common dir', () => {
    expect(
      buildSubagentWorktreePath({
        repoPath: '/home/me/proj',
        gitCommonDir: '.git',
        runId: 'sub-1234/x',
        wsl: true,
      }),
    ).toBe('/home/me/proj/.git/usagii-worktrees/sub-1234x');
    expect(
      buildSubagentWorktreePath({
        repoPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj',
        gitCommonDir: '/home/me/proj/.git',
        runId: 'r1',
        wsl: true,
      }),
    ).toBe('/home/me/proj/.git/usagii-worktrees/r1');
  });

  test('Windows repos resolve a relative common dir against the repo', () => {
    if (process.platform !== 'win32') return;
    expect(
      buildSubagentWorktreePath({
        repoPath: 'C:\\code\\proj',
        gitCommonDir: '.git',
        runId: 'r1',
        wsl: false,
      }),
    ).toBe('C:\\code\\proj\\.git\\usagii-worktrees\\r1');
  });

  test('WSL resolveSubagentWorktreePath runs wsl.exe git and never uses a Windows join', async () => {
    const calls: string[][] = [];
    const runner: GitCommandRunner = async (argv) => {
      calls.push([...argv]);
      return { exitCode: 0, stdout: '.git\n', stderr: '' };
    };
    const path = await resolveSubagentWorktreePath({
      repoPath: '/home/me/proj',
      runId: 'r9',
      distro: 'Ubuntu',
      runner,
    });
    expect(path).toBe('/home/me/proj/.git/usagii-worktrees/r9');
    expect(calls[0]?.[0]).toBe('wsl.exe');
    expect(calls[0]).toContain('--git-common-dir');
  });
});

describe('mergeSubagentWorktree (real git)', () => {
  async function prepareWorker(repo: string, runId: string) {
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo });
    const worktreePath = await resolveSubagentWorktreePath({ repoPath: repo, runId });
    const branchName = `usagii-sub-${runId}`;
    await createIsolatedWorktree({ repoPath: repo, worktreePath, branchName, baseOid });
    return { baseOid, worktreePath, branchName };
  }

  test('claimed edits land in the parent on top of its uncommitted edits (stash-create base)', async () => {
    const repo = makeRepo();
    // Parent has an uncommitted edit; it must be the worker's base.
    writeFileSync(join(repo, 'a.txt'), 'a\nPARENT\nc\n');
    const { baseOid, worktreePath } = await prepareWorker(repo, 'run1');
    expect(git(repo, 'rev-parse', 'HEAD').trim()).not.toBe(baseOid);
    expect(worktreePath.replace(/\\/g, '/')).toContain('/.git/usagii-worktrees/run1');
    expect(readFileSync(join(worktreePath, 'a.txt'), 'utf8')).toBe('a\nPARENT\nc\n');

    writeFileSync(join(worktreePath, 'a.txt'), 'a\nPARENT\nc\nWORKER\n');
    writeFileSync(join(worktreePath, 'new.txt'), 'brand new\n');

    const res = await mergeSubagentWorktree({
      repoPath: repo,
      worktreePath,
      baseOid,
      claimFilePaths: ['a.txt', './new.txt'],
    });
    expect(res.status).toBe('applied');
    expect([...res.changedFiles].sort()).toEqual(['a.txt', 'new.txt']);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nPARENT\nc\nWORKER\n');
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('brand new\n');
    // Parent index untouched (working tree only).
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('');
  });

  test('edits outside claims apply nothing', async () => {
    const repo = makeRepo();
    const { baseOid, worktreePath } = await prepareWorker(repo, 'run2');
    writeFileSync(join(worktreePath, 'a.txt'), 'changed\n');
    writeFileSync(join(worktreePath, 'other.txt'), 'sneaky\n');
    const res = await mergeSubagentWorktree({
      repoPath: repo,
      worktreePath,
      baseOid,
      claimFilePaths: ['a.txt'],
    });
    expect(res.status).toBe('kept');
    expect(res.reason).toBe('outside_claims');
    expect(res.outsideClaims).toEqual(['other.txt']);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nb\nc\n');
    expect(readFileSync(join(repo, 'other.txt'), 'utf8')).toBe('other\n');
  });

  test('a parent that diverged on a claimed file is kept (apply_failed), nothing applied', async () => {
    const repo = makeRepo();
    const { baseOid, worktreePath } = await prepareWorker(repo, 'run3');
    writeFileSync(join(worktreePath, 'a.txt'), 'a\nWORKER\nc\n');
    writeFileSync(join(repo, 'a.txt'), 'totally\ndifferent\n');
    const res = await mergeSubagentWorktree({
      repoPath: repo,
      worktreePath,
      baseOid,
      claimFilePaths: ['a.txt'],
    });
    expect(res.status).toBe('kept');
    expect(res.reason).toBe('apply_failed');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('totally\ndifferent\n');
  });
});
