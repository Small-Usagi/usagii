import { afterEach, expect, test } from 'bun:test';
import type { StoredHandoffPacket } from '../src/db/acp-store';
import { liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

type Live = Awaited<ReturnType<typeof liveChat>>;
const open: Live[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

async function newChat() {
  const live = await liveChat({ root: temps.make('usagii-lifetime-') });
  open.push(live);
  return live;
}

test('a summary keeps the spilled output of the turns it does not replace', async () => {
  const { chat, db, worker, threadId, send } = await newChat();
  const spill = async (turnId: string) =>
    (
      await worker.contextOp<{ artifactId?: string }>('spillToolOutput', {
        threadId,
        turnId,
        toolName: 'terminal_exec',
        rawText: `${turnId}\n${'a long line of output\n'.repeat(2_000)}`,
        exitCode: 0,
      })
    ).artifactId ?? '';
  const turns: string[] = [];
  const artifacts: string[] = [];
  for (const prompt of ['one', 'two', 'three', 'four', 'five', 'six']) {
    const turnId = await send(prompt);
    turns.push(turnId);
    artifacts.push(await spill(turnId));
    await Bun.sleep(3);
  }
  // An update of the first turn that is written last must not take the kept turns' output along.
  db.run(
    `INSERT INTO event_log (event_id, thread_id, turn_id, thread_rev, kind, actor_id, preset_id, preset_version, idempotency_key, payload_v, payload_json, created_at)
     SELECT 'late', thread_id, ?2, MAX(thread_rev) + 1, 'tool.update', 'builder', 'builder', 1, 'late', 1, '{}', ?3
     FROM event_log WHERE thread_id = ?1`,
    [threadId, turns[0] ?? '', Date.now() + 1_000],
  );
  expect(await chat.runManualCompaction(threadId)).toMatchObject({ compacted: true });
  const left = db
    .query<{ id: string }, []>('SELECT artifact_id AS id FROM ephemeral_tool_artifacts')
    .all()
    .map(({ id }) => id);
  expect(left.sort()).toEqual(artifacts.slice(2).sort());
});

test('once a turn used its replay, one made for a message that never started is dropped', async () => {
  const { worker, threadId } = await newChat();
  const packet = (packetId: string) =>
    worker.acpOp<StoredHandoffPacket>('saveHandoffPacket', {
      packetId,
      threadId,
      sourceRoute: 'acp',
      sourceHarnessId: 'opencode',
      targetRoute: 'acp',
      targetHarnessId: 'gemini-cli',
      digest: 'd'.repeat(64),
      prefixHash: 'p'.repeat(64),
      selectedCount: 1,
      omittedCount: 0,
      packetJson: '{}',
    });
  const pending = () =>
    worker.acpOp<StoredHandoffPacket | null>('getLatestPendingHandoff', { threadId });
  await packet('first');
  await packet('second');
  expect((await pending())?.packetId).toBe('second');
  // The first message won the race, so its turn used the packet that the second one replaced.
  await worker.acpOp('markHandoffConsumed', { packetId: 'first', threadId, turnId: 'turn-1' });
  expect(await pending()).toBeNull();
});

test('a stop while the session was still opening keeps its handoff for the next message', async () => {
  const { agentTurns, onTurn, send } = await newChat();
  await send('one');
  onTurn(() => null);
  await send('two', 'gemini-cli');
  onTurn(() => []);
  await send('three', 'gemini-cli');
  await send('four', 'gemini-cli');
  const [first, stopped, retried, next] = agentTurns;
  expect(first?.handoffPrefix).toBeUndefined();
  expect(stopped?.handoffPrefix).toBeTruthy();
  // The stopped session is empty, so the next message opens a new one and hands over again.
  expect(retried?.resumeSessionId).toBeUndefined();
  expect(retried?.handoffPrefix).toBeTruthy();
  expect(next?.resumeSessionId).toBe(retried?.sessionId);
  expect(next?.handoffPrefix).toBeUndefined();
});

test('a chat whose first message was stopped that early does not continue the empty session', async () => {
  const { agentTurns, onTurn, send } = await newChat();
  onTurn(() => null);
  await send('one');
  onTurn(() => []);
  await send('two');
  expect(agentTurns[1]?.resumeSessionId).toBeUndefined();
});
