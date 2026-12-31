import type { Database } from 'bun:sqlite';
import { DbError } from './errors';
import { visibleTurnSql } from './visible-turns';

/** `code` restores files; `both` also hides the conversation from the target turn on. */
export type StoredRewindScope = 'code' | 'both';

/** One finished rewind and what undoing it needs (`thread_rewinds`, v48). */
export interface RewindRecord {
  readonly id: string;
  readonly threadId: string;
  readonly targetTurnId: string;
  readonly scope: StoredRewindScope;
  readonly worktreeRoot: string;
  readonly undoCheckpointId: string | null;
  /** Checkpoints this rewind marked rewound. */
  readonly checkpointIds: readonly string[];
  /** Context exclusions this rewind cleared, put back by an undo. */
  readonly exclusionIds: readonly string[];
  readonly createdAt: number;
  /** A later turn ran in this folder: undoing now would discard that turn's work too. */
  readonly expiredAt: number | null;
  readonly undoneAt: number | null;
}

/** Synchronous SQLite operations on rewinds (part of `CheckpointStore`, runs in the worker). */
export interface RewindStore {
  /**
   * Marks `checkpointIds` rewound, records the finished rewind and, for `both`, hides
   * `hiddenTurnIds` and ends the live context exclusions of their events, all in one transaction.
   */
  recordRewind(input: {
    readonly id: string;
    readonly threadId: string;
    readonly targetTurnId: string;
    readonly scope: StoredRewindScope;
    readonly worktreeRoot: string;
    readonly undoCheckpointId: string | null;
    readonly checkpointIds: readonly string[];
    readonly hiddenTurnIds: readonly string[];
    readonly rewoundByTurnId: string;
  }): RewindRecord;
  /** The newest rewind of `threadId` that can still be undone, or `null`. */
  getUndoableRewind(input: { readonly threadId: string }): RewindRecord | null;
  /** Ends a rewind: its checkpoints, hidden turns and cleared exclusions are back. */
  markRewindUndone(input: { readonly id: string }): boolean;
  /** Ends the undo window of every rewind in `worktreeRoots`; returns how many it ended. */
  expireRewinds(input: { readonly worktreeRoots: readonly string[] }): number;
  /** Folders of rewinds that can still be undone. */
  listUndoableRewindRoots(): string[];
  /**
   * The undo snapshot of a rewind of `threadId` that never finished, `null` when there is none: a
   * retry keeps using it, because the files may be half restored by now. The next turn prunes it.
   */
  getUnfinishedUndo(input: { readonly threadId: string }): string | null;
  /** Deletes undo snapshots of `threadId` that no undoable rewind needs any more. */
  pruneUndoCheckpoints(input: { readonly threadId: string }): number;
  /** Every folder and ref `threadId` has checkpoints in, for deleting the thread's snapshots. */
  listThreadSnapshots(input: { readonly threadId: string }): {
    readonly checkpointId: string;
    readonly worktreeRoot: string;
    readonly gitRef: string | null;
  }[];
  /** The turns of `threadId` still in the conversation from `turnId` on, oldest first. */
  listTurnsFrom(input: { readonly threadId: string; readonly turnId: string }): string[];
  /** Threads marked deleted that still have checkpoints (an earlier clean-up could not finish). */
  listDeletedThreadsWithCheckpoints(): string[];
}

export const REWIND_METHODS = [
  'recordRewind',
  'getUndoableRewind',
  'markRewindUndone',
  'expireRewinds',
  'listUndoableRewindRoots',
  'getUnfinishedUndo',
  'pruneUndoCheckpoints',
  'listThreadSnapshots',
  'listTurnsFrom',
  'listDeletedThreadsWithCheckpoints',
] as const satisfies readonly (keyof RewindStore)[];

interface RewindRow {
  id: string;
  thread_id: string;
  target_turn_id: string;
  scope: string;
  worktree_root: string;
  undo_checkpoint_id: string | null;
  checkpoint_ids_json: string;
  exclusion_ids_json: string;
  created_at: number;
  expired_at: number | null;
  undone_at: number | null;
}

