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

const RUN = {
  runId: 'cb:turn-1:0:n1',
  command: 'git status --short',
  cwd: '/workspace/app',
  status: 'completed',
  exitCode: 0,
  output: ' M src/index.ts',
  includeInNextPrompt: true,
  attachedToTurnId: null,
};

describe('appendInlineShellRun', () => {
  test('a finished run comes back as a thread-level row in the thread snapshot', async () => {
    const { db, turns, ops } = setup();
    const { threadId } = await turns.createThread({
      principalId: OWNER,
      title: 'Shell',
      commandId: 'c-1',
    });
    ops.appendInlineShellRun({
      principalId: OWNER,
      threadId,
      runId: RUN.runId,
      payload: { ...RUN, threadId },
    });

    const snap = ops.openThreadFull({ principalId: OWNER, threadId, afterSeq: null, limit: 16 });
    const row = snap.rows.find((r) => r.kind === 'inline_shell_run');
    expect(row).toBeDefined();
    expect(row?.turnId).toBeNull();
    const payload = JSON.parse((row as { payloadJson: string }).payloadJson) as typeof RUN;
    expect(payload.runId).toBe(RUN.runId);
    expect(payload.output).toBe(' M src/index.ts');
    db.close();
  });

  test('is idempotent per runId and refuses a thread the caller does not own', async () => {
    const { db, turns, ops } = setup();
    const { threadId } = await turns.createThread({
      principalId: OWNER,
      title: 'Shell',
      commandId: 'c-1',
    });
    const input = { principalId: OWNER, threadId, runId: RUN.runId, payload: RUN };
    const first = ops.appendInlineShellRun(input);
    expect(ops.appendInlineShellRun(input)).toEqual(first);
    const count = db
      .query<{ n: number }, [string]>(
        "SELECT COUNT(*) AS n FROM event_log WHERE thread_id = ?1 AND kind = 'inline_shell_run'",
      )
      .get(threadId);
    expect(count?.n).toBe(1);
    expect(() => ops.appendInlineShellRun({ ...input, principalId: 'someone-else' })).toThrow();
    db.close();
  });
});
