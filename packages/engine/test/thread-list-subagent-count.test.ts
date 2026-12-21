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

function insertRun(db: Database, runId: string, parentThreadId: string): void {
  db.run(
    `INSERT INTO subagent_runs (
       run_id, parent_thread_id, parent_turn_id, profile_id, role_kind, execution_mode, status,
       current_step, total_steps, steps_json, started_at
     ) VALUES (?1, ?2, 'turn-1', 'explore', 'explore', 'in_process', 'completed', 1, 1, '[]', 1)`,
    [runId, parentThreadId],
  );
}

describe('thread.list subagentCount', () => {
  test('counts each session’s subagent runs and leaves the field out when it has none', async () => {
    const { db, turns, ops } = setup();
    const withRuns = await turns.createThread({ principalId: OWNER, title: 'A', commandId: 'c-1' });
    const without = await turns.createThread({ principalId: OWNER, title: 'B', commandId: 'c-2' });
    insertRun(db, 'run-1', withRuns.threadId);
    insertRun(db, 'run-2', withRuns.threadId);

    const items = ops.listThreads({ principalId: OWNER, cursor: null, limit: 50 }).items;
    const byId = new Map(items.map((item) => [item.threadId, item]));
    expect(byId.get(withRuns.threadId)?.subagentCount).toBe(2);
    expect(byId.get(without.threadId)).not.toHaveProperty('subagentCount');
  });
});
