import { Database } from 'bun:sqlite';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

export interface MemoryDbOptions {
  /** Open SQLite in strict parameter-binding mode. Defaults to `true`. */
  readonly strict?: boolean;
  /** Apply all engine `MIGRATIONS` automatically. Defaults to `true`. */
  readonly migrate?: boolean;
  /** Enable `PRAGMA foreign_keys = ON` before running migrations. Defaults to `false`. */
  readonly foreignKeys?: boolean;
  /** Optional list to track the opened database for later cleanup. */
  readonly trackIn?: Database[];
}

/**
 * Opens an in-memory SQLite database.
 * By default opens with `{ strict: true }` and runs all engine `MIGRATIONS`.
 * Pass `{ migrate: false }` for migration-specific tests that inspect pre-migration state.
 */
export function memoryDb(options: MemoryDbOptions = {}): Database {
  const db =
    options.strict === false
      ? new Database(':memory:')
      : new Database(':memory:', { strict: true });
  if (options.foreignKeys) {
    db.run('PRAGMA foreign_keys = ON');
  }
  if (options.migrate !== false) {
    runMigrations(db, MIGRATIONS);
  }
  if (options.trackIn) {
    options.trackIn.push(db);
  }
  return db;
}

/** Alias for `memoryDb` for callers preferring an explicit verb. */
export const openMemoryDb = memoryDb;

/** Opens an unmigrated strict in-memory SQLite database (useful for migration tests). */
export function rawMemoryDb(): Database {
  return memoryDb({ migrate: false });
}
