import type { Migration } from '../migrations';

/**
 * Migration v35: `thread.deleted_at`, set when the person deletes a session. A deleted thread is
 * hidden from every list and search and refuses open and send (`not_found`); its event log stays,
 * since the journal is append-only. `down` drops the column.
 */
export const m0035ThreadDeleted: Migration = {
  version: 35,
  name: 'thread-deleted',
  up(db) {
    db.run('ALTER TABLE thread ADD COLUMN deleted_at INTEGER');
  },
  down(db) {
    db.run('ALTER TABLE thread DROP COLUMN deleted_at');
  },
};
