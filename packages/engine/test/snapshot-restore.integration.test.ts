import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAX_SNAPSHOT_FILE_BYTES } from '../src/checkpoints/snapshot-capture';
import type { CheckpointRecord } from '../src/db/checkpoint-store';
import { checkpointChainRef } from '../src/git/checkpoint-manager';
import type { GitExecFn } from '../src/git/service';
import { runIsolatedGit } from './helpers/isolated-git';
import {
  checkpoints,
  git,
  indexBytes,
  repoWith,
  T1,
  T2,
  T3,
  THREAD,
  temps,
  text,
} from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

const CHAIN = checkpointChainRef(THREAD) as string;
const treePaths = (repo: string, cp: CheckpointRecord | null): string[] =>
  git(repo, 'ls-tree', '-r', '-z', '--name-only', cp?.treeOid ?? '')
    .split('\0')
    .filter(Boolean);

describe('capture', () => {
  test('tracked edits, staged edits and untracked files are in one tree; what was staged is kept beside it', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n', 'b.txt': 'b0\n', 'gone.txt': 'g0\n' });
    writeFileSync(join(repo, 'b.txt'), 'staged\n');
    git(repo, 'add', 'b.txt');
    writeFileSync(join(repo, 'b.txt'), 'staged then edited\n');
    writeFileSync(join(repo, 'new.txt'), 'untracked\n');
    unlinkSync(join(repo, 'gone.txt'));
    const before = indexBytes(repo);
    const { manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(treePaths(repo, cp)).toEqual(['a.txt', 'b.txt', 'new.txt']);
    expect(git(repo, 'show', `${cp?.treeOid}:b.txt`)).toBe('staged then edited\n');
    expect(git(repo, 'show', `${cp?.indexTreeOid}:b.txt`)).toBe('staged\n');
    expect(indexBytes(repo).equals(before)).toBe(true);
    expect(git(repo, 'log', '-1', '--format=%an <%ae>|%s', cp?.treeOid ?? '').trim()).toBe(
      `Usagii <checkpoints@usagii.invalid>|usagii checkpoint ${THREAD} ${T1}`,
    );
  });

  test('every snapshot of a thread hangs on one ref, and all of them survive gc', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const { manager } = checkpoints();
    const taken: CheckpointRecord[] = [];
    for (const turnId of [T1, T2, T3]) {
      writeFileSync(join(repo, 'a.txt'), `before ${turnId}\n`);
      const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId, worktreeRoot: repo });
      taken.push(cp as CheckpointRecord);
    }
    expect(git(repo, 'for-each-ref', '--format=%(refname)', 'refs/usagii-checkpoints/')).toBe(
      `${CHAIN}\n`,
    );
    git(repo, 'gc', '-q', '--prune=now');
    expect(taken.map((cp) => git(repo, 'show', `${cp.treeOid}:a.txt`))).toEqual(
      [T1, T2, T3].map((turnId) => `before ${turnId}\n`),
    );
    expect(git(repo, 'branch', '--list').trim()).toBe('* main');
    expect(git(repo, 'stash', 'list')).toBe('');
  });

  test('a repository without a commit is captured and restored', async () => {
    const repo = repoWith({}, { commit: false });
    writeFileSync(join(repo, 'staged.txt'), 's0\n');
    git(repo, 'add', 'staged.txt');
    writeFileSync(join(repo, 'loose.txt'), 'l0\n');
    const before = indexBytes(repo);
    const { manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect([cp?.kind, cp?.headOid]).toEqual(['git', null]);
    writeFileSync(join(repo, 'staged.txt'), 'agent\n');
    rmSync(join(repo, 'loose.txt'));
    writeFileSync(join(repo, 'made.txt'), 'agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect([text(repo, 'staged.txt'), text(repo, 'loose.txt')]).toEqual(['s0\n', 'l0\n']);
    expect(existsSync(join(repo, 'made.txt'))).toBe(false);
    expect(indexBytes(repo).equals(before)).toBe(true);
  });

  test('in the middle of a merge conflict the files are captured and the conflict stays', async () => {
    const repo = repoWith({ 'a.txt': 'base\n' });
    git(repo, 'checkout', '-q', '-b', 'other');
    writeFileSync(join(repo, 'a.txt'), 'theirs\n');
    git(repo, 'commit', '--no-gpg-sign', '-qam', 'theirs');
    git(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'a.txt'), 'ours\n');
    git(repo, 'commit', '--no-gpg-sign', '-qam', 'ours');
    expect(() => git(repo, 'merge', '-q', 'other')).toThrow();
    const conflicted = text(repo, 'a.txt');
    const before = indexBytes(repo);
    const { manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect([cp?.kind, cp?.indexTreeOid]).toEqual(['git', null]);
    writeFileSync(join(repo, 'a.txt'), 'resolved by the agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'a.txt')).toBe(conflicted);
    expect(indexBytes(repo).equals(before)).toBe(true);
    expect(git(repo, 'ls-files', '-u').trim().split('\n')).toHaveLength(3);
  });

  test('the limits skip files one by one, shallow files first, and a rewind keeps what was skipped', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    mkdirSync(join(repo, 'deep', 'er'), { recursive: true });
    for (const name of ['1', '2', '3']) writeFileSync(join(repo, 'deep', 'er', name), 'x');
    writeFileSync(join(repo, 'note.txt'), 'note\n');
    const { store, manager } = checkpoints({ limits: { maxFiles: 2 } });
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(treePaths(repo, cp)).toEqual(['a.txt', 'deep/er/1', 'note.txt']);
    const checkpointId = cp?.checkpointId ?? '';
    expect(store.getCheckpointSkippedPaths({ checkpointId })).toEqual([
      { path: 'deep/er/2', reason: 'file_limit' },
      { path: 'deep/er/3', reason: 'file_limit' },
    ]);
    rmSync(join(repo, 'note.txt'));
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'note.txt')).toBe('note\n');
    expect(text(repo, 'deep/er/3')).toBe('x');
  });

  test('an edit of the same length, made in the second Git wrote its index, is captured', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    await Bun.sleep(1_005 - (Date.now() % 1_000));
    writeFileSync(join(repo, 'a.txt'), 'a1\n');
    git(repo, 'add', 'a.txt');
    writeFileSync(join(repo, 'a.txt'), 'a2\n');
    await Bun.sleep(1_005 - (Date.now() % 1_000));
    const { manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(git(repo, 'show', `${cp?.treeOid}:a.txt`)).toBe('a2\n');
  });

  test('a path that is not a plain id gets no ref', () => {
    for (const id of ['', '../heads/main', 'a b', 'a/b', 'x'.repeat(129), '-é']) {
      expect(checkpointChainRef(id)).toBeNull();
    }
  });
});

