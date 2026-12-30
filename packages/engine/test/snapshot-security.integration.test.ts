import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  configEnv,
  parseConfigList,
  SNAPSHOT_TEMP_MAX_AGE_MS,
  sweepSnapshotTempDirs,
} from '../src/checkpoints/hardened-git';
import type { GitExecFn } from '../src/git/service';
import { FILTERED, hostileRepo, posixPath } from './helpers/hostile-repo';
import { isolatedNativeGitExec } from './helpers/isolated-git';
import { checkpoints, git, repoWith, T1, T2, THREAD, temps, text } from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

describe('snapshots of a hostile repository', () => {
  test('the hostile settings do run programs under plain Git (the test would notice)', () => {
    const { repo, ran } = hostileRepo();
    for (const file of FILTERED) writeFileSync(join(repo, file), `${file} changed on disk\n`);
    try {
      git(repo, 'add', '-A');
    } catch {
      // The process filter does not speak the protocol, so Git gives up after starting it.
    }
    expect(ran()).toContain('fsmonitor');
    expect(ran().some((name) => name.startsWith('evil-'))).toBe(true);
  });

  test('capture, rewind, undo, discard and thread clean-up run none of them', async () => {
    const { repo, ran } = hostileRepo();
    const { manager } = checkpoints();
    for (const file of FILTERED) writeFileSync(join(repo, file), `${file} before the turn\n`);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(ran()).toEqual([]);

    for (const file of [...FILTERED, 'plain.txt']) writeFileSync(join(repo, file), 'agent\n');
    writeFileSync(join(repo, 'new.bin'), 'agent\n');
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T2, worktreeRoot: repo });
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    for (const file of FILTERED) expect(text(repo, file)).toBe(`${file} before the turn\n`);
    expect(text(repo, 'plain.txt')).toBe('plain\n');
    expect(existsSync(join(repo, 'new.bin'))).toBe(false);

    expect((await manager.undoRewind(THREAD)).rewound).toBe(true);
    for (const file of FILTERED) expect(text(repo, file)).toBe('agent\n');
    await manager.deleteThreadSnapshots(THREAD);
    expect(ran()).toEqual([]);
  });

  test("a submodule's own filter never runs, and the submodule is left alone", async () => {
    const markers = posixPath(temps.make('usagii-markers-'));
    const inner = repoWith({ 'inner.bin': 'inner v0\n', '.gitattributes': '*.bin filter=sub\n' });
    const repo = repoWith({ 'a.txt': 'a0\n' });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
    git(repo, 'commit', '--no-gpg-sign', '-qm', 'submodule');
    const sub = join(repo, 'sub');
    git(sub, 'config', 'filter.sub.clean', `touch '${markers}/sub-clean'; cat`);
    writeFileSync(join(sub, 'inner.bin'), 'inner v1\n');

    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    writeFileSync(join(sub, 'inner.bin'), 'agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'a.txt')).toBe('a0\n');
    expect(text(sub, 'inner.bin')).toBe('agent\n');
    expect(readdirSync(markers)).toEqual([]);
  });

  test('a runner that drops the environment never reaches the real index', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const before = readFileSync(join(repo, '.git', 'index'));
    const dropsEnv: GitExecFn = (argv, options = {}) => {
      const { env: _, ...rest } = options;
      return isolatedNativeGitExec(argv, rest);
    };
    const { manager } = checkpoints({ execGit: dropsEnv });
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('blobs');
    expect(readFileSync(join(repo, '.git', 'index')).equals(before)).toBe(true);
  });

  test('an old Git that ignores the overrides never leaves a pointer in a file', async () => {
    const repo = repoWith({ '.gitattributes': '*.psd filter=big\n' });
    git(repo, 'config', 'filter.big.clean', "sh -c 'cat >/dev/null; echo pointer'");
    git(repo, 'config', 'filter.big.smudge', 'cat');
    writeFileSync(join(repo, 'art.psd'), 'real bytes\n');
    const oldGit: GitExecFn = (argv, options = {}) => {
      const env = Object.entries(options.env ?? {}).filter(
        ([name]) => !/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(name),
      );
      return isolatedNativeGitExec(argv, { ...options, env: Object.fromEntries(env) });
    };
    const { manager } = checkpoints({ execGit: oldGit });
    const base = { threadId: THREAD, turnId: T1, worktreeRoot: repo };
    const cp = await manager.ensureCheckpoint(base);
    expect(cp?.kind).toBe('blobs');
    await manager.capturePreEdit({ ...base, filePath: join(repo, 'art.psd') });
    writeFileSync(join(repo, 'art.psd'), 'agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'art.psd')).toBe('real bytes\n');
  });
});

