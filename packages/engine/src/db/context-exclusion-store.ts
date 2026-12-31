import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type { ContextExclusionState, ContextRecallPolicy } from '@usagii/shared';
import { type ContextExclusion, sameItemSql } from '../context/exclusions';
import { DbError } from './errors';
import { isTurnHidden } from './visible-turns';

interface ExclusionRow {
  id: string;
  thread_id: string;
  event_id: string;
  part_key: string;
  state: ContextExclusionState;
  recall_policy: ContextRecallPolicy;
  unpinned: number;
  token_saved_est: number;
  reason: string | null;
  created_at: number;
}

const toExclusion = (row: ExclusionRow): ContextExclusion => ({
  id: row.id,
  threadId: row.thread_id,
  eventId: row.event_id,
  partKey: row.part_key,
  state: row.state,
  recallPolicy: row.recall_policy,
  unpinned: row.unpinned === 1,
  tokenSavedEst: row.token_saved_est,
  reason: row.reason,
  createdAt: row.created_at,
});

/** What names one pruned item. */
interface ExclusionKey {
  readonly threadId: string;
  readonly eventId: string;
  readonly partKey: string;
}

export interface ContextExclusionStore {
  /** The thread's live exclusions, oldest first. */
  listContextExclusions(input: { readonly threadId: string }): ContextExclusion[];
  /** Prunes an item, or changes how it is pruned when it already is; an unpinned item stays so. */
  putContextExclusion(
    input: ExclusionKey & {
      readonly state: ContextExclusionState;
      readonly recallPolicy: ContextRecallPolicy;
      readonly unpinned: boolean;
      readonly tokenSavedEst: number;
      readonly reason?: string;
    },
  ): ContextExclusion;
  /** Puts an item back; returns the exclusion it ended, `null` when there was none. */
  endContextExclusion(input: ExclusionKey): ContextExclusion | null;
  /** Makes every staged exclusion of the thread active and returns those. */
  activateStagedExclusions(input: { readonly threadId: string }): ContextExclusion[];
  /** True when the turn was rewound or has an active `block_recall` exclusion in `threadId`. */
  isTurnRecallBlocked(input: {
    readonly threadId: string;
    readonly turnId?: string | null;
  }): boolean;
}

/**
 * @primitive ContextExclusionStore (`createContextExclusionStore`)
 * @invariants
 * - At most one live exclusion per item (`context_exclusions_live`). Restoring sets `restored_at`;
 *   rows are never deleted, and no event is ever changed.
 * - An event of another thread is refused.
 * @consumers `createContextStore` (`contextOp`), `ContextItems`,
 *   `packages/engine/test/context-exclusions.test.ts`
 */