describe('rewind', () => {
  test('files changed by a shell come back: edited, deleted, moved and created ones', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n', 'b.txt': 'b0\n', 'dir/c.txt': 'c0\n' });
    writeFileSync(join(repo, 'loose.txt'), 'l0\n');
    git(repo, 'add', 'a.txt');
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    const staged = indexBytes(repo);
    rmSync(join(repo, 'a.txt'));
    renameSync(join(repo, 'dir', 'c.txt'), join(repo, 'moved.txt'));
    rmSync(join(repo, 'dir'), { recursive: true });
    writeFileSync(join(repo, 'loose.txt'), 'agent\n');
    mkdirSync(join(repo, 'out', 'deep'), { recursive: true });
    writeFileSync(join(repo, 'out', 'deep', 'made.txt'), 'agent\n');

    const result = await manager.rewindToTurn(THREAD, T1);
    expect(result).toMatchObject({
      rewound: true,
      restoredFiles: ['a.txt', 'dir/c.txt', 'loose.txt'],
      removedFiles: ['moved.txt', 'out/deep/made.txt'],
      preservedFiles: {},
    });
    expect([text(repo, 'a.txt'), text(repo, 'dir/c.txt'), text(repo, 'loose.txt')]).toEqual([
      'a0\n',
      'c0\n',
      'l0\n',
    ]);
    expect(existsSync(join(repo, 'out'))).toBe(false);
    expect(indexBytes(repo).equals(staged)).toBe(true);
  });

  test('a skipped large file is neither deleted nor changed', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const large = Buffer.alloc(MAX_SNAPSHOT_FILE_BYTES + 1, 7);
    writeFileSync(join(repo, 'large.bin'), large);
    const { store, manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(store.getCheckpointSkippedPaths({ checkpointId: cp?.checkpointId ?? '' })).toEqual([
      { path: 'large.bin', reason: 'file_too_large' },
    ]);
    // Cut down during the turn, it is small enough to be captured now, and still not ours to delete.
    writeFileSync(join(repo, 'large.bin'), 'small now\n');
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    const result = await manager.rewindToTurn(THREAD, T1);
    expect(result.preservedFiles).toEqual({ 'large.bin': 'not_in_snapshot' });
    expect(text(repo, 'large.bin')).toBe('small now\n');
    expect(text(repo, 'a.txt')).toBe('a0\n');
  });

  test('ignored files stay, also when the turn drops the rule that ignored them', async () => {
    const repo = repoWith({ '.gitignore': '.env\nbuild/\n', 'a.txt': 'a0\n' });
    writeFileSync(join(repo, '.env'), 'KEY=1\n');
    mkdirSync(join(repo, 'build'));
    writeFileSync(join(repo, 'build', 'out.js'), 'built\n');
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, '.gitignore'), '');
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    const result = await manager.rewindToTurn(THREAD, T1);
    expect(result.rewound).toBe(true);
    expect([text(repo, '.env'), text(repo, 'build/out.js')]).toEqual(['KEY=1\n', 'built\n']);
    expect(text(repo, '.gitignore')).toBe('.env\nbuild/\n');
  });

  test("the user's own ignore file counts", async () => {
    const home = temps.make('usagii-home-');
    writeFileSync(join(home, 'ignore'), 'secret.txt\n');
    writeFileSync(
      join(home, 'config'),
      `[core]\n\texcludesFile = ${join(home, 'ignore').replaceAll('\\', '/')}\n`,
    );
    const repo = repoWith({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'secret.txt'), 'secret\n');
    const withUserConfig: GitExecFn = async (argv, options = {}) => {
      const res = Bun.spawnSync([...argv], {
        env: { ...process.env, GIT_CONFIG_GLOBAL: join(home, 'config'), ...options.env },
        ...(options.stdin === undefined ? {} : { stdin: Buffer.from(options.stdin) }),
      });
      return {
        exitCode: res.exitCode ?? -1,
        stdout: String(res.stdout),
        stderr: String(res.stderr),
      };
    };
    const { store, manager } = checkpoints({ execGit: withUserConfig });
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(treePaths(repo, cp)).toEqual(['a.txt']);
    expect(store.getCheckpointIgnoredPaths({ checkpointId: cp?.checkpointId ?? '' })).toEqual([
      'secret.txt',
    ]);
  });

  test('binary bytes, the executable bit, links and odd names survive', async () => {
    const repo = repoWith({ 'run.sh': '#!/bin/sh\n' });
    const bytes = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 31) % 256));
    writeFileSync(join(repo, 'data.bin'), bytes);
    chmodSync(join(repo, 'run.sh'), 0o755);
    symlinkSync('run.sh', join(repo, 'link'));
    const odd = 'sp ace "quote" ünï.txt';
    if (process.platform !== 'win32') writeFileSync(join(repo, odd), 'odd\n');
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    for (const name of ['data.bin', 'run.sh', 'link', odd])
      rmSync(join(repo, name), { force: true });
    writeFileSync(join(repo, 'link'), 'a file now\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(readFileSync(join(repo, 'data.bin')).equals(bytes)).toBe(true);
    expect(readlinkSync(join(repo, 'link'))).toBe('run.sh');
    if (process.platform !== 'win32') {
      expect(statSync(join(repo, 'run.sh')).mode & 0o111).not.toBe(0);
      expect(text(repo, odd)).toBe('odd\n');
    }
  });

  test('Windows line endings of a file Git stores with Unix ones come back', async () => {
    const repo = repoWith({ 'a.txt': 'one\r\ntwo\r\n' }, { disableAutocrlf: false, commit: false });
    git(repo, 'config', 'core.autocrlf', 'true');
    git(repo, 'add', '.');
    git(repo, 'commit', '--no-gpg-sign', '-qm', 'crlf');
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('one\ntwo\n');
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, 'a.txt'), 'agent\r\n');
    await manager.rewindToTurn(THREAD, T1);
    expect(text(repo, 'a.txt')).toBe('one\r\ntwo\r\n');
  });

  test('a file behind a filter comes back as its real bytes, never as the pointer', async () => {
    const repo = repoWith({ '.gitattributes': '*.psd filter=big\n' });
    git(repo, 'config', 'filter.big.clean', "sh -c 'cat >/dev/null; echo pointer'");
    git(repo, 'config', 'filter.big.smudge', 'cat');
    git(repo, 'config', 'filter.big.required', 'true');
    writeFileSync(join(repo, 'art.psd'), 'real picture\n');
    writeFileSync(join(repo, 'huge.psd'), Buffer.alloc(MAX_SNAPSHOT_FILE_BYTES + 1, 1));
    git(repo, 'add', '.');
    git(repo, 'commit', '--no-gpg-sign', '-qm', 'art');
    expect(git(repo, 'show', 'HEAD:art.psd')).toBe('pointer\n');
    const { store, manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(store.getCheckpointSkippedPaths({ checkpointId: cp?.checkpointId ?? '' })).toEqual([
      { path: 'huge.psd', reason: 'file_too_large' },
    ]);
    rmSync(join(repo, 'art.psd'));
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'art.psd')).toBe('real picture\n');
    expect(lstatSync(join(repo, 'huge.psd')).size).toBe(MAX_SNAPSHOT_FILE_BYTES + 1);
  });

  test('a checkpoint of an older version is still restored', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    writeFileSync(join(repo, 'loose.txt'), 'l0\n');
    const stash = git(repo, 'stash', 'create').trim();
    const gitRef = `refs/usagii-checkpoints/${THREAD}/${T1}`;
    git(repo, 'update-ref', gitRef, stash);
    const { store, manager } = checkpoints();
    const content = new TextEncoder().encode('l0\n');
    store.insertCheckpoint({
      checkpointId: 'old',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      kind: 'git',
      gitRef,
      treeOid: stash,
      headOid: git(repo, 'rev-parse', 'HEAD').trim(),
      untrackedComplete: true,
      blobs: [{ relPath: 'loose.txt', source: 'untracked', existed: true, sha256: null, content }],
      ignoredPaths: [],
    });
    // A new snapshot of the same thread lives beside the old per-turn ref.
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    rmSync(join(repo, 'loose.txt'));
    writeFileSync(join(repo, 'made.txt'), 'agent\n');
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T2, worktreeRoot: repo });
    const result = await manager.rewindToTurn(THREAD, T1);
    expect(result.rewoundTurnIds).toEqual([T1, T2]);
    expect([text(repo, 'a.txt'), text(repo, 'loose.txt')]).toEqual(['dirty\n', 'l0\n']);
    expect(existsSync(join(repo, 'made.txt'))).toBe(false);
    expect((await manager.undoRewind(THREAD)).rewound).toBe(true);
    expect([text(repo, 'a.txt'), text(repo, 'made.txt')]).toEqual(['agent\n', 'agent\n']);
    await manager.deleteThreadSnapshots(THREAD);
    expect(git(repo, 'for-each-ref', 'refs/usagii-checkpoints/')).toBe('');
  });
});

