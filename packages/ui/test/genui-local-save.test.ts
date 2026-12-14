import './setup-dom';
import { describe, expect, test } from 'bun:test';
import type { JsonPatchOp } from '@usagii/shared';
import { createChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';

const THREAD_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THREAD_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BLOCK = 'openui-blk-1';

type Submit = PayloadOf<'ui_interaction_submit'>;

/**
 * A session with one live OpenUI block on THREAD_A. `decide` answers each save: `true` saves it,
 * `false` rejects it, a promise holds it until it resolves.
 */
async function sessionWithBlock(decide: (input: Submit) => boolean | Promise<boolean>) {
  let emit: ((payload: PayloadOf<'ui_spec_patch'>, frameId?: string) => void) | undefined;
  const submits: Submit[] = [];
  const ipc: ChatSessionIpc = {
    ...createNoopChatIpc(),
    subscribeGenUi: (listener) => {
      emit = listener;
      return () => {
        emit = undefined;
      };
    },
    submitUiInteraction: async (input) => {
      submits.push(input);
      const ok = await decide(input);
      const ids = {
        threadId: input.threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        actionId: input.actionId,
      };
      return ok ? { ...ids, status: 'ok' } : { ...ids, status: 'rejected', code: 'invalid_value' };
    },
  };
  const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
  await session.selectThread(THREAD_A);
  emit?.(
    {
      threadId: THREAD_A,
      turnId: TURN,
      blockId: BLOCK,
      sourceTier: 'frontier-spec',
      patches: [
        { op: 'add', path: '/state/openuiSource', value: 'root = Text("hi")' },
        { op: 'add', path: '/state/openuiVars', value: { note: '', done: false } },
      ],
      isComplete: true,
    },
    'frame-1',
  );
  const block = () => session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK);
  expect(block()).toBeDefined();
  return { session, submits, block };
}

const op = (name: string, value: unknown): JsonPatchOp => ({
  op: 'add',
  path: `/state/openuiVars/${name}`,
  value,
});
const paths = (submit: Submit | undefined): string[] =>
  submit?.interaction.kind === 'local' ? submit.interaction.patches.map((p) => p.path) : [];

describe('chat-session local GenUI saves', () => {
  test('a failed field keeps the save warning after another field saves, and Retry sends only it', async () => {
    const { session, submits, block } = await sessionWithBlock((input) => {
      return !paths(input).includes('/state/openuiVars/note') || submits.length > 2;
    });
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      expect(await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'x')] })).toBe(
        false,
      );
      expect(block()?.localSaveError).toBe(true);
      expect(await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('done', true)] })).toBe(
        true,
      );
      // "done" saved, "note" is still unsaved, so the warning stays.
      expect(block()?.localSaveError).toBe(true);

      expect(await session.retryUiLocalSave?.(patch)).toBe(true);
      expect(paths(submits[2])).toEqual(['/state/openuiVars/note']);
      expect(block()?.localSaveError).toBeUndefined();
      // Nothing left to retry.
      expect(await session.retryUiLocalSave?.(patch)).toBe(true);
      expect(submits).toHaveLength(3);
    } finally {
      session.dispose();
    }
  });

  test('a newer save of the same field clears its failure', async () => {
    let fail = true;
    const { session, submits, block } = await sessionWithBlock(() => !fail);
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'x')] });
      expect(block()?.localSaveError).toBe(true);
      fail = false;
      await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'xy')] });
      expect(block()?.localSaveError).toBeUndefined();
      await session.retryUiLocalSave?.(patch);
      expect(submits).toHaveLength(2);
    } finally {
      session.dispose();
    }
  });

  test('a slow failure does not bring back a value a later save replaced', async () => {
    const first = Promise.withResolvers<boolean>();
    const { session, submits, block } = await sessionWithBlock((input) =>
      submits.length === 1 && paths(input)[0] === '/state/openuiVars/note' ? first.promise : true,
    );
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      const slow = session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'old')] });
      expect(await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'new')] })).toBe(
        true,
      );
      first.resolve(false);
      expect(await slow).toBe(false);
      expect(block()?.localSaveError).toBeUndefined();
      await session.retryUiLocalSave?.(patch);
      expect(submits).toHaveLength(2);
    } finally {
      session.dispose();
    }
  });

  test('a field saved under a parent whose save failed sends the parent first', async () => {
    const { session, submits } = await sessionWithBlock(
      (input) => !(submits.length === 1 && paths(input)[0] === '/state/openuiVars'),
    );
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      await session.dispatchUiLocalPatch?.({
        ...patch,
        patches: [{ op: 'add', path: '/state/openuiVars', value: { note: 'a', done: false } }],
      });
      await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('done', true)] });
      expect(paths(submits[1])).toEqual(['/state/openuiVars', '/state/openuiVars/done']);
    } finally {
      session.dispose();
    }
  });

  test("saves go to the block's own thread after the user switches threads", async () => {
    const { session, submits } = await sessionWithBlock(() => true);
    try {
      await session.selectThread(THREAD_B);
      expect(
        await session.dispatchUiLocalPatch?.({
          threadId: THREAD_A,
          turnId: TURN,
          blockId: BLOCK,
          patches: [op('note', 'late')],
        }),
      ).toBe(true);
      expect(submits.map((s) => s.threadId)).toEqual([THREAD_A]);
    } finally {
      session.dispose();
    }
  });
});
