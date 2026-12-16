import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { createChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';

const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TURN_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TURN_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const BLOCK = 'openui-blk-1';

type Patch = PayloadOf<'ui_spec_patch'>;

async function sessionWithBlock() {
  let emit: ((payload: Patch, frameId?: string) => void) | undefined;
  const ipc: ChatSessionIpc = {
    ...createNoopChatIpc(),
    subscribeGenUi: (listener) => {
      emit = listener;
      return () => {
        emit = undefined;
      };
    },
  };
  const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
  await session.selectThread(THREAD);
  const send = (turnId: string, source: string, isComplete: boolean) =>
    emit?.({
      threadId: THREAD,
      turnId,
      blockId: BLOCK,
      sourceTier: 'frontier-spec',
      patches: [{ op: 'add', path: '/state/openuiSource', value: source }],
      isComplete,
    });
  send(TURN_1, 'root = Text("v1")', true);
  return { session, send };
}

describe('GenUI edit revision lock', () => {
  test('a later turn editing a block marks it revising until the edit completes', async () => {
    const { session, send } = await sessionWithBlock();
    const block = () => session.genUiBlocksForTurn?.(TURN_1).find((b) => b.blockId === BLOCK);
    expect(block()?.revisingTurnId).toBeUndefined();

    send(TURN_2, 'root = Text("v2 partial")', false);
    expect(block()?.revisingTurnId).toBe(TURN_2);
    // The edit stays on its owning turn: no second copy appears under the editing turn.
    expect(session.genUiBlocksForTurn?.(TURN_2).some((b) => b.blockId === BLOCK)).toBe(false);

    send(TURN_2, 'root = Text("v2")', true);
    expect(block()?.revisingTurnId).toBeUndefined();
    expect(block()?.isComplete).toBe(true);
  });

  test('a patch from the owning turn never sets a revision', async () => {
    const { session, send } = await sessionWithBlock();
    send(TURN_1, 'root = Text("v1b")', false);
    const block = session.genUiBlocksForTurn?.(TURN_1).find((b) => b.blockId === BLOCK);
    expect(block?.revisingTurnId).toBeUndefined();
  });
});
