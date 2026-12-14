import type { Migration } from '../migrations';

/**
 * Migration v35: `thread.deleted_at`, set when the person deletes a session. A deleted thread is
 * hidden from every list and search and refuses open and send (`not_found`); its event log stays,
 * since the journal is append-only.
 *
 * One-way upgrade: `down` drops the column, so a rollback shows deleted sessions again, and an
 * engine older than v35 refuses this profile (`schema_too_new`). There are no installs from before
 * this version to roll back to; a restored pre-upgrade backup loses work and deletions made since.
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
