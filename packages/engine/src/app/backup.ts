import { Database } from 'bun:sqlite';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  BACKUP_REASONS,
  type BackupEntry,
  type BackupReason,
  type BackupSchedule,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_HOTKEY_SETTINGS,
  DEFAULT_PROFILE_ID,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_USAGE_RAIL_SETTINGS,
} from '@usagii/shared';
import { createWorkerHotkeySettingsStore } from '../db/hotkey-settings-store';
import { createWorkerUsageRailStore } from '../db/usage-rail-store';
import { readEngineLog } from './engine-log';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PENDING_FILE = 'restore-pending.json';
const HOUR = 3_600_000;
const PERIOD: Readonly<Record<Exclude<BackupSchedule, 'off'>, number>> = {
  daily: 24 * HOUR,
  weekly: 7 * 24 * HOUR,
};

/** Set by `applyPendingRestore` at start, cleared when the user closes the message. */
let restoredAtStart = false;

function verifySqlite(filePath: string): boolean {
  try {
    const db = new Database(filePath, { readonly: true });
    try {
      const row = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get();
      return row?.integrity_check === 'ok';
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Schema version of a Usagii database, or undefined when the file is something else. */
function schemaVersionOf(filePath: string): number | undefined {
  try {
    const db = new Database(filePath, { readonly: true });
    try {
      return (
        db
          .query<{ version: number | null }, []>(
            'SELECT max(version) AS version FROM schema_version',
          )
          .get()?.version ?? undefined
      );
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

function sha256File(filePath: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(filePath)).digest('hex');
}

interface MetaFile extends BackupEntry {
  readonly schemaVersion: number;
  readonly sha256: string;
  readonly fileName: string;
}

/** Reads a backup meta file, refusing ids and paths that leave the backup folder. */
function readMeta(folder: string, id: string): MetaFile | undefined {
  if (!ID_RE.test(id)) return undefined;
  try {
    const raw = readFileSync(join(folder, `${id}.meta.json`), 'utf8');
    const parsed = JSON.parse(raw) as Partial<MetaFile>;
    if (
      typeof parsed.id !== 'string' ||
      parsed.id !== id ||
      typeof parsed.createdAt !== 'number' ||
      typeof parsed.byteLength !== 'number' ||
      typeof parsed.sha256 !== 'string' ||
      parsed.fileName !== `${id}.sqlite` ||
      typeof parsed.schemaVersion !== 'number' ||
      !(BACKUP_REASONS as readonly string[]).includes(String(parsed.reason))
    ) {
      return undefined;
    }
    return parsed as MetaFile;
  } catch {
    return undefined;
  }
}

/**
 * @primitive BackupFileStore
 * @invariants
 * - One backup is `<id>.sqlite` (a consistent `VACUUM INTO` snapshot of the profile database) plus
 *   `<id>.meta.json` (reason, size, timestamp, SHA-256, schema version) in the backup folder.
 * - Every snapshot is integrity-checked before it is listed or restored; a corrupt or mismatched file is refused.
 * - Manual backups are never pruned by `keep`; automatic and pre-change backups beyond `keep` are removed oldest first.
 * - Profiles never share a backup folder, so one never lists, prunes or restores the backups of another.
 * - A backup from a newer Usagii is refused, because this version could not open it.
 * - Restore never writes over the live database: it saves a pre-restore backup and writes `restore-pending.json`
 *   next to the database, which `applyPendingRestore` swaps in at the next engine start.
 * @consumers `attachBackup`, `registerBackupFeature`, `applyPendingRestore`, `packages/engine/test/app-backup.test.ts`
 */
export class BackupFileStore {
  constructor(
    private readonly homeDir: string,
    private readonly dbPath: string,
    private readonly schemaVersion: number,
    private readonly profileId: string = DEFAULT_PROFILE_ID,
  ) {}

  defaultFolder(): string {
    // A dev copy (`bun run tauri:dev:isolated`) must not count towards, or delete, the backups of the real one.
    if (/[\\/]dev-instances[\\/]/.test(this.dbPath)) return join(dirname(this.dbPath), 'backups');
    return this.ownFolder(join(this.homeDir, 'Documents', 'Usagii backups'));
  }

  /** Default uses the folder itself, as it always did; every other profile has its own folder inside it. */
  ownFolder(folder: string): string {
    return this.profileId === DEFAULT_PROFILE_ID ? folder : join(folder, this.profileId);
  }

  private pendingPath(): string {
    return join(dirname(this.dbPath), PENDING_FILE);
  }

  list(folder: string): BackupEntry[] {
    let entries: string[];
    try {
      entries = readdirSync(folder);
    } catch {
      return [];
    }
    const backups: BackupEntry[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.meta.json')) continue;
      const id = entry.slice(0, -'.meta.json'.length);
      const meta = readMeta(folder, id);
      if (!meta) continue;
      const file = join(folder, meta.fileName);
      try {
        if (!statSync(file).isFile()) continue;
      } catch {
        continue;
      }
      backups.push({
        id: meta.id,
        createdAt: meta.createdAt,
        reason: meta.reason,
        byteLength: meta.byteLength,
      });
    }
    return backups.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** `protect` survives pruning: the backup that is about to be restored. */
  create(folder: string, reason: BackupReason, keep: number, protect?: string): BackupEntry {
    mkdirSync(folder, { recursive: true });
    const createdAt = Date.now();
    const id = `b-${createdAt}-${crypto.randomUUID().slice(0, 8)}`;
    const fileName = `${id}.sqlite`;
    const destPath = join(folder, fileName);
    try {
      const db = new Database(this.dbPath, { readonly: true });
      try {
        db.run('VACUUM INTO ?', [destPath]);
      } finally {
        db.close();
      }
    } catch {
      rmSync(destPath, { force: true });
      throw new AppError('backup_write_failed');
    }
    if (!verifySqlite(destPath)) {
      rmSync(destPath, { force: true });
      throw new AppError('backup_integrity_failed');
    }
    const meta: MetaFile = {
      id,
      createdAt,
      reason,
      byteLength: statSync(destPath).size,
      schemaVersion: this.schemaVersion,
      sha256: sha256File(destPath),
      fileName,
    };
    writeFileSync(join(folder, `${id}.meta.json`), JSON.stringify(meta, null, 2), 'utf8');
    this.prune(folder, keep, protect);
    return { id, createdAt, reason, byteLength: meta.byteLength };
  }

  private prune(folder: string, keep: number, protect?: string): void {
    const all = this.list(folder);
    const auto = all.filter((entry) => entry.reason !== 'manual');
    for (const old of auto.slice(Math.max(1, keep))) {
      if (old.id !== protect) this.delete(folder, old.id);
    }
  }

  /** Whether the schedule asks for a backup now, counted from the newest automatic one. */
  automaticDue(folder: string, every: BackupSchedule, now: number): boolean {
    if (every === 'off') return false;
    const last = this.list(folder).find((entry) => entry.reason === 'automatic');
    return last === undefined || now - last.createdAt >= PERIOD[every];
  }

  logsFolder(): string {
    return join(dirname(this.dbPath), 'logs');
  }

  delete(folder: string, id: string): void {
    if (!ID_RE.test(id)) throw new AppError('invalid_id');
    const meta = readMeta(folder, id);
    const fileName = meta?.fileName ?? `${id}.sqlite`;
    const file = join(folder, fileName);
    if (!existsSync(file) && !meta) throw new AppError('not_found');
    rmSync(file, { force: true });
    rmSync(join(folder, `${id}.meta.json`), { force: true });
  }

  /** The backup's file once it is known to be whole and readable by this version. */
  verified(folder: string, id: string): string {
    if (!ID_RE.test(id)) throw new AppError('invalid_id');
    const meta = readMeta(folder, id);
    if (!meta) throw new AppError('not_found');
    const file = join(folder, meta.fileName);
    if (!existsSync(file)) throw new AppError('not_found');
    if (sha256File(file) !== meta.sha256 || !verifySqlite(file)) {
      throw new AppError('backup_integrity_failed');
    }
    if (meta.schemaVersion > this.schemaVersion) throw new AppError('backup_too_new');
    return file;
  }

  /** The same check for a file from anywhere: it has to be a Usagii database. */
  verifiedFile(path: string): string {
    const version = verifySqlite(path) ? schemaVersionOf(path) : undefined;
    if (version === undefined || resolve(path) === resolve(this.dbPath)) {
      throw new AppError('not_a_backup');
    }
    if (version > this.schemaVersion) throw new AppError('backup_too_new');
    return path;
  }

  /** Queues a verified file for the next start. */
  queueRestore(file: string): void {
    mkdirSync(dirname(this.dbPath), { recursive: true });
    writeFileSync(
      this.pendingPath(),
      JSON.stringify({ backupPath: resolve(file) }, null, 2),
      'utf8',
    );
  }

  saveReport(): { saved: boolean; fileName?: string } {
    const downloads = join(this.homeDir, 'Downloads');
    const targetDir = existsSync(downloads) ? downloads : this.homeDir;
    const fileName = `usagii-report-${Date.now()}.json`;
    const report = {
      product: 'Usagii',
      version: process.env.USAGII_VERSION ?? 'unknown',
      schemaVersion: this.schemaVersion,
      platform: process.platform,
      arch: process.arch,
      createdAt: new Date().toISOString(),
      log: readEngineLog(this.logsFolder(), 300),
    };
    try {
      writeFileSync(join(targetDir, fileName), JSON.stringify(report, null, 2), 'utf8');
      return { saved: true, fileName };
    } catch {
      return { saved: false };
    }
  }
}

/**
 * Applies a restore queued by `backups.restore`: swaps the verified snapshot over the database before the
 * engine opens it. Runs once at engine start; a failed swap removes the pending file and leaves the database alone.
 * @consumers `main.ts` startup, `BackupFileStore.restore`
 */
export function applyPendingRestore(dbPath: string): boolean {
  const pending = join(dirname(dbPath), PENDING_FILE);
  if (!existsSync(pending)) return false;
  try {
    const parsed = JSON.parse(readFileSync(pending, 'utf8')) as { backupPath?: unknown };
    const backupPath = typeof parsed.backupPath === 'string' ? parsed.backupPath : '';
    if (!backupPath || !existsSync(backupPath) || !verifySqlite(backupPath)) {
      rmSync(pending, { force: true });
      return false;
    }
    const tmp = `${dbPath}.restore.tmp`;
    copyFileSync(backupPath, tmp);
    if (!verifySqlite(tmp)) {
      rmSync(tmp, { force: true });
      rmSync(pending, { force: true });
      return false;
    }
    // Changes the old database had not merged yet live beside it. They are merged first, so a failed swap loses
    // nothing, and removed, so they are never replayed onto the restored one.
    if (existsSync(dbPath)) {
      const old = new Database(dbPath);
      try {
        old.run('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        old.close();
      }
    }
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    renameSync(tmp, dbPath);
    restoredAtStart = true;
    rmSync(pending, { force: true });
    return true;
  } catch {
    rmSync(`${dbPath}.restore.tmp`, { force: true });
    rmSync(pending, { force: true });
    return false;
  }
}

/** The folder backups go to; an empty setting means Documents. */
export function folderFor(store: BackupFileStore, folder: string): string {
  const trimmed = folder.trim();
  return trimmed === '' ? store.defaultFolder() : store.ownFolder(trimmed);
}

/**
 * @primitive attachBackup
 * @invariants Registers `backups.*`; lists/creates/deletes snapshots in the configured folder, queues restores for
 * the next start (`backups.restore` also asks the host to restart), backs up before Reset all settings, makes the
 * automatic backup when `runSchedule` finds it due, writes a
 * key-free report, and emits `backups.changed` after every create/delete.
 * @consumers `registerBackupFeature`, `packages/engine/test/app-backup.test.ts`
 */
export function attachBackup(deps: {
  readonly router: AppRouter;
  readonly store: BackupFileStore;
  readonly settings: AppSettingsService;
  /** Puts the settings kept outside `AppSettingsService` back to their defaults. */
  readonly resetOlderSettings: () => Promise<void>;
  readonly openFolder: (folder: string) => Promise<void>;
  readonly restartApp: () => Promise<void>;
  readonly speedTest: () => Promise<void>;
  /** Chats with an agent at work. */
  readonly working: () => number;
}): { runSchedule(now: number): Promise<void> } {
  const { router, store, settings } = deps;
  const changed = (): void => router.emit('backups.changed', {});
  const config = async (): Promise<{ folder: string; keep: number }> => {
    const value = await settings.get('backup');
    return { folder: folderFor(store, value.folder), keep: value.keep };
  };

  router.handle('backups.list', async () => {
    const { folder } = await config();
    return {
      folder,
      backups: store.list(folder).slice(0, 128),
      working: deps.working(),
      restored: restoredAtStart,
    };
  });

  router.handle('backups.dismissRestored', () => {
    restoredAtStart = false;
    return {};
  });

  router.handle('backups.openLogs', async () => {
    mkdirSync(store.logsFolder(), { recursive: true });
    await deps.openFolder(store.logsFolder());
    return {};
  });

  /** Checks the chosen backup before anything changes, then saves the present, then queues the swap. */
  const restore = async (file: string, protect?: string): Promise<{ restarting: boolean }> => {
    const { folder, keep } = await config();
    store.create(folder, 'before_restore', keep, protect);
    store.queueRestore(file);
    changed();
    try {
      await deps.restartApp();
      return { restarting: true };
    } catch {
      return { restarting: false };
    }
  };

  router.handle('backups.create', async () => {
    const { folder, keep } = await config();
    const backup = store.create(folder, 'manual', keep);
    changed();
    return { backup };
  });

  router.handle('backups.delete', async ({ id }) => {
    const { folder } = await config();
    store.delete(folder, id);
    changed();
    return {};
  });

  router.handle('backups.restore', async ({ id }) => {
    const { folder } = await config();
    return restore(store.verified(folder, id), id);
  });

  router.handle('backups.restoreFile', async ({ path }) => {
    const file = store.verifiedFile(path);
    const { folder } = await config();
    const protect =
      resolve(dirname(file)) === resolve(folder) ? basename(file, '.sqlite') : undefined;
    return restore(file, protect);
  });

  router.handle('backups.openFolder', async () => {
    const { folder } = await config();
    mkdirSync(folder, { recursive: true });
    await deps.openFolder(folder);
    return {};
  });

  router.handle('backups.resetSettings', async () => {
    const { folder, keep } = await config();
    const backup = store.create(folder, 'before_reset', keep);
    await settings.resetAll();
    await deps.resetOlderSettings();
    changed();
    return { backupId: backup.id };
  });

  router.handle('backups.saveReport', () => store.saveReport());

  router.handle('backups.speedTest', async () => {
    const start = performance.now();
    await deps.speedTest();
    const ms = Math.round((performance.now() - start) * 100) / 100;
    return { ms, ok: ms < 500 };
  });

  return {
    async runSchedule(now) {
      const { every, keep, folder } = await settings.get('backup');
      const target = folderFor(store, folder);
      if (!store.automaticDue(target, every, now)) return;
      store.create(target, 'automatic', keep);
      changed();
    },
  };
}

/**
 * General, Appearance, Context, Subagents, Usage and Keybindings keep their settings in tables of their own.
 * The language stays, so nobody ends up in one they can't read.
 */
export async function resetOlderSettings(
  ctx: Pick<AppFeatureContext, 'worker' | 'subagents'>,
): Promise<void> {
  const { settings } = await ctx.worker.getState();
  await ctx.worker.updateSettings({ ...DEFAULT_APPEARANCE_SETTINGS, locale: settings.locale });
  await ctx.worker.contextOp('updateContextSettings', DEFAULT_CONTEXT_SETTINGS);
  await ctx.subagents.saveSettings(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS);
  await createWorkerUsageRailStore(ctx.worker).saveSettings(DEFAULT_USAGE_RAIL_SETTINGS);
  await createWorkerHotkeySettingsStore(ctx.worker).saveSettings(DEFAULT_HOTKEY_SETTINGS);
}

/** Backups, problem reports and Reset all settings. */
export function registerBackupFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const store = new BackupFileStore(homedir(), ctx.dbPath, ctx.schemaVersion, ctx.profiles.openId);
  const { runSchedule } = attachBackup({
    router: ctx.router,
    store,
    settings: ctx.settings,
    resetOlderSettings: () => resetOlderSettings(ctx),
    openFolder: async (folder) => {
      await ctx.host.request('folder.open', { path: folder });
    },
    restartApp: async () => {
      await ctx.host.request('app.restart');
    },
    speedTest: async () => {
      await ctx.worker.contextOp('getContextSettings');
    },
    working: () => ctx.profileWork().chats.length,
  });
  // Looked at every hour, so a computer that was asleep at the due time still gets its backup.
  const run = (): void => {
    runSchedule(Date.now()).catch((error) =>
      console.warn('[backup] automatic backup failed', error),
    );
  };
  const first = setTimeout(run, 5 * 60_000);
  const hourly = setInterval(run, HOUR);
  return {
    dispose() {
      clearTimeout(first);
      clearInterval(hourly);
    },
  };
}
