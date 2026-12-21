import type { Migration } from '../migrations';

/**
 * Migration v38: `thread.kind` (`'session'` | `'side'`) and `thread.parent_thread_id`. A `'side'`
 * thread is an ephemeral side chat (`thread.create` with `kind: 'side'`): the sessions list and search
 * leave it out, and the UI deletes it when its tab closes, clears or is promoted. `parent_thread_id` is
 * the session it was opened beside (null when none was open). Every existing thread stays a
 * `'session'`: older side chats carry no marker, so they stay listed until deleted by hand.
 *
 * `down` drops both columns, so a rollback lists side threads again.
 */
export const m0038ThreadSideKind: Migration = {
  version: 38,
  name: 'thread-side-kind',
  up(db) {
    db.run(
      "ALTER TABLE thread ADD COLUMN kind TEXT NOT NULL DEFAULT 'session' CHECK (kind IN ('session', 'side'))",
    );
    db.run('ALTER TABLE thread ADD COLUMN parent_thread_id TEXT');
  },
  down(db) {
    db.run('ALTER TABLE thread DROP COLUMN parent_thread_id');
    db.run('ALTER TABLE thread DROP COLUMN kind');
  },
};
