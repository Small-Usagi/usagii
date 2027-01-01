import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type Message,
} from '@usagii/shared';
import {
  applyPendingRestore,
  attachBackup,
  BackupFileStore,
  folderFor,
  resetOlderSettings,
} from '../src/app/backup';
import { AppRouter } from '../src/app/router';
import { AppSettingsService, type AppStoreWorker } from '../src/app/settings';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { createWorkerHotkeySettingsStore } from '../src/db/hotkey-settings-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';
import { m0042NewSessionDrafts } from '../src/db/migrations/0042-new-session-drafts';
import { createWorkerUsageRailStore } from '../src/db/usage-rail-store';
import { SqliteWorkerClient } from '../src/db/worker-client';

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
  m0042NewSessionDrafts.up(db);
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
    store.queueRestore(store.verified(folder, first.id));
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

/** A database of the given schema version, like the ones Usagii writes. */
function usagiiDb(path: string, version: number): string {
  const db = new Database(path, { create: true });
  db.run('CREATE TABLE marker (value TEXT)');
  db.run("INSERT INTO marker (value) VALUES ('file')");
  db.run('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  db.run("INSERT INTO schema_version (version, name) VALUES (?, 'x')", [version]);
  db.close();
  return path;
}

describe('restoring safely', () => {
  test('changes the old database had not merged are not replayed onto the restored one', () => {
    const dir = tempDir('usagii-backup-wal-');
    const dbPath = profileDb(dir, 'saved');
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, dbPath, 40);
    const saved = store.create(folder, 'manual', 7);
    // A killed engine leaves its unmerged changes in the -wal file next to the database.
    const live = new Database(dbPath);
    live.run('PRAGMA journal_mode = WAL');
    live.run("UPDATE marker SET value = 'later'");
    copyFileSync(`${dbPath}-wal`, join(dir, 'left.wal'));
    copyFileSync(dbPath, join(dir, 'left.db'));
    live.close();
    copyFileSync(join(dir, 'left.db'), dbPath);
    copyFileSync(join(dir, 'left.wal'), `${dbPath}-wal`);

    store.queueRestore(store.verified(folder, saved.id));
    expect(applyPendingRestore(dbPath)).toBe(true);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(marker(dbPath)).toBe('saved');
  });

  test('backing up first never prunes the backup being restored', () => {
    const dir = tempDir('usagii-backup-prune-');
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, profileDb(dir, 'x'), 40);
    const chosen = store.create(folder, 'automatic', 1);
    store.create(folder, 'before_restore', 1, chosen.id);
    expect(store.list(folder).some((entry) => entry.id === chosen.id)).toBe(true);
  });

  test('a dev copy keeps its backups away from the real ones', () => {
    const real = new BackupFileStore('home', join('data', 'profiles', 'default', 'profile.db'), 40);
    expect(real.defaultFolder()).toBe(join('home', 'Documents', 'Usagii backups'));
    const dev = new BackupFileStore('home', join('data', 'dev-instances', 'x', 'profile.db'), 40);
    expect(dev.defaultFolder()).toBe(join('data', 'dev-instances', 'x', 'backups'));
  });

  test('every profile has its own backup folder, also inside a folder the user chose', () => {
    const work = new BackupFileStore('home', join('data', 'w', 'profile.db'), 40, 'work-1');
    expect(folderFor(work, '')).toBe(join('home', 'Documents', 'Usagii backups', 'work-1'));
    expect(folderFor(work, 'D:/mine')).toBe(join('D:/mine', 'work-1'));
    const own = new BackupFileStore('home', join('data', 'd', 'profile.db'), 40);
    expect(folderFor(own, 'D:/mine')).toBe('D:/mine');
  });

  test('a file has to be a Usagii database this version can open', () => {
    const dir = tempDir('usagii-backup-file-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const store = new BackupFileStore(dir, dbPath, 40);
    const good = usagiiDb(join(dir, 'good.sqlite'), 39);
    expect(store.verifiedFile(good)).toBe(good);
    expect(() => store.verifiedFile(usagiiDb(join(dir, 'new.sqlite'), 41))).toThrow(
      'backup_too_new',
    );
    expect(() => store.verifiedFile(profileDb(tempDir('usagii-other-'), 'x'))).toThrow(
      'not_a_backup',
    );
    expect(() => store.verifiedFile(join(dir, 'missing.sqlite'))).toThrow('not_a_backup');
    expect(() => store.verifiedFile(dbPath)).toThrow('not_a_backup');
  });

  test('automatic backups follow the schedule', () => {
    const dir = tempDir('usagii-backup-due-');
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, profileDb(dir, 'x'), 40);
    const day = 24 * 3_600_000;
    store.create(folder, 'manual', 7);
    expect(store.automaticDue(folder, 'daily', Date.now())).toBe(true);
    expect(store.automaticDue(folder, 'off', Date.now())).toBe(false);
    store.create(folder, 'automatic', 7);
    expect(store.automaticDue(folder, 'daily', Date.now())).toBe(false);
    expect(store.automaticDue(folder, 'daily', Date.now() + day)).toBe(true);
    expect(store.automaticDue(folder, 'weekly', Date.now() + day)).toBe(false);
  });

  test('replaces a corrupt live database instead of dropping the restore request', async () => {
    const dir = tempDir('usagii-backup-corrupt-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, dbPath, 40);
    const saved = store.create(folder, 'manual', 7);

    // Corrupt the live database after the backup was created.
    writeFileSync(dbPath, 'NOT A SQLITE DATABASE - CORRUPTED');
    const router = new AppRouter();
    const settings = new AppSettingsService(memoryWorker(), router);
    await settings.patch('backup', { folder });
    let restarted = 0;
    attachBackup({
      router,
      store,
      settings,
      resetOlderSettings: async () => undefined,
      openFolder: async () => undefined,
      restartApp: async () => {
        restarted += 1;
      },
      speedTest: async () => undefined,
      working: () => 0,
    });

    expect(await router.call('backups.restore', { id: saved.id })).toEqual({ restarting: true });
    expect(restarted).toBe(1);
    expect(applyPendingRestore(dbPath, 40)).toBe(true);
    expect(existsSync(join(dir, 'restore-pending.json'))).toBe(false);
    expect(existsSync(join(dir, 'restore-pending.json.applied'))).toBe(false);
    expect(marker(dbPath)).toBe('file');

    // A leftover retired marker must never replay over later edits.
    const db = new Database(dbPath);
    db.run("UPDATE marker SET value = 'after-restore'");
    db.close();
    writeFileSync(
      join(dir, 'restore-pending.json.applied'),
      JSON.stringify({ backupPath: join(folder, `${saved.id}.sqlite`) }),
    );
    expect(applyPendingRestore(dbPath, 40)).toBe(false);
    expect(marker(dbPath)).toBe('after-restore');
  });

  test('a restore that was stopped right before the swap is applied at the next start', async () => {
    const stopped = () => {
      const dir = tempDir('usagii-backup-stopped-');
      const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
      const db = new Database(dbPath);
      db.run("UPDATE marker SET value = 'live'");
      db.close();
      const backupPath = usagiiDb(join(dir, 'backup.sqlite'), 40);
      const applied = join(dir, 'restore-pending.json.applied');
      writeFileSync(applied, JSON.stringify({ backupPath }));
      copyFileSync(backupPath, `${dbPath}.restore.tmp`);
      return { dbPath, backupPath, applied };
    };
    const one = stopped();
    expect(applyPendingRestore(one.dbPath, 40)).toBe(true);
    expect(marker(one.dbPath)).toBe('file');
    expect(existsSync(one.applied)).toBe(false);
    expect(existsSync(`${one.dbPath}.restore.tmp`)).toBe(false);
    expect(applyPendingRestore(one.dbPath, 40)).toBe(false);

    // Without its backup the old database goes on, with the changes that were moved aside.
    const two = stopped();
    rmSync(two.backupPath);
    writeFileSync(`${two.dbPath}-wal.restore.bak`, '');
    expect(applyPendingRestore(two.dbPath, 40)).toBe(false);
    expect(existsSync(`${two.dbPath}-wal`)).toBe(true);
    expect(existsSync(two.applied)).toBe(false);
    expect(marker(two.dbPath)).toBe('live');

    // A request that cannot be taken up again is dropped, so it never replaces what changes after that start.
    const three = stopped();
    const rename = spyOn(await import('node:fs'), 'renameSync').mockImplementation(() => {
      throw new Error('EACCES');
    });
    try {
      expect(applyPendingRestore(three.dbPath, 40)).toBe(false);
      expect(rename).toHaveBeenCalledTimes(1);
    } finally {
      rename.mockRestore();
    }
    const edited = new Database(three.dbPath);
    edited.run("UPDATE marker SET value = 'edited'");
    edited.close();
    expect(applyPendingRestore(three.dbPath, 40)).toBe(false);
    expect(marker(three.dbPath)).toBe('edited');
  });

  test('what an earlier restore left is never taken for a part of the next one', () => {
    const dir = tempDir('usagii-backup-leftover-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const pending = join(dir, 'restore-pending.json');
    // The first one is done, but its marker and the changes it moved aside could not be removed.
    writeFileSync(
      `${pending}.applied`,
      JSON.stringify({ backupPath: usagiiDb(join(dir, 'first.sqlite'), 40) }),
    );
    writeFileSync(`${dbPath}-wal.restore.bak`, 'old changes');
    const db = new Database(dbPath);
    db.run("UPDATE marker SET value = 'live'");
    db.close();
    // The second one staged its copy, was stopped, and then lost its backup.
    copyFileSync(join(dir, 'first.sqlite'), `${dbPath}.restore.tmp`);
    writeFileSync(pending, JSON.stringify({ backupPath: join(dir, 'gone.sqlite') }));
    for (let start = 0; start < 3; start += 1) {
      expect(applyPendingRestore(dbPath, 40)).toBe(false);
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
      expect(marker(dbPath)).toBe('live');
    }
  });

  test('refuses queued restores whose hash changed or whose schema is too new', () => {
    const dir = tempDir('usagii-backup-pending-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const folder = join(dir, 'backups');
    const store = new BackupFileStore(dir, dbPath, 40);
    const saved = store.create(folder, 'manual', 7);

    // Swap in a different valid SQLite file after queueing.
    store.queueRestore(store.verified(folder, saved.id));
    const replacement = usagiiDb(join(dir, 'other.sqlite'), 40);
    copyFileSync(replacement, join(folder, `${saved.id}.sqlite`));
    expect(applyPendingRestore(dbPath, 40)).toBe(false);
    expect(existsSync(join(dir, 'restore-pending.json'))).toBe(false);

    // Reject a future schema version when maxSchemaVersion is supplied.
    const newer = usagiiDb(join(dir, 'future.sqlite'), 41);
    writeFileSync(join(dir, 'restore-pending.json'), JSON.stringify({ backupPath: newer }));
    expect(applyPendingRestore(dbPath, 40)).toBe(false);
    expect(existsSync(join(dir, 'restore-pending.json'))).toBe(false);
  });

  test('keeps failing closed when the live database is healthy and backup creation fails', async () => {
    const dir = tempDir('usagii-backup-healthy-fail-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const folder = join(dir, 'backups');
    const good = usagiiDb(join(dir, 'good.sqlite'), 40);
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, 'file');
    const store = new BackupFileStore(dir, dbPath, 40);
    const router = new AppRouter();
    const settings = new AppSettingsService(memoryWorker(), router);
    await settings.patch('backup', { folder: blocker });
    let restarted = 0;
    attachBackup({
      router,
      store,
      settings,
      resetOlderSettings: async () => undefined,
      openFolder: async () => undefined,
      restartApp: async () => {
        restarted += 1;
      },
      speedTest: async () => undefined,
      working: () => 0,
    });

    await expect(router.call('backups.restoreFile', { path: good })).rejects.toThrow(
      'backup_write_failed',
    );
    expect(restarted).toBe(0);
    expect(existsSync(join(dir, 'restore-pending.json'))).toBe(false);
    expect(existsSync(folder)).toBe(false);
  });

  test('fails closed and keeps WAL sidecars when the live database hits a permission error', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { chmodSync } = await import('node:fs');
    const dir = tempDir('usagii-backup-eacces-');
    const dbPath = usagiiDb(join(dir, 'profile.db'), 40);
    const live = new Database(dbPath);
    live.run('PRAGMA journal_mode = WAL');
    live.run("UPDATE marker SET value = 'wal-commit'");
    const savedWal = join(dir, 'saved.wal');
    copyFileSync(`${dbPath}-wal`, savedWal);
    live.close();
    copyFileSync(savedWal, `${dbPath}-wal`);
    const folder = join(dir, 'backups');
    const good = usagiiDb(join(dir, 'good.sqlite'), 40);
    const store = new BackupFileStore(dir, dbPath, 40);
    const router = new AppRouter();
    const settings = new AppSettingsService(memoryWorker(), router);
    await settings.patch('backup', { folder });
    let restarted = 0;
    attachBackup({
      router,
      store,
      settings,
      resetOlderSettings: async () => undefined,
      openFolder: async () => undefined,
      restartApp: async () => {
        restarted += 1;
      },
      speedTest: async () => undefined,
      working: () => 0,
    });

    chmodSync(dbPath, 0o000);
    try {
      await expect(router.call('backups.restoreFile', { path: good })).rejects.toThrow(
        'backup_write_failed',
      );
      expect(restarted).toBe(0);
      expect(existsSync(join(dir, 'restore-pending.json'))).toBe(false);

      // Even if a restore was already queued, a non-corruption checkpoint failure keeps -wal intact.
      store.queueRestore(good);
      expect(applyPendingRestore(dbPath, 40)).toBe(false);
      expect(existsSync(`${dbPath}-wal`)).toBe(true);
    } finally {
      chmodSync(dbPath, 0o644);
    }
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
    let olderReset = 0;
    let opened = 0;
    let restarted = 0;
    attachBackup({
      router,
      store,
      settings,
      resetOlderSettings: async () => {
        olderReset += 1;
      },
      openFolder: async () => {
        opened += 1;
      },
      restartApp: async () => {
        restarted += 1;
      },
      speedTest: async () => undefined,
      working: () => 2,
    });
    const events: string[] = [];
    router.subscribe((message: Message) => {
      if (message.type === 'app.event') events.push(message.payload.topic);
    });

    const { backup } = await router.call('backups.create', {});
    const listed = await router.call('backups.list', {});
    expect(listed.backups).toHaveLength(1);
    expect(listed.working).toBe(2);
    await router.call('backups.openFolder', {});
    expect(opened).toBe(1);

    const reset = await router.call('backups.resetSettings', {});
    expect(reset.backupId).toBeTruthy();
    expect((await settings.get('notifications')).when).toBe('away');
    expect(olderReset).toBe(1);

    const report = await router.call('backups.saveReport', {});
    expect(report.saved).toBe(true);
    const speed = await router.call('backups.speedTest', {});
    expect(speed.ok).toBe(true);

    expect(await router.call('backups.restore', { id: backup.id })).toEqual({ restarting: true });
    expect(restarted).toBe(1);
    await router.call('backups.delete', { id: backup.id });
    expect(events.filter((topic) => topic === 'backups.changed')).toHaveLength(4);
  });

  test('reset covers the settings kept in tables of their own, but not the language', async () => {
    const worker = new SqliteWorkerClient();
    try {
      await worker.open(join(tempDir('usagii-reset-'), 'profile.db'));
      const hotkeys = createWorkerHotkeySettingsStore(worker);
      const usage = createWorkerUsageRailStore(worker);
      await worker.updateSettings({
        ...DEFAULT_APPEARANCE_SETTINGS,
        increasedContrast: true,
        showReplyTime: false,
        locale: 'ja',
      });
      await worker.contextOp('updateContextSettings', {
        ...DEFAULT_CONTEXT_SETTINGS,
        switchReplayMode: 'full',
        autoCompactThreshold: 0.5,
      });
      await usage.saveSettings({ version: 1, order: ['a'], hidden: ['a'] });
      await hotkeys.saveSettings({ version: 1, overrides: { 'sidebar.toggle': 'Mod+Y' } });
      const subagents: unknown[] = [];

      await resetOlderSettings({
        worker,
        subagents: {
          saveSettings: async (settings: unknown) => {
            subagents.push(settings);
            return settings;
          },
        } as unknown as Parameters<typeof resetOlderSettings>[0]['subagents'],
      });

      expect((await worker.getState()).settings).toEqual({
        ...DEFAULT_APPEARANCE_SETTINGS,
        locale: 'ja',
      });
      expect(await worker.contextOp<unknown>('getContextSettings')).toEqual(
        DEFAULT_CONTEXT_SETTINGS,
      );
      expect((await usage.getSettings()).settings).toMatchObject({ order: [], hidden: [] });
      expect((await hotkeys.getSettings()).settings.overrides).toEqual({});
      expect(subagents).toEqual([DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS]);
    } finally {
      await worker.close();
    }
  });
});
