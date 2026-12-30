import type { Database } from 'bun:sqlite';

/**
 * @primitive threadsWithOpenTurns
 * @invariants
 * - Every thread holding an event of `principalId` and a turn with a `turn.started` but no `turn.ended`
 *   event, in `thread_id` order. Read from the journal itself, so a turn without a `turn` row counts too.
 * - `NOT INDEXED` keeps it one pass in table order: no index covers `kind`, and going through the
 *   `thread_id` index would look up every row of the journal separately.
 * @consumers `packages/engine/src/db/turn-store.ts` (`recoverOpenTurns`)
 */
export function threadsWithOpenTurns(db: Database, principalId: string): string[] {
  return db
    .query<{ thread_id: string }, [string]>(
      `SELECT DISTINCT o.thread_id
         FROM (SELECT thread_id
                 FROM event_log NOT INDEXED
                WHERE kind IN ('turn.started', 'turn.ended') AND turn_id IS NOT NULL
                GROUP BY thread_id, turn_id
               HAVING MAX(kind = 'turn.started') = 1 AND MAX(kind = 'turn.ended') = 0) o
        WHERE EXISTS (SELECT 1 FROM event_log e WHERE e.thread_id = o.thread_id AND e.actor_id = ?1)
        ORDER BY o.thread_id`,
    )
    .all(principalId)
    .map((row) => row.thread_id);
}
