import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRouter } from '../src/app/router';
import { AppSettingsService } from '../src/app/settings';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { SharedSettings } from '../src/profiles/shared-settings';

const dirs: string[] = [];
const workers: SqliteWorkerClient[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.close();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function computer() {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-shared-settings-'));
  dirs.push(dir);
  const path = join(dir, 'shared-settings.db');
  /** Opens a profile as the engine does. The one before it has to be closed. */
  const open = async (name: string, how?: 'take' | 'give' | 'restart') => {
    const worker = new SqliteWorkerClient();
    workers.push(worker);
    await worker.open(join(dir, `${name}.db`));
    const shared = new SharedSettings({
      worker,
      path,
      isDefault: name === 'default',
      sessions: () => ({
        me: name,
        profiles: ['default', 'work'],
        blobsDir: join(dir, name, 'blobs'),
        sharedBlobsDir: join(dir, 'shared-blobs'),
      }),
    });
    if (how) await shared.open(how);
    const settings = new AppSettingsService(worker, new AppRouter());
    return {
      worker,
      shared,
      settings,
      volume: async () => (await settings.get('notifications')).volume,
      setLocale: async (locale: 'ja' | 'en') => {
        const { settings: current } = await worker.getState();
        await worker.updateSettings({ ...current, locale });
      },
      locale: async () => (await worker.getState()).settings.locale,
      close: () => worker.close(),
    };
  };
  return { path, open };
}

describe('shared settings', () => {
  test('the first other profile starts with the settings of Default, and changes go both ways', async () => {
    const { open } = computer();
    const first = await open('default');
    await first.setLocale('ja');
    await first.settings.patch('notifications', { volume: 20 });
    expect(first.shared.own).toBeUndefined();
    await first.shared.open('restart');
    expect(first.shared.own).toEqual([]);
    await first.close();

    const work = await open('work', 'take');
    expect(await work.locale()).toBe('ja');
    expect(await work.volume()).toBe(20);
    await work.settings.patch('notifications', { volume: 30 });
    await work.setLocale('en');
    await work.worker.threadOp('setAutoTitles', { enabled: false });
    await work.close();

    const again = await open('default', 'take');
    expect(await again.volume()).toBe(30);
    expect(await again.locale()).toBe('en');
    expect(await again.worker.threadOp<boolean>('getAutoTitles', {})).toBe(false);
  });

  test('a group kept to one profile stays there, and giving it up brings the shared values back', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.settings.patch('notifications', { volume: 20 });
    await first.close();

    const work = await open('work', 'take');
    await work.shared.setOwn('notifications', true);
    expect(await work.volume()).toBe(20);
    await work.settings.patch('notifications', { volume: 90 });
    await work.setLocale('ja');
    await work.close();

    const again = await open('default', 'take');
    expect(await again.volume()).toBe(20);
    expect(await again.locale()).toBe('ja');
    await again.close();

    const later = await open('work', 'take');
    expect(later.shared.own).toEqual(['notifications']);
    expect(await later.volume()).toBe(90);
    await later.shared.setOwn('notifications', false);
    await later.settings.reload('notifications');
    expect(await later.volume()).toBe(20);
  });

  test('agent access, project settings and secrets never leave the profile', async () => {
    const { open } = computer();
    const first = await open('default');
    await first.settings.patch('computer', { enabled: true });
    await first.settings.patch('browser', { agentControl: false }, 'C:\\repo');
    await first.settings.patch('mcp', { enabled: { files: true } });
    await first.worker.appOp('putSecret', { id: 'mcp:files', blob: new Uint8Array([1]) });
    await first.shared.open('restart');
    await first.close();

    const work = await open('work', 'take');
    const fresh = await open('fresh');
    for (const key of ['computer', 'mcp', 'browser'] as const) {
      expect(await work.settings.stored(key)).toEqual(await fresh.settings.stored(key));
    }
    expect(await work.worker.appOp<string[]>('listSecrets', { prefix: '' })).toEqual([]);
  });

  test('a restored backup of a profile brings its settings to the others', async () => {
    const { open } = computer();
    const first = await open('default', 'restart');
    await first.settings.patch('notifications', { volume: 20 });
    await first.close();
    // Opened alone, as when the file under the profile was replaced.
    const restored = await open('default');
    await restored.settings.patch('notifications', { volume: 55 });
    await restored.shared.open('give');
    await restored.close();
    expect(await (await open('work', 'take')).volume()).toBe(55);
  });

  test('without Default nothing is shared yet, and a broken shared file never blocks a profile', async () => {
    const { open, path } = computer();
    const work = await open('work', 'take');
    expect(work.shared.own).toBeUndefined();
    await work.settings.patch('notifications', { volume: 70 });
    await work.close();
    const first = await open('default', 'take');
    expect(first.shared.own).toEqual([]);
    expect(await first.volume()).not.toBe(70);
    await first.close();

    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
    writeFileSync(path, 'not a database, only text that is long enough to be read as a header');
    const again = await open('work', 'take');
    expect(again.shared.own).toBeUndefined();
    expect(await again.volume()).toBe(70);
    await again.settings.patch('notifications', { volume: 71 });
    expect(await again.volume()).toBe(71);
  });
});
