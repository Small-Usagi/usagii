import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';

const OWNER = 'owner-1';

function setup() {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  let clock = 1_700_000_000_000;
  const now = () => ++clock;
  return { db, turns: createTurnStore(db, now), ops: createThreadOpsStore(db, now), now };
}

describe('thread.delete (soft delete)', () => {
  test('a deleted session leaves the list, reads as not found and logs thread.deleted', async () => {
    const { db, turns, ops } = setup();
    const keep = await turns.createThread({ principalId: OWNER, title: 'Keep', commandId: 'c-1' });
    const gone = await turns.createThread({ principalId: OWNER, title: 'Gone', commandId: 'c-2' });

    ops.deleteThread({ principalId: OWNER, threadId: gone.threadId, commandId: 'c-3' });

    const ids = ops
      .listThreads({ principalId: OWNER, cursor: null, limit: 50 })
      .items.map((item) => item.threadId);
    expect(ids).toContain(keep.threadId);
    expect(ids).not.toContain(gone.threadId);
    expect(() =>
      ops.pinThread({
        principalId: OWNER,
        threadId: gone.threadId,
        pinned: true,
        commandId: 'c-4',
      }),
    ).toThrow(/not_found|not found/i);
    const kinds = db
      .query<{ kind: string }, [string]>('SELECT kind FROM event_log WHERE thread_id = ?1')
      .all(gone.threadId)
      .map((row) => row.kind);
    expect(kinds).toContain('thread.deleted');
    db.close();
  });

  test('the same command id is idempotent and another owner cannot delete', async () => {
    const { db, turns, ops } = setup();
    const t = await turns.createThread({ principalId: OWNER, title: 'Mine', commandId: 'c-1' });
    expect(() =>
      ops.deleteThread({ principalId: 'someone-else', threadId: t.threadId, commandId: 'c-x' }),
    ).toThrow(/not_found|not found|forbidden/i);
    const first = ops.deleteThread({ principalId: OWNER, threadId: t.threadId, commandId: 'c-2' });
    const again = ops.deleteThread({ principalId: OWNER, threadId: t.threadId, commandId: 'c-2' });
    expect(again).toEqual(first);
    db.close();
  });

  test('a command id that deleted one session cannot be reused to report another as deleted', async () => {
    const { db, turns, ops } = setup();
    const a = await turns.createThread({ principalId: OWNER, title: 'A', commandId: 'c-1' });
    const b = await turns.createThread({ principalId: OWNER, title: 'B', commandId: 'c-2' });
    ops.deleteThread({ principalId: OWNER, threadId: a.threadId, commandId: 'c-3' });
    expect(() =>
      ops.deleteThread({ principalId: OWNER, threadId: b.threadId, commandId: 'c-3' }),
    ).toThrow(/another operation/);
    const ids = ops
      .listThreads({ principalId: OWNER, cursor: null, limit: 50 })
      .items.map((item) => item.threadId);
    expect(ids).toContain(b.threadId);
    db.close();
  });
});

describe('project.remove', () => {
  test('forgets the project record and reports whether one was removed', () => {
    const { db, now } = setup();
    const projects = createProjectStore(db, now);
    projects.upsertProject({
      projectId: 'p-1',
      name: 'One',
      rootPath: 'C:\\code\\one',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
    });
    expect(projects.removeProject({ projectId: 'p-1' })).toBe(true);
    expect(projects.getProject({ projectId: 'p-1' })).toBeNull();
    expect(projects.removeProject({ projectId: 'p-1' })).toBe(false);
    db.close();
  });
});