describe('undo', () => {
  test('brings back every change a rewind made, ignored files included, and can be rewound again', async () => {
    const repo = repoWith({ '.gitignore': '*.log\n', 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'run.log'), 'log v0\n');
    const { manager } = checkpoints();
    const base = { threadId: THREAD, turnId: T1, worktreeRoot: repo };
    await manager.capturePreEdit({ ...base, filePath: join(repo, 'run.log') });
    await manager.capturePreEdit({ ...base, filePath: join(repo, 'new.log') });
    writeFileSync(join(repo, 'run.log'), 'log v1\n');
    writeFileSync(join(repo, 'new.log'), 'new\n');
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    writeFileSync(join(repo, 'made.txt'), 'made\n');

    const rewound = await manager.rewindToTurn(THREAD, T1);
    expect(rewound.rewound).toBe(true);
    expect([text(repo, 'run.log'), text(repo, 'a.txt')]).toEqual(['log v0\n', 'a0\n']);
    expect(existsSync(join(repo, 'new.log'))).toBe(false);

    expect((await manager.undoRewind(THREAD)).rewound).toBe(true);
    expect([text(repo, 'run.log'), text(repo, 'a.txt')]).toEqual(['log v1\n', 'agent\n']);
    expect([text(repo, 'new.log'), text(repo, 'made.txt')]).toEqual(['new\n', 'made\n']);
    expect((await manager.undoRewind(THREAD)).refusal).toBe('nothing_to_undo');

    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'a.txt')).toBe('a0\n');
  });

  test('works without Git', async () => {
    const root = temps.make('usagii-plain-');
    writeFileSync(join(root, 'a.txt'), 'a0\n');
    const { manager } = checkpoints();
    const base = { threadId: THREAD, turnId: T1, worktreeRoot: root };
    for (const name of ['a.txt', 'b.txt']) {
      await manager.capturePreEdit({ ...base, filePath: join(root, name) });
      writeFileSync(join(root, name), 'agent\n');
    }
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect([text(root, 'a.txt'), existsSync(join(root, 'b.txt'))]).toEqual(['a0\n', false]);
    expect((await manager.undoRewind(THREAD)).rewound).toBe(true);
    expect([text(root, 'a.txt'), text(root, 'b.txt')]).toEqual(['agent\n', 'agent\n']);
    expect(existsSync(join(root, '.usagii'))).toBe(false);
  });

  test('ends when the next turn starts in that folder', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const { store, manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    await manager.rewindToTurn(THREAD, T1);
    await manager.endUndoWindow(THREAD, (root) => root !== repo);
    expect(await manager.getUndoableRewind(THREAD)).not.toBeNull();
    await manager.endUndoWindow(THREAD, (root) => root === repo);
    expect(await manager.getUndoableRewind(THREAD)).toBeNull();
    expect((await manager.undoRewind(THREAD)).refusal).toBe('nothing_to_undo');
    expect(store.getUnfinishedUndo({ threadId: THREAD })).toBeNull();
  });

  test('a rewind refused before it wrote anything leaves nothing to undo', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const { store, manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    rmSync(join(repo, 'a.txt'));
    mkdirSync(join(repo, 'a.txt', 'empty'), { recursive: true });
    const refused = await manager.rewindToTurn(THREAD, T1);
    expect(refused.refusal).toBe('untracked_conflict');
    expect(store.getUnfinishedUndo({ threadId: THREAD })).toBeNull();
    expect(await manager.getUndoableRewind(THREAD)).toBeNull();
  });
});

