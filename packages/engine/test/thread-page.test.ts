import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  PROTOCOL_VERSION,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import { createCheckpointStore } from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';

const OWNER = 'owner-1';
const open: Database[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
});

async function setup(rowCount: number, output = 'x') {
  const db = new Database(':memory:');
  open.push(db);
  runMigrations(db, MIGRATIONS);
  let clock = 1_700_000_000_000;
  const now = () => ++clock;
  const turns = createTurnStore(db, now);
  const ops = createThreadOpsStore(db, now);
  const thread = async (title: string) =>
    (await turns.createThread({ principalId: OWNER, title, commandId: `c-${title}` })).threadId;
  const threadId = await thread('main');
  const other = await thread('other');
  const add = (id: string, n: number): void => {
    ops.appendInlineShellRun({
      principalId: OWNER,
      threadId: id,
      runId: `${id}-${n}`,
      payload: { n, output },
    });
  };
  // Two threads that grow together: neither has consecutive cursors.
  for (let n = 1; n < rowCount; n += 1) {
    add(threadId, n);
    add(other, n);
  }
  const page = (input: Partial<Parameters<typeof ops.openThreadFull>[0]>) =>
    ops.openThreadFull({ principalId: OWNER, threadId, afterSeq: null, limit: 256, ...input });
  return { db, now, turns, ops, threadId, page };
}

const seqs = (rows: readonly { readonly seq: string }[]) => rows.map((row) => Number(row.seq));

describe('thread pages', () => {
  test('forwards and backwards both return every row once, in ascending order', async () => {
    const { page } = await setup(600);
    const forward: number[] = [];
    let after: string | null = null;
    do {
      const next: ReturnType<typeof page> = page({ afterSeq: after, limit: 100 });
      expect(next.prevBeforeSeq).toBeUndefined();
      forward.push(...seqs(next.rows));
      after = next.nextAfterSeq;
    } while (after);

    const backward: number[] = [];
    let before: string | null | undefined = null;
    while (before !== undefined) {
      const next: ReturnType<typeof page> = page({ beforeSeq: before, limit: 100 });
      expect(next.nextAfterSeq).toBeNull();
      backward.unshift(...seqs(next.rows));
      before = next.prevBeforeSeq ?? undefined;
    }
    expect(forward).toHaveLength(600);
    expect(forward).toEqual([...forward].sort((a, b) => a - b));
    expect(backward).toEqual(forward);
  });

  test('a page of large rows stops early and says that there is more', async () => {
    const { page } = await setup(20, 'x'.repeat(200_000));
    const newest = page({ beforeSeq: null });
    expect(newest.rows.length).toBeGreaterThan(0);
    expect(newest.rows.length).toBeLessThan(10);
    expect(newest.prevBeforeSeq).toBe(newest.rows[0]?.seq);
    const first = page({});
    expect(first.nextAfterSeq).toBe(first.rows.at(-1)?.seq as string);
  });

  test('refuses a cursor that is none', async () => {
    const { page } = await setup(3);
    expect(() => page({ beforeSeq: 'nope' })).toThrow();
    expect(() => page({ afterSeq: '-1' })).toThrow();
  });

  test('carries the parts of its turns, and shows when a rewind changes the thread', async () => {
    const { db, now, turns, ops, threadId, page } = await setup(2);
    const checkpoints = createCheckpointStore(db, now);
    const start = async (n: number) => {
      const { turnId } = await turns.startTurn({
        principalId: OWNER,
        threadId,
        commandId: `t-${n}`,
        prompt: `turn ${n}`,
        presetId: 'builder',
        route: 'acp',
      });
      db.query("UPDATE turn SET status = 'completed' WHERE turn_id = ?1").run(turnId);
      return turnId;
    };
    const kept = await start(1);
    const hidden = await start(2);
    ops.saveMessageParts({
      principalId: OWNER,
      threadId,
      turnId: kept,
      parts: [{ kind: 'text', text: 'hello' }],
      profile: 'default',
    });
    const read = () => page({ beforeSeq: null, withParts: true, profile: 'default' });

    const before = read();
    expect(before.turnParts).toEqual([
      { turnId: kept, parts: [{ ordinal: 0, kind: 'text', text: 'hello' }] },
    ]);
    const wire = {
      v: PROTOCOL_VERSION as 1,
      id: 'snap',
      type: 'thread.snapshot' as const,
      payload: before,
    };
    expect(decodeMessage(encodeMessage(wire)).type).toBe('thread.snapshot');
    // The longest message that can be sent must not keep its chat from opening.
    ops.saveMessageParts({
      principalId: OWNER,
      threadId,
      turnId: kept,
      parts: [{ kind: 'text', text: 'x'.repeat(USER_TURN_PROMPT_MAX_BYTES) }],
      profile: 'default',
    });
    expect(decodeMessage(encodeMessage({ ...wire, payload: read() })).type).toBe('thread.snapshot');

    const rewind = checkpoints.recordRewind({
      id: crypto.randomUUID(),
      threadId,
      targetTurnId: hidden,
      scope: 'both',
      worktreeRoot: 'C:\\work',
      undoCheckpointId: null,
      checkpointIds: [],
      hiddenTurnIds: [hidden],
      rewoundByTurnId: hidden,
    });
    const rewound = read();
    expect(rewound.rows.some((row) => row.turnId === hidden)).toBe(false);
    expect(rewound.rewindRev).not.toBe(before.rewindRev);
    // The cursor may name a hidden row.
    const hiddenSeq = before.rows.find((row) => row.turnId === hidden)?.seq ?? '';
    expect(page({ beforeSeq: hiddenSeq }).rows.at(-1)?.turnId).toBe(kept);
    void rewind;
  });
});
