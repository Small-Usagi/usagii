import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { applyPendingRestore, attachBackup, BackupFileStore } from '../src/app/backup';
import { AppRouter } from '../src/app/router';
import { AppSettingsService, type AppStoreWorker } from '../src/app/settings';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function profileDb(dir: string, value: string): string {
  const path = join(dir, 'profile.db');
  const db = new Database(path, { create: true });
  db.run('CREATE TABLE marker (value TEXT)');
  db.run('INSERT INTO marker (value) VALUES (?)', [value]);
  db.close();
  return path;
}

function marker(dbPath: string): string {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.query<{ value: string }, []>('SELECT value FROM marker').get() ?? { value: '' })
      .value;
  } finally {
    db.close();
  }
}

function memoryWorker(): AppStoreWorker {
  const db = new Database(':memory:');
  m0040AppSettings.up(db);
  const store = createAppStore(db);
  return {
    async appOp<T>(method: string, input?: unknown): Promise<T> {
      return store[method as keyof AppStore](input as never) as T;
    },
  };
}

describe('BackupFileStore', () => {
  test('creates listed snapshots, keeps manual ones, restores at next start', () => {
    const dir = tempDir('usagii-backup-');
    const dbPath = profileDb(dir, 'first');
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, dbPath, 40);
    const first = store.create(folder, 'manual', 1);
    expect(store.list(folder).map((entry) => entry.id)).toEqual([first.id]);
    expect(existsSync(join(folder, `${first.id}.sqlite`))).toBe(true);

    // Change the database, then queue a restore of the manual snapshot.
    const db = new Database(dbPath);
    db.run("UPDATE marker SET value = 'second'");
    db.close();
    store.restore(folder, first.id);
    expect(applyPendingRestore(dbPath)).toBe(true);
    expect(marker(dbPath)).toBe('first');
    expect(applyPendingRestore(dbPath)).toBe(false);

    // Automatic snapshots are pruned to keep, manual ones never are.
    store.create(folder, 'automatic', 2);
    store.create(folder, 'automatic', 2);
    store.create(folder, 'automatic', 2);
    const reasons = store.list(folder).map((entry) => entry.reason);
    expect(reasons.filter((reason) => reason === 'manual')).toHaveLength(1);
    expect(reasons.filter((reason) => reason === 'automatic')).toHaveLength(2);
    store.delete(folder, first.id);
    expect(store.list(folder).some((entry) => entry.id === first.id)).toBe(false);
  });
});

describe('backups on the app channel', () => {
  test('creates, resets settings after a backup, saves a report and restores', async () => {
    const dir = tempDir('usagii-backup-router-');
    const dbPath = profileDb(dir, 'live');
    const router = new AppRouter();
    const settings = new AppSettingsService(memoryWorker(), router);
    await settings.patch('notifications', { when: 'always' });
    const store = new BackupFileStore(dir, dbPath, 40);
    let opened = 0;
    let restarted = 0;
    attachBackup({
      router,
      store,
      settings,
      openFolder: async () => {
        opened += 1;
      },
      restartApp: async () => {
        restarted += 1;
      },
      speedTest: async () => undefined,
    });
    const events: string[] = [];
    router.subscribe((message: Message) => {
      if (message.type === 'app.event') events.push(message.payload.topic);
    });

    const { backup } = await router.call('backups.create', {});
    expect((await router.call('backups.list', {})).backups).toHaveLength(1);
    await router.call('backups.openFolder', {});
    expect(opened).toBe(1);

    const reset = await router.call('backups.resetSettings', {});
    expect(reset.backupId).toBeTruthy();
    expect((await settings.get('notifications')).when).toBe('away');

    const report = await router.call('backups.saveReport', {});
    expect(report.saved).toBe(true);
    const speed = await router.call('backups.speedTest', {});
    expect(speed.ok).toBe(true);

    expect(await router.call('backups.restore', { id: backup.id })).toEqual({ restarting: true });
    expect(restarted).toBe(1);
    await router.call('backups.delete', { id: backup.id });
    expect(events.filter((topic) => topic === 'backups.changed')).toHaveLength(4);
  });
});
