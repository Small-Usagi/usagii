import type { Database } from 'bun:sqlite';
import type { Migration } from '../migrations';

function hasColumn(db: Database, table: string, column: string): boolean {
  return db
    .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?1)')
    .all(table)
    .some((c) => c.name === column);
}

function count(db: Database, sql: string): number {
  return db.query<{ n: number }, []>(sql).get()?.n ?? 0;
}

const CHECKPOINT_COLUMNS: readonly (readonly [string, string])[] = [
  [
    'purpose',
    "TEXT NOT NULL DEFAULT 'pre_turn' CHECK (purpose IN ('pre_turn', 'pre_rewind_undo'))",
  ],
  ['snapshot_format', 'INTEGER NOT NULL DEFAULT 1 CHECK (snapshot_format IN (1, 2))'],
  ['index_tree_oid', 'TEXT'],
  ['skipped_paths_json', 'TEXT'],
];

/**
 * Migration v47: isolated snapshots, reversible rewinds and per-item context exclusions.
 *
 * - `turn_checkpoints.purpose`: `pre_turn`, or `pre_rewind_undo` for the snapshot a rewind takes of
 *   the files it is about to change. Only `pre_turn` rows are unique per `(thread_id, turn_id)`.
 * - `turn_checkpoints.snapshot_format`: 1 is a `git stash create` commit with untracked files in
 *   `checkpoint_file_blobs`; 2 is a commit on the thread's own ref whose tree holds both.
 *   `index_tree_oid` is what was staged, `skipped_paths_json` what exists but was not stored
 *   (`[{path, reason}]`).
 * - `thread_rewinds`: one row per finished rewind, with what undoing it needs: the undo snapshot,
 *   the checkpoints it marked rewound and the exclusions it cleared. `expired_at` is set when the
 *   next turn starts in that folder, because an undo would then discard that turn's work too.
 * - `thread_rewind_turns`: turns a conversation rewind hides. `event_log` is append-only, so its
 *   rows stay; a turn is hidden while a rewind naming it has no `undone_at`.
 * - `context_exclusions`: items the user pruned from what is sent to the model. The event itself is
 *   never changed. `event_id` is the event's permanent text id, because the numeric `seq` differs
 *   between the databases a shared session is copied to. `restored_at` ends an exclusion.
 *
 * Idempotent, because `createCheckpointStore` also applies it to in-memory databases. `down` is
 * refused, before any DDL, while a format 2 checkpoint, a hidden turn or a live exclusion remains:
 * the older schema can represent none of them.
 */
export const m0047RewindAndContextExclusions: Migration = {
  version: 47,
  name: 'rewind-and-context-exclusions',
  up(db) {
    for (const [column, definition] of CHECKPOINT_COLUMNS) {
      if (!hasColumn(db, 'turn_checkpoints', column)) {
        db.run(`ALTER TABLE turn_checkpoints ADD COLUMN ${column} ${definition}`);
      }
    }
    db.run('DROP INDEX IF EXISTS turn_checkpoints_thread_turn');
    db.run(`CREATE UNIQUE INDEX turn_checkpoints_thread_turn
  ON turn_checkpoints(thread_id, turn_id) WHERE purpose = 'pre_turn'`);
    db.run(`CREATE TABLE IF NOT EXISTS thread_rewinds (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  target_turn_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('code', 'both')),
  worktree_root TEXT NOT NULL,
  undo_checkpoint_id TEXT REFERENCES turn_checkpoints(checkpoint_id) ON DELETE SET NULL,
  checkpoint_ids_json TEXT NOT NULL DEFAULT '[]',
  exclusion_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  expired_at INTEGER,
  undone_at INTEGER
) STRICT`);
    db.run(
      'CREATE INDEX IF NOT EXISTS thread_rewinds_thread ON thread_rewinds(thread_id, created_at)',
    );
    db.run(`CREATE TABLE IF NOT EXISTS thread_rewind_turns (
  rewind_id TEXT NOT NULL REFERENCES thread_rewinds(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  PRIMARY KEY (rewind_id, turn_id)
) STRICT, WITHOUT ROWID`);
    db.run('CREATE INDEX IF NOT EXISTS thread_rewind_turns_turn ON thread_rewind_turns(turn_id)');
    db.run(`CREATE TABLE IF NOT EXISTS context_exclusions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  part_key TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('active', 'staged')),
  recall_policy TEXT NOT NULL DEFAULT 'allow_recall'
    CHECK (recall_policy IN ('allow_recall', 'block_recall')),
  unpinned INTEGER NOT NULL DEFAULT 0 CHECK (unpinned IN (0, 1)),
  token_saved_est INTEGER NOT NULL DEFAULT 0 CHECK (token_saved_est >= 0),
  reason TEXT,
  created_at INTEGER NOT NULL,
  restored_at INTEGER
) STRICT`);
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS context_exclusions_live
  ON context_exclusions(thread_id, event_id, part_key) WHERE restored_at IS NULL`);
  },
  down(db) {
    if (count(db, 'SELECT COUNT(*) AS n FROM turn_checkpoints WHERE snapshot_format = 2') > 0) {
      throw new Error(
        'migration 47 rollback refused: isolated snapshots remain that the older version cannot restore',
      );
    }
    if (
      count(
        db,
        `SELECT COUNT(*) AS n FROM thread_rewind_turns t
         JOIN thread_rewinds r ON r.id = t.rewind_id WHERE r.undone_at IS NULL`,
      ) > 0
    ) {
      throw new Error(
        'migration 47 rollback refused: rewound conversation turns would become visible again; undo those rewinds first',
      );
    }
    if (count(db, 'SELECT COUNT(*) AS n FROM context_exclusions WHERE restored_at IS NULL') > 0) {
      throw new Error(
        'migration 47 rollback refused: pruned context items would be sent again; restore them first',
      );
    }
    db.run('DROP TABLE context_exclusions');
    db.run('DROP TABLE thread_rewind_turns');
    db.run('DROP TABLE thread_rewinds');
    db.run("DELETE FROM turn_checkpoints WHERE purpose = 'pre_rewind_undo'");
    db.run('DROP INDEX turn_checkpoints_thread_turn');
    for (const [column] of [...CHECKPOINT_COLUMNS].reverse()) {
      db.run(`ALTER TABLE turn_checkpoints DROP COLUMN ${column}`);
    }
    db.run(
      'CREATE UNIQUE INDEX turn_checkpoints_thread_turn ON turn_checkpoints(thread_id, turn_id)',
    );
  },
};
