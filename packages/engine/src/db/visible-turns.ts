import type { Database } from 'bun:sqlite';

const known = new WeakSet<Database>();

function hasRewinds(db: Database): boolean {
  if (known.has(db)) return true;
  const found = db
    .query<{ one: number }, []>(
      "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'thread_rewind_turns'",
    )
    .get();
  if (found) known.add(db);
  return found !== null;
}

/**
 * @primitive visibleTurnSql
 * @invariants
 * - SQL condition that is true unless a conversation rewind that was not undone hides the turn in
 *   `turnColumn` (a column name from this codebase, never user input). Rows of no turn are visible.
 * - `event_log` and `turn` keep hidden rows, so every query that feeds the chat, the model or a
 *   summary of the thread has to add this. Queries that check stored history (open turns, replayed
 *   commands, turn numbers) must not.
 * - Always true in a database without the rewind tables.
 * @consumers `ThreadOpsStore`, `EventJournal.readPage`, `ContextStore`, `recallThreadHistory`,
 *   `searchArtifact` (through `isTurnHidden`),
 *   `packages/engine/test/rewind-store.test.ts`
 */
export function visibleTurnSql(db: Database, turnColumn: string): string {
  if (!hasRewinds(db)) return '1 = 1';
  // `NOT IN` keeps the column outside the subquery, where a bare `turn_id` would mean its own.
  return `(${turnColumn} IS NULL OR ${turnColumn} NOT IN (
    SELECT hidden_turn.turn_id FROM thread_rewind_turns hidden_turn
    JOIN thread_rewinds hidden_by ON hidden_by.id = hidden_turn.rewind_id
    WHERE hidden_by.undone_at IS NULL))`;
}

/** True while a conversation rewind hides `turnId`: one lookup by the rule of {@link visibleTurnSql}. */
export function isTurnHidden(db: Database, turnId: string): boolean {
  return (
    db
      .query<{ one: number }, [string]>(
        `SELECT 1 AS one FROM (SELECT ?1 AS id) t WHERE ${visibleTurnSql(db, 't.id')}`,
      )
      .get(turnId) === null
  );
}
