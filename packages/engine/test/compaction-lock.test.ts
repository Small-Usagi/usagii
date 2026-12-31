import { expect, test } from 'bun:test';
import { CompactionLock } from '../src/context/compaction-lock';

test('Compact waits for the check after a reply instead of being refused', async () => {
  const lock = new CompactionLock('busy');
  const settings = Promise.withResolvers<void>();
  const check = lock.check('a', async () => {
    await settings.promise;
    return 'nothing to do';
  });
  const manual = lock.run('a', async () => 'compacted');
  expect(await lock.run('b', async () => 'other chat')).toBe('other chat');
  settings.resolve();
  expect(await check).toBe('nothing to do');
  expect(await manual).toBe('compacted');
});

test('a check that starts compacting refuses Compact at once', async () => {
  const lock = new CompactionLock('busy');
  const summary = Promise.withResolvers<void>();
  const check = lock.check('a', async (starting) => {
    starting();
    await summary.promise;
    return 'compacted';
  });
  expect(await lock.run('a', async () => 'twice')).toBe('busy');
  expect(await lock.check('a', async () => 'twice')).toBe('busy');
  summary.resolve();
  expect(await check).toBe('compacted');
  expect(await lock.run('a', async () => 'again')).toBe('again');
});

test('a check that fails lets go of the chat, and two presses compact once', async () => {
  const lock = new CompactionLock('busy');
  const settings = Promise.withResolvers<void>();
  const check = lock.check('a', async () => {
    await settings.promise;
    throw new Error('no settings');
  });
  const presses = [lock.run('a', async () => 'one'), lock.run('a', async () => 'two')];
  settings.resolve();
  await expect(check).rejects.toThrow('no settings');
  expect((await Promise.all(presses)).sort()).toEqual(['busy', 'one']);
});
