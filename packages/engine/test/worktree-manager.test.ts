import { describe, expect, test } from 'bun:test';
import { GitService, GitServiceError } from '../src/git/service';
import { isValidBranchName, WorktreeManager } from '../src/git/worktree-manager';

describe('WorktreeManager WSL paths, ref format and collisions', () => {
  test('WSL UNC repo: git gets the Linux target, existence is probed via UNC, result stays UNC', async () => {
    const calls: Array<readonly string[]> = [];
    const probed: string[] = [];
    const manager = new WorktreeManager({
      pathExists: (p) => {
        probed.push(p);
        return false;
      },
      execGit: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const res = await manager.createAndBindWorktree({
      repoPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\usagii',
      slug: 'wsl-branch',
    });
    const add = calls.find((c) => c.includes('add')) ?? [];
    expect(add).toContain('/home/dev/usagii-wsl-branch');
    expect(add.some((a) => a.includes('\\'))).toBe(false);
    expect(probed).toEqual(['\\\\wsl.localhost\\Ubuntu\\home\\dev\\usagii-wsl-branch']);
    expect(res.worktreePath).toBe('\\\\wsl.localhost\\Ubuntu\\home\\dev\\usagii-wsl-branch');
  });

  test('Linux repo path + distro: POSIX target, Linux result', async () => {
    const calls: Array<readonly string[]> = [];
    const manager = new WorktreeManager({
      pathExists: () => false,
      execGit: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const res = await manager.createAndBindWorktree({
      repoPath: '/home/dev/usagii/',
      distro: 'Ubuntu',
      slug: 'linux',
    });
    expect(res.worktreePath).toBe('/home/dev/usagii-linux');
    expect(calls[0]).toContain('/home/dev/usagii-linux');
  });

  test('validates branch refs and retries a branch collision with a fresh suffix', async () => {
    expect(isValidBranchName('usagii/fix')).toBe(true);
    for (const bad of [
      'usagii//x',
      '/x',
      'x/',
      'a..b',
      'a/.hidden',
      'a.lock',
      '-x',
      'a@{b',
      'a b',
    ]) {
      expect(isValidBranchName(bad)).toBe(false);
    }

    const adds: string[] = [];
    const manager = new WorktreeManager({
      pathExists: () => false,
      execGit: async (argv) => {
        if (argv.includes('add')) {
          adds.push(argv[argv.indexOf('-b') + 1] ?? '');
          return { exitCode: adds.length === 1 ? 128 : 0, stdout: '', stderr: '' };
        }
        if (argv.includes('show-ref')) return { exitCode: 0, stdout: '', stderr: '' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const res = await manager.createAndBindWorktree({
      repoPath: 'C:\\repo\\usagii',
      slug: 'dup',
      branchPrefix: '//team//',
    });
    expect(adds[0]).toBe('team/dup');
    expect(res.branch).toMatch(/^team\/dup-[0-9a-f]{4}$/);
  });
});

describe('WorktreeManager & GitService revert_hunk', () => {
  test('creates an isolated worktree branch and binds thread in one step (Windows & WSL)', async () => {
    const calls: Array<readonly string[]> = [];
    const bound: Array<{ path: string; branch: string }> = [];
    const manager = new WorktreeManager({
      pathExists: () => false,
      execGit: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const winRes = await manager.createAndBindWorktree({
      repoPath: 'C:\\repo\\usagii',
      slug: 'fix-hunk',
      bindThread: (worktreePath, branch) => {
        bound.push({ path: worktreePath, branch });
      },
    });

    expect(winRes.envKind).toBe('windows');
    expect(winRes.branch).toBe('usagii/fix-hunk');
    expect(winRes.worktreePath).toContain('usagii-fix-hunk');
    expect(bound).toEqual([{ path: winRes.worktreePath, branch: 'usagii/fix-hunk' }]);
    expect(calls[0]).toContain('worktree');
    expect(calls[0]).toContain('add');
    expect(calls[0]).toContain('usagii/fix-hunk');

    const wslRes = await manager.createAndBindWorktree({
      repoPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\usagii',
      slug: 'wsl-branch',
    });
    expect(wslRes.envKind).toBe('wsl');
    expect(wslRes.branch).toBe('usagii/wsl-branch');
    expect(calls[1]?.[0]).toBe('wsl.exe');
  });

  test('rolls back worktree and branch when bindThread throws after creation', async () => {
    const calls: Array<readonly string[]> = [];
    const manager = new WorktreeManager({
      pathExists: () => false,
      execGit: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const bindError = new Error('bind failed');
    await expect(
      manager.createAndBindWorktree({
        repoPath: 'C:\\repo\\usagii',
        slug: 'rollback-me',
        bindThread: () => {
          throw bindError;
        },
      }),
    ).rejects.toBe(bindError);

    const targetPath = 'C:\\repo\\usagii-rollback-me';
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain('add');
    expect(calls[0]).toContain('usagii/rollback-me');
    expect(calls[1]).toContain('remove');
    expect(calls[1]).toContain('--force');
    expect(calls[1]).toContain(targetPath);
    expect(calls[2]).toContain('branch');
    expect(calls[2]).toContain('-D');
    expect(calls[2]).toContain('usagii/rollback-me');
  });

  test('ignores rollback errors and still rethrows the original bindThread error', async () => {
    const calls: Array<readonly string[]> = [];
    const manager = new WorktreeManager({
      pathExists: () => false,
      execGit: async (argv) => {
        calls.push(argv);
        if (argv.includes('remove') || argv.includes('-D')) {
          throw new Error('rollback command failed');
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const bindError = new Error('bind failed');
    await expect(
      manager.createAndBindWorktree({
        repoPath: 'C:\\repo\\usagii',
        slug: 'rollback-throws',
        bindThread: () => {
          throw bindError;
        },
      }),
    ).rejects.toBe(bindError);
    expect(calls).toHaveLength(3);
  });

  test('rejects when destination worktree folder already exists', async () => {
    const manager = new WorktreeManager({
      pathExists: () => true,
      execGit: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    });
    await expect(
      manager.createAndBindWorktree({ repoPath: 'C:\\repo\\usagii', slug: 'existing' }),
    ).rejects.toThrow(GitServiceError);
  });

  test('GitService.applyHunk supports revert_hunk via git apply --reverse', async () => {
    const invocations: Array<{ argv: readonly string[]; stdin?: string }> = [];
    const git = new GitService({
      execGit: async (argv, options) => {
        invocations.push({ argv, stdin: options?.stdin });
        if (argv.includes('rev-parse')) {
          return { exitCode: 0, stdout: '0'.repeat(64), stderr: '' };
        }
        if (argv.includes('ls-files')) {
          return { exitCode: 0, stdout: 'src/app.ts\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const patch = '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n';
    const result = await git.applyHunk({
      repoPath: 'C:\\repo\\usagii',
      mode: 'revert_hunk',
      filePath: 'src/app.ts',
      hunkPatch: patch,
      expectedIndexVersion: '1111111111111111111111111111111111111111111111111111111111111111',
    });
    // indexVersion mismatch returns stale cleanly without applying
    expect(result.stale).toBe(true);
    expect(result.applied).toBe(false);

    const matchingVersion = await (
      git as unknown as { computeIndexVersion: (r: string) => Promise<string> }
    ).computeIndexVersion('C:\\repo\\usagii');
    const applied = await git.applyHunk({
      repoPath: 'C:\\repo\\usagii',
      mode: 'revert_hunk',
      filePath: 'src/app.ts',
      hunkPatch: patch,
      expectedIndexVersion: matchingVersion,
    });
    expect(applied.applied).toBe(true);
    expect(applied.stale).toBe(false);
    const applyCall = invocations.find((c) => c.argv.includes('apply'));
    expect(applyCall?.argv).toContain('--reverse');
    expect(applyCall?.argv).toContain('--unidiff-zero');
    expect(applyCall?.stdin).toBe(patch);
  });
});

describe('WorktreeManager.removeWorktree WSL paths and deleteBranch pre-validation', () => {
  test('WSL worktree removal keeps a literal backslash distinct from a separator', async () => {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) {
          return {
            exitCode: 0,
            stdout:
              'worktree /work/main\0HEAD a\0branch refs/heads/main\0\0worktree /work/team/feature\0HEAD b\0\0worktree /work/team\\feature\0HEAD c\0\0',
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'wsl', distro: 'Ubuntu', command: ['git', '-C', '/work/main'] }),
    });
    await manager.removeWorktree({
      repoPath: '/work/main',
      worktreePath: '/work/team\\feature',
      distro: 'Ubuntu',
    });
    const remove = calls.find((argv) => argv.includes('remove'));
    expect(remove?.at(-1)).toBe('/work/team\\feature');
  });

  function makeManager(
    showRefExit: number,
    listing = 'worktree C:/repo\0HEAD abc\0\0worktree C:/repo-feat\0HEAD def\0\0',
    markerFiles: Record<string, string> = {},
  ) {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) return { exitCode: 0, stdout: listing, stderr: '' };
        if (argv.includes('show-ref')) return { exitCode: showRefExit, stdout: '', stderr: '' };
        if (argv.includes('--git-path')) {
          const stdout = argv
            .flatMap((a, i) => (argv[i - 1] === '--git-path' ? [`C:/repo/.git/${a}`] : []))
            .join('\n');
          return { exitCode: 0, stdout, stderr: '' };
        }
        // `rev-parse` would DWIM-resolve a same-named tag: the preflight must not rely on it.
        if (argv.includes('rev-parse')) return { exitCode: 0, stdout: '', stderr: '' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'windows', command: ['git.exe', '-C', 'C:\\repo'] }),
      readTextFile: (p) => markerFiles[p] ?? null,
    });
    return { manager, calls };
  }

  test('an invalid branch name is rejected before any git call', async () => {
    const { manager, calls } = makeManager(0);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'bad..name',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls).toHaveLength(0);
  });

  test('a missing branch is rejected before `worktree remove`', async () => {
    const { manager, calls } = makeManager(1);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/gone',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
    expect(calls.some((argv) => argv.includes('-D'))).toBe(false);
  });

  test('a valid existing branch is verified, then the worktree removed, then the branch deleted', async () => {
    const { manager, calls } = makeManager(0);
    await manager.removeWorktree({
      repoPath: 'C:\\repo',
      worktreePath: 'C:\\repo-feat',
      deleteBranch: 'usagii/feat',
    });
    const steps = calls
      .filter((argv) => !argv.includes('--git-path'))
      .map((argv) => argv.slice(3).join(' '));
    expect(steps).toEqual([
      'worktree list --porcelain -z',
      'show-ref --verify --quiet refs/heads/usagii/feat',
      'worktree remove C:/repo-feat',
      'branch -D usagii/feat',
    ]);
  });

  test('a branch a detached worktree is rebasing is refused before `worktree remove`', async () => {
    const { manager, calls } = makeManager(
      0,
      'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree C:/repo-feat\0HEAD def\0\0worktree C:/repo-rb\0HEAD 123\0detached\0\0',
      { 'C:/repo/.git/rebase-merge/head-name': 'refs/heads/usagii/feat\n' },
    );
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('ownership that cannot be established (failed probe) refuses the combined removal', async () => {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) {
          return {
            exitCode: 0,
            stdout:
              'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree C:/repo-feat\0HEAD def\0\0worktree C:/repo-rb\0HEAD 123\0detached\0\0',
            stderr: '',
          };
        }
        if (argv.includes('--git-path')) return { exitCode: 128, stdout: '', stderr: 'fatal' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'windows', command: ['git.exe', '-C', 'C:\\repo'] }),
      readTextFile: () => null,
    });
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('a tag-only name (no exact local branch ref) is rejected before `worktree remove`', async () => {
    const { manager, calls } = makeManager(1);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'v1.0',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('rev-parse'))).toBe(false);
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('a branch checked out in another worktree is rejected before `worktree remove`', async () => {
    const listing =
      'worktree C:/repo\0HEAD abc\0branch refs/heads/usagii/feat\0\0' +
      'worktree C:/repo-feat\0HEAD def\0branch refs/heads/other\0\0';
    const { manager, calls } = makeManager(0, listing);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);

    // Checked out only in the worktree being removed: allowed.
    const own =
      'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0' +
      'worktree C:/repo-feat\0HEAD def\0branch refs/heads/usagii/feat\0\0';
    const ok = makeManager(0, own);
    await ok.manager.removeWorktree({
      repoPath: 'C:\\repo',
      worktreePath: 'C:\\repo-feat',
      deleteBranch: 'usagii/feat',
    });
    expect(ok.calls.some((argv) => argv.includes('-D'))).toBe(true);
  });
});
