import { describe, expect, test } from 'bun:test';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { allSettledOrThrow, type HardenedGit } from '../src/checkpoints/hardened-git';
import {
  boundSkipped,
  captureWorktreeTree,
  MAX_SKIPPED_ENTRIES,
  type SkippedPath,
  symlinkStaysInside,
} from '../src/checkpoints/snapshot-capture';
import { parseRawDiff } from '../src/checkpoints/snapshot-restore';
import { KeyedMutex } from '../src/checkpoints/worktree-mutex';
import { createTempDirTracker } from './helpers/temp-dir';

describe('KeyedMutex', () => {
  test('one key runs in order, another key does not wait, a failure does not block', async () => {
    const mutex = new KeyedMutex();
    const log: string[] = [];
    const gate = Promise.withResolvers<void>();
    const first = mutex.run('a', async () => {
      await gate.promise;
      log.push('a1');
      throw new Error('boom');
    });
    const second = mutex.run('a', async () => void log.push('a2'));
    await mutex.run('b', async () => void log.push('b1'));
    expect(log).toEqual(['b1']);
    gate.resolve();
    await expect(first).rejects.toThrow('boom');
    await second;
    expect(log).toEqual(['b1', 'a1', 'a2']);
  });
});

describe('boundSkipped', () => {
  test('a long listing is recorded by folder, and other entries keep their own line', () => {
    const many: SkippedPath[] = Array.from({ length: MAX_SKIPPED_ENTRIES + 1 }, (_, i) => ({
      path: `deps/pkg${i % 3}/file${i}`,
      reason: 'file_limit',
    }));
    const bounded = boundSkipped([...many, { path: 'large.bin', reason: 'file_too_large' }]);
    expect(bounded.map((s) => s.path)).toEqual([
      'deps/pkg0/',
      'deps/pkg1/',
      'deps/pkg2/',
      'large.bin',
    ]);
  });
});

describe('allSettledOrThrow', () => {
  test('a failure is reported only after the commands beside it have ended', async () => {
    let ended = false;
    const slow = Bun.sleep(20).then(() => {
      ended = true;
    });
    const failed = Promise.reject(new Error('git failed'));
    await expect(allSettledOrThrow([failed, slow])).rejects.toThrow('git failed');
    expect(ended).toBe(true);
  });
});

describe('symlinkStaysInside', () => {
  test('judges the target where it really points', () => {
    const temps = createTempDirTracker({ realpath: 'native' });
    const root = temps.make('usagii-links-');
    mkdirSync(join(root, 'in'));
    symlinkSync(temps.make('usagii-outside-'), join(root, 'out'));
    const at = join(root, 'in', 'link');
    expect(symlinkStaysInside(root, at, '../a.txt')).toBe(true);
    expect(symlinkStaysInside(root, at, 'missing')).toBe(true);
    for (const target of ['../../x', '/etc/passwd', 'C:\\x', '\\\\srv\\x', '../out', '']) {
      expect(symlinkStaysInside(root, at, target)).toBe(false);
    }
    temps.cleanup();
  });
});

describe('parseRawDiff', () => {
  test('reads added, deleted, changed and retyped entries and sets submodules apart', () => {
    const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
    const raw = [
      `:000000 100644 ${'0'.repeat(40)} ${b} A`,
      'back.txt',
      `:100755 000000 ${a} ${'0'.repeat(40)} D`,
      'made.sh',
      `:100644 120000 ${a} ${b} T`,
      'link',
      `:160000 160000 ${a} ${b} M`,
      'sub',
      '',
    ].join('\0');
    expect(parseRawDiff(raw)).toEqual({
      changes: [
        { path: 'back.txt', action: 'write', mode: '100644', oid: b, absentNow: true },
        {
          path: 'made.sh',
          action: 'delete',
          mode: '100755',
          oid: '0'.repeat(40),
          absentNow: false,
        },
        { path: 'link', action: 'write', mode: '120000', oid: b, absentNow: false },
      ],
      submodules: ['sub'],
    });
  });
});

test('an untracked path Windows cannot name is recorded as skipped, never dropped', async () => {
  const oid = 'c'.repeat(40);
  const added: string[] = [];
  const run = async (args: readonly string[], options?: { readonly stdin?: string }) => {
    if (args[0] === 'update-index') added.push(options?.stdin ?? '');
    const others = args.includes('--others') && !args.includes('--ignored');
    const stdout = others ? 'dir\\name.txt\0' : args[0] === 'write-tree' ? `${oid}\n` : '';
    return { exitCode: 0, stdout, stderr: '' };
  };
  const git = {
    ctx: { fsTop: 'C:\\repo' },
    filterDrivers: [],
    seedFromRealIndex: async () => true,
    run,
    must: run,
  } as unknown as HardenedGit;
  const taken = await captureWorktreeTree(git);
  expect(taken.skipped).toEqual([{ path: 'dir\\name.txt', reason: 'unrepresentable_path' }]);
  expect(taken.ignored).toEqual([]);
  expect(added).toEqual([]);
});
