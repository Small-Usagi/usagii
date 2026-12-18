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

describe('GenUI live block ownership', () => {
  test('an edit that arrived while the thread was closed never leaves a stale copy', async () => {
    const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const TURN_3 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const row = (seq: number, turnId: string, kind: string, payload: unknown) => ({
      seq: String(seq),
      turnId,
      kind,
      presetId: 'builder' as const,
      presetVersion: 1,
      createdAt: seq,
      payloadJson: JSON.stringify(payload),
    });
    let emit: ((payload: Patch, frameId?: string) => void) | undefined;
    const noop = createNoopChatIpc();
    const ipc: ChatSessionIpc = {
      ...noop,
      openThread: async (threadId, afterSeq, limit) =>
        threadId !== THREAD
          ? noop.openThread(threadId, afterSeq, limit)
          : {
              threadId,
              title: 'A',
              archived: false,
              pinned: false,
              rows: [
                row(1, TURN_1, 'turn.started', { prompt: 'hi' }),
                row(2, TURN_1, 'ui.spec_patch', {
                  blockId: BLOCK,
                  sourceTier: 'frontier-spec',
                  patches: [{ op: 'add', path: '/state/openuiSource', value: 'root = Text("v1")' }],
                  isComplete: true,
                }),
                row(3, TURN_1, 'turn.ended', { status: 'completed' }),
              ],
              nextAfterSeq: null,
            },
      subscribeGenUi: (listener) => {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
      submitUiInteraction: async (input) => ({
        threadId: input.threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        actionId: input.actionId,
        status: 'ok',
      }),
    };
    const send = (turnId: string, source: string) =>
      emit?.({
        threadId: THREAD,
        turnId,
        blockId: BLOCK,
        sourceTier: 'frontier-spec',
        patches: [{ op: 'add', path: '/state/openuiSource', value: source }],
        isComplete: true,
      });
    const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
    await session.selectThread(OTHER);
    // The edit lands while another thread is open: its owner is not known yet.
    send(TURN_2, 'root = Text("v2")');
    await session.selectThread(THREAD);
    const shown = () =>
      session.genUiBlocksForTurn?.(TURN_1).find((b) => b.blockId === BLOCK)?.state.openuiSource;
    expect(shown()).toBe('root = Text("v2")');

    // A local write stores the block under its owner; a later edit must update that copy.
    await session.submitUiInteraction?.({ turnId: TURN_1, blockId: BLOCK, value: { ok: true } });
    send(TURN_3, 'root = Text("v3")');
    expect(shown()).toBe('root = Text("v3")');
  });
});
