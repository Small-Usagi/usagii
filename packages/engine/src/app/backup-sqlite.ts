import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PENDING_FILE = 'restore-pending.json';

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

/**
 * Swaps a queued backup over `dbPath` before the engine opens it.
 * Verifies integrity, optional SHA-256 digest (both before and after copying to `.restore.tmp`),
 * and optional `maxSchemaVersion`. A corrupt live database that cannot be checkpointed is still
 * replaced cleanly; any other failure removes the pending file and leaves `dbPath` untouched.
 */
export function swapPendingRestore(dbPath: string, maxSchemaVersion?: number): boolean {
  const pending = join(dirname(dbPath), PENDING_FILE);
  if (!existsSync(pending)) return false;
  const tmp = `${dbPath}.restore.tmp`;
  try {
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
    // Changes the old database had not merged yet live beside it. Merge them when readable so a
    // failed swap loses nothing; ignore checkpoint failures when the live database itself is corrupt.
    if (existsSync(dbPath)) {
      try {
        const old = new Database(dbPath);
        try {
          old.run('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          old.close();
        }
      } catch {
        // Proceed so a corrupt main database can still be recovered from the verified backup.
      }
    }
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    renameSync(tmp, dbPath);
    rmSync(pending, { force: true });
    return true;
  } catch {
    rmSync(tmp, { force: true });
    rmSync(pending, { force: true });
    return false;
  }
}
