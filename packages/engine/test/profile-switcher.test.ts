import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProfileCatalog } from '../src/profiles/profile-catalog';
import { ProfileSwitcher } from '../src/profiles/profile-switcher';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup(options: { restart?: () => Promise<unknown>; restartLimitMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-switch-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const catalog = new ProfileCatalog(join(dir, 'profiles', 'default', 'profile.db'));
  const work = catalog.create({ name: 'Work', icon: 'briefcase', color: 'sky' });
  const seen = { chats: [] as string[], terminals: 0, restarts: 0, changes: 0 };
  const switcher = new ProfileSwitcher({
    catalog,
    work: () => ({ chats: seen.chats, terminals: seen.terminals }),
    restart: async () => {
      seen.restarts += 1;
      await options.restart?.();
    },
    onChange: () => {
      seen.changes += 1;
    },
    pollMs: 5,
    ...(options.restartLimitMs ? { restartLimitMs: options.restartLimitMs } : {}),
  });
  cleanups.push(() => switcher.dispose());
  return { catalog, switcher, seen, workId: work.id };
}

describe('ProfileSwitcher', () => {
  test('switches at once when nothing is running', async () => {
    const { catalog, switcher, seen, workId } = setup();
    expect(await switcher.switchTo(workId, 'ask')).toEqual({ status: 'switching' });
    expect(catalog.activeId).toBe(workId);
    expect(seen.restarts).toBe(1);
    await expect(switcher.switchTo(workId, 'ask')).rejects.toThrow('already_switching');
  });

  test('asks first when a chat or a terminal is open, and changes nothing', async () => {
    const { catalog, switcher, seen, workId } = setup();
    seen.chats = ['c1'];
    seen.terminals = 2;
    expect(await switcher.switchTo(workId, 'ask')).toEqual({
      status: 'busy',
      work: { chats: ['c1'], terminals: 2 },
    });
    expect([catalog.activeId, seen.restarts, switcher.waitingFor]).toEqual([
      'default',
      0,
      undefined,
    ]);
  });

  test('stop and switch goes at once', async () => {
    const { switcher, seen, workId } = setup();
    seen.chats = ['c1'];
    expect(await switcher.switchTo(workId, 'now')).toEqual({ status: 'switching' });
    expect(seen.restarts).toBe(1);
  });

  test('waits for the chats, not for terminals, and not for a gap between two messages', async () => {
    const { catalog, switcher, seen, workId } = setup();
    seen.chats = ['c1'];
    seen.terminals = 1;
    expect(await switcher.switchTo(workId, 'finished')).toEqual({ status: 'waiting' });
    await Bun.sleep(40);
    expect([seen.restarts, switcher.waitingFor, catalog.activeId]).toEqual([0, workId, 'default']);
    seen.chats = [];
    await Bun.sleep(60);
    expect([seen.restarts, switcher.waitingFor, catalog.activeId]).toEqual([1, undefined, workId]);
  });

  test('a waiting switch can be cancelled', async () => {
    const { catalog, switcher, seen, workId } = setup();
    seen.chats = ['c1'];
    await switcher.switchTo(workId, 'finished');
    switcher.cancel();
    seen.chats = [];
    await Bun.sleep(40);
    expect([seen.restarts, seen.changes, catalog.activeId]).toEqual([0, 2, 'default']);
  });

  test('stays in the open profile when the restart fails or never comes', async () => {
    const refused = setup({ restart: () => Promise.reject(new Error('no host')) });
    await expect(refused.switcher.switchTo(refused.workId, 'now')).rejects.toThrow('switch_failed');
    expect(refused.catalog.activeId).toBe('default');
    const silent = setup({ restartLimitMs: 10 });
    await silent.switcher.switchTo(silent.workId, 'now');
    await Bun.sleep(40);
    expect(silent.catalog.activeId).toBe('default');
    expect(await silent.switcher.switchTo(silent.workId, 'ask')).toEqual({ status: 'switching' });
  });

  test('refuses a profile that does not exist; choosing the open one changes nothing', async () => {
    const { switcher, seen } = setup();
    await expect(switcher.switchTo('nope', 'now')).rejects.toThrow('not_found');
    expect(await switcher.switchTo('default', 'now')).toEqual({ status: 'open' });
    expect(seen.restarts).toBe(0);
  });
});