const toRewind = (row: RewindRow): RewindRecord => ({
  id: row.id,
  threadId: row.thread_id,
  targetTurnId: row.target_turn_id,
  scope: row.scope === 'both' ? 'both' : 'code',
  worktreeRoot: row.worktree_root,
  undoCheckpointId: row.undo_checkpoint_id,
  checkpointIds: JSON.parse(row.checkpoint_ids_json),
  exclusionIds: JSON.parse(row.exclusion_ids_json),
  createdAt: row.created_at,
  expiredAt: row.expired_at,
  undoneAt: row.undone_at,
});

const UNDOABLE = 'undone_at IS NULL AND expired_at IS NULL AND undo_checkpoint_id IS NOT NULL';

/**
 * @primitive RewindStore (`createRewindStore`)
 * @invariants
 * - A rewind row exists only for a rewind whose files are fully restored. Hiding turns, clearing
 *   exclusions and writing the row are one transaction, and so is reversing all three.
 * - Only the newest rewind of a thread can be undone, and only until a turn starts in its folder.
 * - An undone or expired rewind never becomes undoable again; hidden turns stay hidden after the
 *   undo window ends.
 * @consumers `createCheckpointStore`, `CheckpointManager`, `packages/engine/test/rewind-store.test.ts`
 */
export function createRewindStore(
  db: Database,
  now: () => number,
  markRewound: (checkpointIds: readonly string[], rewoundByTurnId: string) => void,
): RewindStore {
  const newest = db.query<RewindRow, [string]>(
    'SELECT * FROM thread_rewinds WHERE thread_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1',
  );
  const byId = db.query<RewindRow, [string]>('SELECT * FROM thread_rewinds WHERE id = ?1');
  const hasTable = (name: string): boolean =>
    db
      .query<{ one: number }, [string]>(
        "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?1",
      )
      .get(name) !== null;

  return {
    recordRewind(input) {
      return db.transaction(() => {
        markRewound(input.checkpointIds, input.rewoundByTurnId);
        const at = now();
        // In-memory doubles hold checkpoints only: without events there is nothing to clear.
        const cleared =
          input.scope === 'both' && hasTable('event_log')
            ? db
                .query<{ id: string }, [number, string, string]>(
                  `UPDATE context_exclusions SET restored_at = ?1
WHERE thread_id = ?2 AND restored_at IS NULL AND event_id IN (
  SELECT event_id FROM event_log WHERE thread_id = ?2
    AND turn_id IN (SELECT value FROM json_each(?3)))
RETURNING id`,
                )
                .all(at, input.threadId, JSON.stringify(input.hiddenTurnIds))
                .map((r) => r.id)
            : [];
        db.query(
          `INSERT INTO thread_rewinds (id, thread_id, target_turn_id, scope, worktree_root,
  undo_checkpoint_id, checkpoint_ids_json, exclusion_ids_json, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        ).run(
          input.id,
          input.threadId,
          input.targetTurnId,
          input.scope,
          input.worktreeRoot,
          input.undoCheckpointId,
          JSON.stringify(input.checkpointIds),
          JSON.stringify(cleared),
          at,
        );
        if (input.scope === 'both') {
          const hide = db.query(
            'INSERT INTO thread_rewind_turns (rewind_id, turn_id) VALUES (?1, ?2)',
          );
          for (const turnId of input.hiddenTurnIds) hide.run(input.id, turnId);
        }
        const row = byId.get(input.id);
        if (!row) throw new DbError('malformed', 'rewind insert failed');
        return toRewind(row);
      })();
    },
    getUndoableRewind({ threadId }) {
      const row = newest.get(threadId);
      if (!row || row.undone_at !== null || row.expired_at !== null) return null;
      return row.undo_checkpoint_id === null ? null : toRewind(row);
    },
    markRewindUndone({ id }) {
      return db.transaction(() => {
        const at = now();
        const row = byId.get(id);
        if (!row || row.undone_at !== null || row.expired_at !== null) return false;
        db.query(
          'UPDATE thread_rewinds SET undone_at = ?1 WHERE id = ?2 AND undone_at IS NULL AND expired_at IS NULL',
        ).run(at, id);
        db.query(
          `UPDATE turn_checkpoints SET rewound_at = NULL, rewound_by_turn_id = NULL
WHERE checkpoint_id IN (SELECT value FROM json_each(?1))`,
        ).run(row.checkpoint_ids_json);
        // An item pruned again since then keeps its newer exclusion.
        db.query(
          `UPDATE context_exclusions SET restored_at = NULL
WHERE id IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (
  SELECT 1 FROM context_exclusions live WHERE live.restored_at IS NULL
    AND live.thread_id = context_exclusions.thread_id
    AND live.event_id = context_exclusions.event_id
    AND live.part_key = context_exclusions.part_key)`,
        ).run(row.exclusion_ids_json);
        return true;
      })();
    },
    expireRewinds({ worktreeRoots }) {
      return db
        .query(
          `UPDATE thread_rewinds SET expired_at = ?1
WHERE undone_at IS NULL AND expired_at IS NULL AND worktree_root IN (SELECT value FROM json_each(?2))`,
        )
        .run(now(), JSON.stringify(worktreeRoots)).changes;
    },
    listUndoableRewindRoots() {
      return db
        .query<{ worktree_root: string }, []>(
          `SELECT DISTINCT worktree_root FROM thread_rewinds WHERE ${UNDOABLE}`,
        )
        .all()
        .map((r) => r.worktree_root);
    },
    getUnfinishedUndo({ threadId }) {
      return (
        db
          .query<{ checkpoint_id: string }, [string]>(
            `SELECT checkpoint_id FROM turn_checkpoints c
WHERE thread_id = ?1 AND purpose = 'pre_rewind_undo'
  AND NOT EXISTS (SELECT 1 FROM thread_rewinds r WHERE r.undo_checkpoint_id = c.checkpoint_id)
ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get(threadId)?.checkpoint_id ?? null
      );
    },
    pruneUndoCheckpoints({ threadId }) {
      return db
        .query(
          `DELETE FROM turn_checkpoints WHERE thread_id = ?1 AND purpose = 'pre_rewind_undo'
  AND checkpoint_id NOT IN (SELECT checkpoint_id FROM checkpoint_rewind_attempts)
  AND checkpoint_id NOT IN (
    SELECT undo_checkpoint_id FROM thread_rewinds WHERE ${UNDOABLE})`,
        )
        .run(threadId).changes;
    },
    listThreadSnapshots({ threadId }) {
      return db
        .query<{ checkpoint_id: string; worktree_root: string; git_ref: string | null }, [string]>(
          'SELECT checkpoint_id, worktree_root, git_ref FROM turn_checkpoints WHERE thread_id = ?1',
        )
        .all(threadId)
        .map((r) => ({
          checkpointId: r.checkpoint_id,
          worktreeRoot: r.worktree_root,
          gitRef: r.git_ref,
        }));
    },
    listTurnsFrom({ threadId, turnId }) {
      if (!hasTable('turn')) return [];
      return db
        .query<{ turn_id: string }, [string, string]>(
          `SELECT turn_id FROM turn WHERE thread_id = ?1 AND ${visibleTurnSql(db, 'turn_id')}
  AND ordinal >= (SELECT ordinal FROM turn WHERE thread_id = ?1 AND turn_id = ?2)
ORDER BY ordinal`,
        )
        .all(threadId, turnId)
        .map((r) => r.turn_id);
    },
    listDeletedThreadsWithCheckpoints() {
      if (!hasTable('thread')) return [];
      return db
        .query<{ thread_id: string }, []>(
          `SELECT thread_id FROM thread WHERE deleted_at IS NOT NULL
  AND thread_id IN (SELECT thread_id FROM turn_checkpoints)`,
        )
        .all()
        .map((r) => r.thread_id);
    },
  };
}