export function createContextExclusionStore(
  db: Database,
  now: () => number,
): ContextExclusionStore {
  const LIVE = 'thread_id = ?1 AND restored_at IS NULL';
  return {
    listContextExclusions({ threadId }) {
      if (!hasExclusions(db)) return [];
      return db
        .query<ExclusionRow, [string]>(
          `SELECT * FROM context_exclusions WHERE ${LIVE} ORDER BY created_at, rowid`,
        )
        .all(threadId)
        .map(toExclusion);
    },
    putContextExclusion(input) {
      const { threadId, eventId, partKey } = input;
      const known = db
        .query<{ one: number }, [string, string]>(
          'SELECT 1 AS one FROM event_log WHERE thread_id = ?1 AND event_id = ?2',
        )
        .get(threadId, eventId);
      if (!known) throw new DbError('not_found', 'event not found');
      const row = db
        .query<
          ExclusionRow,
          [string, string, string, string, string, string, number, number, string | null, number]
        >(
          `INSERT INTO context_exclusions (id, thread_id, event_id, part_key, state, recall_policy,
  unpinned, token_saved_est, reason, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT(thread_id, event_id, part_key) WHERE restored_at IS NULL DO UPDATE SET
  state = excluded.state, recall_policy = excluded.recall_policy,
  unpinned = max(unpinned, excluded.unpinned),
  token_saved_est = excluded.token_saved_est, reason = excluded.reason
RETURNING *`,
        )
        .get(
          randomUUID(),
          threadId,
          eventId,
          partKey,
          input.state,
          input.recallPolicy,
          input.unpinned ? 1 : 0,
          Math.max(0, Math.round(input.tokenSavedEst)),
          input.reason ?? null,
          now(),
        );
      if (!row) throw new DbError('malformed', 'exclusion insert failed');
      return toExclusion(row);
    },
    endContextExclusion({ threadId, eventId, partKey }) {
      const row = db
        .query<ExclusionRow, [string, string, string, number]>(
          `UPDATE context_exclusions SET restored_at = ?4
WHERE ${LIVE} AND event_id = ?2 AND part_key = ?3 RETURNING *`,
        )
        .get(threadId, eventId, partKey, now());
      return row ? toExclusion(row) : null;
    },
    activateStagedExclusions({ threadId }) {
      return db
        .query<ExclusionRow, [string]>(
          `UPDATE context_exclusions SET state = 'active' WHERE ${LIVE} AND state = 'staged' RETURNING *`,
        )
        .all(threadId)
        .map(toExclusion);
    },
    isTurnRecallBlocked({ threadId, turnId }) {
      if (turnId && isTurnHidden(db, turnId)) return true;
      return isArtifactRecallBlocked(db, threadId, turnId);
    },
  };
}

function hasExclusions(db: Database): boolean {
  return (
    db
      .query<{ one: number }, []>(
        "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'context_exclusions'",
      )
      .get() !== null
  );
}

/**
 * SQL condition on event `alias`: false when the user pruned its whole item and does not want the
 * agent to look it up either. Parts of a message: {@link blockedPromptParts}.
 */
export function recallAllowedSql(db: Database, alias: string): string {
  if (!hasExclusions(db)) return '1 = 1';
  return `NOT EXISTS (
    SELECT 1 FROM context_exclusions x
    JOIN event_log pruned ON pruned.thread_id = x.thread_id AND pruned.event_id = x.event_id
    WHERE x.thread_id = ${alias}.thread_id AND x.restored_at IS NULL AND x.part_key = ''
      AND x.recall_policy = 'block_recall' AND ${sameItemSql('pruned', alias)})`;
}

/** Per event id, the parts of a message the agent may not look up. */
export function blockedPromptParts(
  db: Database,
  threadId: string,
): ReadonlyMap<string, readonly ContextExclusion[]> {
  const byEvent = new Map<string, ContextExclusion[]>();
  if (!hasExclusions(db)) return byEvent;
  const rows = db
    .query<ExclusionRow, [string]>(
      `SELECT * FROM context_exclusions WHERE thread_id = ?1 AND restored_at IS NULL
  AND part_key <> '' AND recall_policy = 'block_recall'`,
    )
    .all(threadId);
  for (const row of rows) {
    byEvent.set(row.event_id, [...(byEvent.get(row.event_id) ?? []), toExclusion(row)]);
  }
  return byEvent;
}

/**
 * True when the artifact's originating turn has an active `block_recall` exclusion in `threadId`.
 * An artifact without a known turn could belong to any item, so any such exclusion blocks it.
 */
export function isArtifactRecallBlocked(
  db: Database,
  threadId: string,
  sourceTurnId?: string | null,
): boolean {
  if (!hasExclusions(db)) return false;
  const row = db
    .query<{ one: number }, [string, string | null]>(
      `SELECT 1 AS one
       FROM context_exclusions x
       JOIN event_log ev ON ev.thread_id = x.thread_id AND ev.event_id = x.event_id
       WHERE x.thread_id = ?1
         AND x.restored_at IS NULL
         AND x.part_key = ''
         AND x.recall_policy = 'block_recall'
         AND (?2 IS NULL OR ev.turn_id = ?2)
       LIMIT 1`,
    )
    .get(threadId, sourceTurnId ?? null);
  return row !== null;
}
