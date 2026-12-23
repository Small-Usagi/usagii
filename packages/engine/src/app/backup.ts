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
import { dirname, join, resolve } from 'node:path';
import { BACKUP_REASONS, type BackupEntry, type BackupReason, RELEASE_LOG } from '@usagii/shared';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { AppError, type AppRouter } from './router';
import type { AppSettingsService } from './settings';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PENDING_FILE = 'restore-pending.json';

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
      typeof parsed.fileName !== 'string' ||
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
 * - Restore never writes over the live database: it saves a pre-restore backup and writes `restore-pending.json`
 *   next to the database, which `applyPendingRestore` swaps in at the next engine start.
 * @consumers `attachBackup`, `registerBackupFeature`, `applyPendingRestore`, `packages/engine/test/app-backup.test.ts`
 */
export class BackupFileStore {
  constructor(
    private readonly homeDir: string,
    private readonly dbPath: string,
    private readonly schemaVersion: number,
  ) {}

  defaultFolder(): string {
    return join(this.homeDir, 'Documents', 'Usagii backups');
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

  create(folder: string, reason: BackupReason, keep: number): BackupEntry {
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
    this.prune(folder, keep);
    return { id, createdAt, reason, byteLength: meta.byteLength };
  }

  private prune(folder: string, keep: number): void {
    const all = this.list(folder);
    const auto = all.filter((entry) => entry.reason !== 'manual');
    for (const old of auto.slice(Math.max(1, keep))) {
      this.delete(folder, old.id);
    }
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

  restore(folder: string, id: string): void {
    if (!ID_RE.test(id)) throw new AppError('invalid_id');
    const meta = readMeta(folder, id);
    if (!meta) throw new AppError('not_found');
    const file = join(folder, meta.fileName);
    if (!existsSync(file)) throw new AppError('not_found');
    if (sha256File(file) !== meta.sha256 || !verifySqlite(file)) {
      throw new AppError('backup_integrity_failed');
    }
    mkdirSync(dirname(this.dbPath), { recursive: true });
    writeFileSync(
      this.pendingPath(),
      JSON.stringify({ backupPath: resolve(file), backupId: id }, null, 2),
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
      releases: RELEASE_LOG.map((entry) => entry.version),
      createdAt: new Date().toISOString(),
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
    renameSync(tmp, dbPath);
    rmSync(pending, { force: true });
    return true;
  } catch {
    rmSync(pending, { force: true });
    return false;
  }
}

function folderFor(store: BackupFileStore, folder: string): string {
  const trimmed = folder.trim();
  return trimmed === '' ? store.defaultFolder() : trimmed;
}

/**
 * @primitive attachBackup
 * @invariants Registers `backups.*`; lists/creates/deletes snapshots in the configured folder, queues restores for
 * the next start (`backups.restore` also asks the host to restart), backs up before Reset all settings, writes a
 * key-free report, and emits `backups.changed` after every create/delete.
 * @consumers `registerBackupFeature`, `packages/engine/test/app-backup.test.ts`
 */
export function attachBackup(deps: {
  readonly router: AppRouter;
  readonly store: BackupFileStore;
  readonly settings: AppSettingsService;
  readonly openFolder: (folder: string) => Promise<void>;
  readonly restartApp: () => Promise<void>;
  readonly speedTest: () => Promise<void>;
}): void {
  const { router, store, settings } = deps;
  const changed = (): void => router.emit('backups.changed', {});
  const config = async (): Promise<{ folder: string; keep: number }> => {
    const value = await settings.get('backup');
    return { folder: folderFor(store, value.folder), keep: value.keep };
  };

  router.handle('backups.list', async () => {
    const { folder } = await config();
    return { folder, backups: store.list(folder) };
  });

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
    const { folder, keep } = await config();
    store.create(folder, 'before_restore', keep);
    store.restore(folder, id);
    changed();
    try {
      await deps.restartApp();
      return { restarting: true };
    } catch {
      return { restarting: false };
    }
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
}

/** Backups, problem reports and Reset all settings. */
export function registerBackupFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const store = new BackupFileStore(homedir(), ctx.dbPath, ctx.schemaVersion);
  attachBackup({
    router: ctx.router,
    store,
    settings: ctx.settings,
    openFolder: async (folder) => {
      await ctx.host.request('folder.open', { path: folder });
    },
    restartApp: async () => {
      await ctx.host.request('app.restart');
    },
    speedTest: async () => {
      await ctx.worker.contextOp('getContextSettings');
    },
  });
  return undefined;
}