describe('deleting a thread', () => {
  test('removes its ref and rows, and retries a checkout that could not be reached', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    let offline = true;
    const flaky: GitExecFn = async (argv, options) => {
      const deleting = argv.includes('update-ref') && argv.includes('-d');
      if (offline && deleting) return { exitCode: 128, stdout: '', stderr: 'locked' };
      const res = Bun.spawnSync([...argv], {
        env: { ...process.env, ...options?.env },
        ...(options?.stdin === undefined ? {} : { stdin: Buffer.from(options.stdin) }),
      });
      return {
        exitCode: res.exitCode ?? -1,
        stdout: String(res.stdout),
        stderr: String(res.stderr),
      };
    };
    const { db, store, manager } = checkpoints({ execGit: flaky });
    db.run(
      `INSERT INTO thread (thread_id, owner_id, title, revision, updated_at, project, deleted_at)
       VALUES (?1, 'o', 't', 1, 1, 'default', 5)`,
      [THREAD],
    );
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    await manager.deleteThreadSnapshots(THREAD);
    expect(store.listDeletedThreadsWithCheckpoints()).toEqual([THREAD]);
    expect(runIsolatedGit(repo, 'for-each-ref', '--format=%(refname)', CHAIN).trim()).toBe(CHAIN);

    offline = false;
    await manager.cleanUpDeletedThreads();
    expect(store.listThreadSnapshots({ threadId: THREAD })).toEqual([]);
    expect(runIsolatedGit(repo, 'for-each-ref', CHAIN)).toBe('');
  });
});
