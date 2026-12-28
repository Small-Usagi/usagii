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

  test('createThread with side makes a side thread in the create itself, journaled', async () => {
    const { db, turns, ops } = setup();
    const main = await turns.createThread({ principalId: OWNER, title: 'Main', commandId: 'c-1' });
    const theirs = await turns.createThread({
      principalId: 'someone-else',
      title: 'Theirs',
      commandId: 'c-2',
    });
    const side = await turns.createThread({
      principalId: OWNER,
      title: 'Side chat',
      commandId: 'c-3',
      side: { parentThreadId: main.threadId },
    });
    const orphan = await turns.createThread({
      principalId: OWNER,
      title: 'Side chat',
      commandId: 'c-4',
      side: { parentThreadId: theirs.threadId },
    });
    expect(row(db, side.threadId)).toEqual({ kind: 'side', parent_thread_id: main.threadId });
    // Another owner's thread is never kept as the parent.
    expect(row(db, orphan.threadId)).toEqual({ kind: 'side', parent_thread_id: null });
    expect(
      ops.listThreads({ principalId: OWNER, cursor: null, limit: 50 }).items.map((i) => i.threadId),
    ).toEqual([main.threadId]);
    // The marker is in the event itself, so the log says what the row is.
    const created = db
      .query<{ payload_json: string }, [string]>(
        "SELECT payload_json FROM event_log WHERE thread_id = ?1 AND kind = 'thread.created'",
      )
      .get(side.threadId);
    expect(JSON.parse(created?.payload_json ?? '{}')).toEqual({
      title: 'Side chat',
      kind: 'side',
      parentThreadId: main.threadId,
    });
    // A replayed create returns the same thread, still a side thread.
    const again = await turns.createThread({
      principalId: OWNER,
      title: 'Side chat',
      commandId: 'c-3',
      side: { parentThreadId: main.threadId },
    });
    expect(again.threadId).toBe(side.threadId);
    expect(row(db, side.threadId)?.kind).toBe('side');
    db.close();
  });

  test('the start-up sweep deletes only stale side threads with no open turn', async () => {
    const { db, turns, ops } = setup();
    const session = await turns.createThread({ principalId: OWNER, title: 'S', commandId: 'c-1' });
    const stale = await turns.createThread({ principalId: OWNER, title: 'Side', commandId: 'c-2' });
    const busy = await turns.createThread({ principalId: OWNER, title: 'Side', commandId: 'c-3' });
    const theirs = await turns.createThread({
      principalId: 'someone-else',
      title: 'Side',
      commandId: 'c-4',
    });
    for (const [principalId, threadId] of [
      [OWNER, stale.threadId],
      [OWNER, busy.threadId],
      ['someone-else', theirs.threadId],
    ] as const) {
      ops.markSideThread({ principalId, threadId, parentThreadId: null });
    }
    await turns.startTurn({
      principalId: OWNER,
      threadId: busy.threadId,
      commandId: 'c-5',
      prompt: 'still running',
      presetId: 'builder',
      route: 'fake',
    });
    const fresh = await turns.createThread({ principalId: OWNER, title: 'Side', commandId: 'c-6' });
    ops.markSideThread({ principalId: OWNER, threadId: fresh.threadId, parentThreadId: null });
    const cutoff = (
      db
        .query<{ updated_at: number }, [string]>(
          'SELECT updated_at FROM thread WHERE thread_id = ?1',
        )
        .get(fresh.threadId) as { updated_at: number }
    ).updated_at;

    expect(ops.sweepSideThreads({ principalId: OWNER, olderThan: cutoff, automated: 0 })).toBe(1);
    const deleted = (threadId: string) =>
      db
        .query<{ deleted_at: number | null }, [string]>(
          'SELECT deleted_at FROM thread WHERE thread_id = ?1',
        )
        .get(threadId)?.deleted_at ?? null;
    expect(deleted(stale.threadId)).not.toBeNull();
    // Kept: a session, a side thread with an open turn, one touched since the cutoff, another owner's.
    for (const threadId of [session.threadId, busy.threadId, fresh.threadId, theirs.threadId]) {
      expect(deleted(threadId)).toBeNull();
    }
    // A second sweep finds nothing left to do.
    expect(ops.sweepSideThreads({ principalId: OWNER, olderThan: cutoff, automated: 0 })).toBe(0);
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