describe('links and Git folders', () => {
  test('an untracked link that leaves the worktree is skipped and never followed', async () => {
    const outside = temps.make('usagii-outside-');
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    const repo = repoWith({ 'a.txt': 'a0\n' });
    symlinkSync(join(outside, 'secret.txt'), join(repo, 'escape'));
    const { store, manager } = checkpoints();
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    const checkpointId = cp?.checkpointId ?? '';
    expect(store.getCheckpointSkippedPaths({ checkpointId })).toEqual([
      { path: 'escape', reason: 'symlink_escape' },
    ]);
    expect(git(repo, 'ls-tree', '-r', '--name-only', cp?.treeOid ?? '')).toBe('a.txt\n');
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(outside, 'secret.txt')).toBe('secret\n');
    expect(existsSync(join(repo, 'escape'))).toBe(true);
  });

  test('a tracked link that leaves the worktree is not recreated', async () => {
    const outside = temps.make('usagii-outside-');
    const repo = repoWith({ 'a.txt': 'a0\n' });
    symlinkSync(outside, join(repo, 'escape'));
    git(repo, 'add', 'escape');
    git(repo, 'commit', '--no-gpg-sign', '-qm', 'link');
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    rmSync(join(repo, 'escape'));
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    const result = await manager.rewindToTurn(THREAD, T1);
    expect(result.preservedFiles).toEqual({ escape: 'symlink_escape' });
    expect(existsSync(join(repo, 'escape'))).toBe(false);
    expect(text(repo, 'a.txt')).toBe('a0\n');
  });

  test('a folder replaced by a link out of the worktree is never written through', async () => {
    const outside = temps.make('usagii-outside-');
    const repo = repoWith({ 'dir/file.txt': 'v0\n' });
    const { manager } = checkpoints();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    rmSync(join(repo, 'dir'), { recursive: true });
    symlinkSync(outside, join(repo, 'dir'));
    await manager.rewindToTurn(THREAD, T1);
    expect(readdirSync(outside)).toEqual([]);
  });

  test('a nested repository is skipped and survives a rewind', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const { store, manager } = checkpoints();
    mkdirSync(join(repo, 'nested'));
    git(join(repo, 'nested'), 'init', '-q');
    writeFileSync(join(repo, 'nested', 'n.txt'), 'nested\n');
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(store.getCheckpointSkippedPaths({ checkpointId: cp?.checkpointId ?? '' })).toEqual([
      { path: 'nested/', reason: 'nested_repository' },
    ]);
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    expect((await manager.rewindToTurn(THREAD, T1)).rewound).toBe(true);
    expect(text(repo, 'nested/n.txt')).toBe('nested\n');
  });
});

describe('temporary index folders', () => {
  test('nothing is left behind, and only old folders of ours are swept', async () => {
    const tempRoot = temps.make('usagii-temproot-');
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const { manager } = checkpoints({ tempRoot });
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, 'a.txt'), 'agent\n');
    await manager.rewindToTurn(THREAD, T1);
    expect(readdirSync(tempRoot)).toEqual([]);

    const old = 'usagii-idx-11111111-1111-4111-8111-111111111111';
    const fresh = 'usagii-idx-22222222-2222-4222-8222-222222222222';
    const names = [old, fresh, 'usagii-idx-notes', 'other'];
    const past = new Date(Date.now() - SNAPSHOT_TEMP_MAX_AGE_MS - 60_000);
    for (const name of names) {
      mkdirSync(join(tempRoot, name));
      if (name !== fresh) utimesSync(join(tempRoot, name), past, past);
    }
    expect(sweepSnapshotTempDirs(tempRoot)).toBe(1);
    expect(readdirSync(tempRoot).sort()).toEqual([fresh, 'usagii-idx-notes', 'other'].sort());
  });
});

describe('config parsing', () => {
  test('values keep their newlines, a later value wins and a bare key is true', () => {
    const parsed = parseConfigList('a.b\none\0a.b\ntwo\nlines\0core.bare\0');
    expect([...parsed]).toEqual([
      ['a.b', 'two\nlines'],
      ['core.bare', 'true'],
    ]);
  });

  test('a key with = travels whole', () => {
    expect(configEnv([['filter.a=b.clean', '']])).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'filter.a=b.clean',
      GIT_CONFIG_VALUE_0: '',
    });
  });
});
