import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';

const OWNER = 'owner-1';

function setup() {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  let clock = 1_700_000_000_000;
  const now = () => ++clock;
  return { db, turns: createTurnStore(db, now), ops: createThreadOpsStore(db, now) };
}

const row = (db: Database, threadId: string) =>
  db
    .query<{ kind: string; parent_thread_id: string | null }, [string]>(
      'SELECT kind, parent_thread_id FROM thread WHERE thread_id = ?1',
    )
    .get(threadId);

describe('side threads (thread.kind = side)', () => {
  test('a side thread leaves the sessions list and search; sessions stay', async () => {
    const { db, turns, ops } = setup();
    const main = await turns.createThread({ principalId: OWNER, title: 'Main', commandId: 'c-1' });
    const side = await turns.createThread({
      principalId: OWNER,
      title: 'Side chat',
      commandId: 'c-2',
    });
    expect(row(db, side.threadId)?.kind).toBe('session');

    ops.markSideThread({
      principalId: OWNER,
      threadId: side.threadId,
      parentThreadId: main.threadId,
    });
    expect(row(db, side.threadId)).toEqual({ kind: 'side', parent_thread_id: main.threadId });

    const ids = ops
      .listThreads({ principalId: OWNER, cursor: null, limit: 50 })
      .items.map((item) => item.threadId);
    expect(ids).toEqual([main.threadId]);

    for (const [threadId, title] of [
      [main.threadId, 'Main'],
      [side.threadId, 'Side chat'],
    ] as const) {
      ops.upsertSearchDoc({
        sourceId: `th:${threadId}`,
        kind: 'turn',
        threadId,
        title,
        body: 'needle words here',
      });
    }
    const hits = ops.search({ principalId: OWNER, text: 'needle', limit: 10 });
    expect(hits.map((hit) => hit.threadId)).toEqual([main.threadId]);
    db.close();
  });

  test('a parent that is not one of the owner’s threads is dropped, and marking is idempotent', async () => {
    const { db, turns, ops } = setup();
    const side = await turns.createThread({ principalId: OWNER, title: 'Side', commandId: 'c-1' });
    const theirs = await turns.createThread({
      principalId: 'someone-else',
      title: 'Theirs',
      commandId: 'c-2',
    });
    ops.markSideThread({
      principalId: OWNER,
      threadId: side.threadId,
      parentThreadId: theirs.threadId,
    });
    ops.markSideThread({
      principalId: OWNER,
      threadId: side.threadId,
      parentThreadId: side.threadId,
    });
    expect(row(db, side.threadId)).toEqual({ kind: 'side', parent_thread_id: null });
    expect(() =>
      ops.markSideThread({
        principalId: 'someone-else',
        threadId: side.threadId,
        parentThreadId: null,
      }),
    ).toThrow(/not_found|not found/i);
    db.close();
  });

  test('a side thread can still be deleted like any thread', async () => {
    const { db, turns, ops } = setup();
    const side = await turns.createThread({ principalId: OWNER, title: 'Side', commandId: 'c-1' });
    ops.markSideThread({ principalId: OWNER, threadId: side.threadId, parentThreadId: null });
    ops.deleteThread({ principalId: OWNER, threadId: side.threadId, commandId: 'c-2' });
    expect(() =>
      ops.markSideThread({ principalId: OWNER, threadId: side.threadId, parentThreadId: null }),
    ).toThrow(/not_found|not found/i);
    db.close();
  });
});
