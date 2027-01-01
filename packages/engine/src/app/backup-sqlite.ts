import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PENDING_FILE = 'restore-pending.json';

function isSqliteCorruptionError(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return (
    typeof code === 'string' && (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB')
  );
}

/** Checks whether a SQLite file passes `PRAGMA integrity_check`. */
export function verifySqlite(filePath: string): boolean {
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

/**
 * Returns `true` only when `filePath` is confirmed corrupt (`SQLITE_CORRUPT*`, `SQLITE_NOTADB`,
 * or a non-`'ok'` `PRAGMA integrity_check`). Returns `false` for transient access/lock/I/O errors
 * (`SQLITE_CANTOPEN`, `SQLITE_BUSY`, `EACCES`, etc.) so callers fail closed instead of skipping backups.
 */
export function isSqliteCorrupt(filePath: string): boolean {
  try {
    const db = new Database(filePath, { readonly: true });
    try {
      const row = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get();
      return row?.integrity_check !== 'ok';
    } finally {
      db.close();
    }
  } catch (error) {
    return isSqliteCorruptionError(error);
  }
}

/** Schema version of a Usagii database, or undefined when the file is something else. */
export function schemaVersionOf(filePath: string): number | undefined {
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

/** Computes the SHA-256 hex digest of a file. */
export function sha256File(filePath: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(filePath)).digest('hex');
}

function restoreSidecars(moved: readonly { readonly from: string; readonly bak: string }[]): void {
  for (const item of moved) {
    try {
      if (existsSync(item.bak)) renameSync(item.bak, item.from);
    } catch {
      // Best-effort rollback if the final rename fails.
    }
  }
}

function removeQuietly(files: readonly string[]): void {
  for (const file of files) {
    try {
      rmSync(file, { force: true });
    } catch {
      // The next restore clears what is left.
    }
  }
}

/**
 * @primitive swapPendingRestore
 * @invariants
 * - Verifies SQLite integrity, optional `sha256` (both before and after copying to `.restore.tmp`),
 *   and optional `maxSchemaVersion` before modifying `dbPath`.
 * - Checkpoints the existing database when readable; tolerates checkpoint errors only for confirmed
 *   corruption (`SQLITE_CORRUPT*` / `SQLITE_NOTADB`).
 * - Clears what an earlier restore left (`.applied`, `.restore.tmp`, `.restore.bak`) before it stages a request, so
 *   files of two requests never stand beside each other.
 * - Retires `restore-pending.json` to `.applied`, then moves `-wal` and `-shm` sidecars to temporary `.restore.bak`
 *   paths before replacing `dbPath`, and restores them if that fails, so committed WAL state is never dropped on a
 *   failed swap. The request is retired before the commit `renameSync(tmp, dbPath)`, so a completed restore can
 *   never replay even if post-commit cleanup fails; removes `.bak`/`.applied` best-effort after commit without
 *   rolling back sidecars.
 * - A start that finds `.applied` beside a staged `.restore.tmp` was stopped before that commit: it puts the sidecars
 *   and the request back and applies it from the beginning. Without the staged copy the swap is complete. When the
 *   request cannot be put back it is dropped with its staged copy, so it never replaces later changes.
 * @consumers `applyPendingRestore` (`packages/engine/src/app/backup.ts`)
 */
export function swapPendingRestore(dbPath: string, maxSchemaVersion?: number): boolean {
  const pending = join(dirname(dbPath), PENDING_FILE);
  const tmp = `${dbPath}.restore.tmp`;
  const applied = `${pending}.applied`;
  const sidecars = [`${dbPath}-wal`, `${dbPath}-shm`].map((from) => ({
    from,
    bak: `${from}.restore.bak`,
  }));
  const resumed = !existsSync(pending);
  if (resumed) {
    if (!existsSync(applied) || !existsSync(tmp)) return false;
    restoreSidecars(sidecars.filter(({ from }) => !existsSync(from)));
    try {
      renameSync(applied, pending);
    } catch {
      // The app goes on with the old database, so a later start must not put the backup over what changes from here.
      removeQuietly([applied, tmp]);
      return false;
    }
  }
  const moved: Array<{ from: string; bak: string }> = [];
  try {
    // Left by an earlier restore. Beside what this one stages they would read as one that was stopped. A sidecar that
    // could not be put back just now still holds changes, so it stays.
    for (const stale of resumed ? [tmp] : [applied, tmp, ...sidecars.map(({ bak }) => bak)]) {
      rmSync(stale, { force: true });
    }
    const parsed = JSON.parse(readFileSync(pending, 'utf8')) as {
      backupPath?: unknown;
      sha256?: unknown;
    };
    const backupPath = typeof parsed.backupPath === 'string' ? parsed.backupPath : '';
    const expectedHash = typeof parsed.sha256 === 'string' ? parsed.sha256 : undefined;
    if (!backupPath || !existsSync(backupPath) || !verifySqlite(backupPath)) {
      rmSync(pending, { force: true });
      return false;
    }
    if (expectedHash !== undefined && sha256File(backupPath) !== expectedHash) {
      rmSync(pending, { force: true });
      return false;
    }
    if (maxSchemaVersion !== undefined) {
      const version = schemaVersionOf(backupPath);
      if (version === undefined || version > maxSchemaVersion) {
        rmSync(pending, { force: true });
        return false;
      }
    }
    copyFileSync(backupPath, tmp);
    if (!verifySqlite(tmp) || (expectedHash !== undefined && sha256File(tmp) !== expectedHash)) {
      rmSync(tmp, { force: true });
      rmSync(pending, { force: true });
      return false;
    }
    if (maxSchemaVersion !== undefined) {
      const stagedVersion = schemaVersionOf(tmp);
      if (stagedVersion === undefined || stagedVersion > maxSchemaVersion) {
        rmSync(tmp, { force: true });
        rmSync(pending, { force: true });
        return false;
      }
    }
    // Changes the old database had not merged yet live beside it. Merge them when readable so a
    // failed swap loses nothing; tolerate checkpoint failure only for confirmed corruption.
    if (existsSync(dbPath)) {
      try {
        const old = new Database(dbPath);
        try {
          old.run('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          old.close();
        }
      } catch (error) {
        if (!isSqliteCorruptionError(error)) throw error;
      }
    }
    // Retire the pending request before committing so post-commit cleanup failures cannot replay it. From here on,
    // what was moved aside belongs to this request.
    renameSync(pending, applied);
    for (const { from, bak } of sidecars) {
      if (!existsSync(from)) continue;
      renameSync(from, bak);
      moved.push({ from, bak });
    }
    renameSync(tmp, dbPath);
    for (const item of moved) {
      try {
        rmSync(item.bak, { force: true });
      } catch {
        // Commit already succeeded; leave old sidecars out of the database path.
      }
    }
    try {
      rmSync(applied, { force: true });
    } catch {
      // Pending request is already retired as `.applied` and will never replay.
    }
    return true;
  } catch {
    restoreSidecars(moved);
    // The request goes before its staged copy: together they would read as a restore that was stopped.
    removeQuietly([applied, pending, tmp]);
    return false;
  }
}
