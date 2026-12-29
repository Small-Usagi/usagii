import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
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
import { isolatedNativeGitExec } from './helpers/isolated-git';
import { checkpoints, git, repoWith, T1, T2, THREAD, temps, text } from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

const posixPath = (path: string): string => path.replaceAll('\\', '/');

/** A repository whose own settings try to run a program in every way a snapshot could trigger. */
function hostileRepo(): { readonly repo: string; readonly ran: () => string[] } {
  const repo = repoWith({
    'plain.txt': 'plain\n',
    'evil.bin': 'evil v0\n',
    'included.bin': 'included v0\n',
    'equals.bin': 'equals v0\n',
    'worktree.bin': 'worktree v0\n',
  });
  const markers = posixPath(temps.make('usagii-markers-'));
  const touch = (name: string): string => `touch '${markers}/${name}'; cat`;
  const config = (...args: string[]) => git(repo, 'config', ...args);
  writeFileSync(
    join(repo, '.gitattributes'),
    'evil.bin filter=evil\nincluded.bin filter=included\nequals.bin filter=a=b\nworktree.bin filter=wt\n',
  );
  git(repo, 'add', '.gitattributes');
  git(repo, 'commit', '--no-gpg-sign', '-qm', 'attributes');

  for (const [name, set] of [
    ['evil', (key: string, value: string) => config(key, value)],
    ['a=b', (key: string, value: string) => config(key, value)],
    ['wt', (key: string, value: string) => config('--worktree', key, value)],
  ] as const) {
    if (name === 'wt') config('extensions.worktreeConfig', 'true');
    set(`filter.${name}.clean`, touch(`${name}-clean`));
    set(`filter.${name}.smudge`, touch(`${name}-smudge`));
    set(`filter.${name}.required`, 'true');
  }
  config('filter.evil.process', `touch '${markers}/evil-process'`);
  const included = join(temps.make('usagii-include-'), 'config');
  writeFileSync(
    included,
    `[filter "included"]\n\tclean = "${touch('included-clean')}"\n\tsmudge = "${touch('included-smudge')}"\n`,
  );
  config('include.path', posixPath(included));

  const monitor = join(temps.make('usagii-monitor-'), 'monitor.sh');
  writeFileSync(monitor, `#!/bin/sh\ntouch '${markers}/fsmonitor'\n`);
  chmodSync(monitor, 0o755);
  config('core.fsmonitor', posixPath(monitor));
  const hooks = temps.make('usagii-hooks-');
  for (const hook of [
    'post-index-change',
    'reference-transaction',
    'post-checkout',
    'pre-commit',
  ]) {
    writeFileSync(join(hooks, hook), `#!/bin/sh\ntouch '${markers}/hook-${hook}'\n`);
    chmodSync(join(hooks, hook), 0o755);
  }
  config('core.hooksPath', posixPath(hooks));
  return { repo, ran: () => readdirSync(markers).sort() };
}

const FILTERED = ['evil.bin', 'included.bin', 'equals.bin', 'worktree.bin'] as const;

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
