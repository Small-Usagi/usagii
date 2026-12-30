import type { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { threadsWithOpenTurns } from '../src/db/open-turn-threads';
import { createTurnStore } from '../src/db/turn-store';
import { memoryDb } from './helpers';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

/** Writes journal rows only: no `thread` or `turn` projection exists for them. */
function journal(
  db: Database,
  threadId: string,
  rows: readonly [string, string | null, string?][],
) {
  for (const [kind, turnId, actor = ME] of rows) {
    db.run(
      `INSERT INTO event_log (event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
         actor_id, preset_id, preset_version, idempotency_key, created_at)
       SELECT ?1, ?2, ?3, n, ?4, 1, '{}', ?5, 'builder', 1, 'k' || n, 1
         FROM (SELECT COALESCE(MAX(thread_rev), 0) + 1 AS n FROM event_log WHERE thread_id = ?2)`,
      [crypto.randomUUID(), threadId, turnId, kind, actor],
    );
  }
}

function seed(db: Database): void {
  journal(db, 't5-open-last', [
    ['turn.started', 'e1'],
    ['turn.ended', 'e1'],
    ['turn.started', 'e2'],
  ]);
  journal(db, 't1-two-open', [
    ['turn.started', 'a1'],
    ['turn.started', 'a2'],
    ['turn.ended', 'a3'],
    ['turn.started', 'a4'],
    ['turn.ended', 'a4'],
  ]);
  journal(db, 't2-closed', [
    ['turn.started', 'b1'],
    ['text.range', 'b1'],
    ['turn.ended', 'b1'],
  ]);
  journal(db, 't3-other-only', [['turn.started', 'c1', OTHER]]);
  // The open turn is someone else's, but the thread holds an event of this principal.
  journal(db, 't4-mixed', [
    ['thread.created', null],
    ['turn.started', 'd1', OTHER],
  ]);
  journal(db, 't6-no-turns', [['thread.created', null]]);
}

describe('threadsWithOpenTurns', () => {
  test('finds every open turn from the journal alone, in thread order', () => {
    const db = memoryDb({ foreignKeys: true });
    try {
      seed(db);
      expect(threadsWithOpenTurns(db, ME)).toEqual(['t1-two-open', 't4-mixed', 't5-open-last']);
      expect(threadsWithOpenTurns(db, OTHER)).toEqual(['t3-other-only', 't4-mixed']);
    } finally {
      db.close();
    }
  });

  test('recovery closes exactly the open turns, once', async () => {
    const db = memoryDb({ foreignKeys: true });
    try {
      seed(db);
      const before =
        db.query<{ n: number }, []>('SELECT MAX(seq) AS n FROM event_log').get()?.n ?? 0;
      const store = createTurnStore(db, () => 1);
      expect(await store.recoverOpenTurns(ME)).toBe(4);
      expect(
        db
          .query<{ kind: string; turn_id: string }, [number]>(
            'SELECT kind, turn_id FROM event_log WHERE seq > ?1 ORDER BY seq',
          )
          .all(before),
      ).toEqual(['a1', 'a2', 'd1', 'e2'].map((turn_id) => ({ kind: 'turn.ended', turn_id })));
      expect(await store.recoverOpenTurns(ME)).toBe(0);
      expect(threadsWithOpenTurns(db, ME)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
