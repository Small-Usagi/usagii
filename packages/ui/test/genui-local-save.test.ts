import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { GENUI_MAX_JSON_BYTES, type JsonPatchOp } from '@usagii/shared';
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

  test('Retry of a failed parent keeps a child edit that saved after it', async () => {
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
      expect(await session.retryUiLocalSave?.(patch)).toBe(true);
      const retried = submits[2]?.interaction;
      expect(retried?.kind === 'local' ? retried.patches : []).toEqual([
        { op: 'add', path: '/state/openuiVars', value: { note: 'a', done: true } },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a batch waiting behind an earlier one is dropped once a later edit of its field saves', async () => {
    const first = Promise.withResolvers<boolean>();
    const { session, submits } = await sessionWithBlock(() =>
      submits.length === 1 ? first.promise : true,
    );
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      const big = 'x'.repeat(40_000);
      // Too large for one batch together, so `risks` waits behind `notes`.
      const slow = session.dispatchUiLocalPatch?.({
        ...patch,
        patches: [op('notes', big), op('risks', `${big}-old`)],
      });
      expect(
        await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('risks', 'new')] }),
      ).toBe(true);
      first.resolve(true);
      expect(await slow).toBe(true);
      const sentRisks = submits.flatMap((s) =>
        s.interaction.kind === 'local'
          ? s.interaction.patches.filter((p) => p.path === '/state/openuiVars/risks')
          : [],
      );
      expect(sentRisks).toEqual([op('risks', 'new')]);
    } finally {
      session.dispose();
    }
  });

  test('a save that fails after the user leaves the thread still shows its warning on return', async () => {
    const held = Promise.withResolvers<boolean>();
    const { session, block } = await sessionWithBlock(() => held.promise);
    try {
      const pending = session.dispatchUiLocalPatch?.({
        threadId: THREAD_A,
        turnId: TURN,
        blockId: BLOCK,
        patches: [op('note', 'x')],
      });
      await session.selectThread(THREAD_B);
      held.resolve(false);
      expect(await pending).toBe(false);
      await session.selectThread(THREAD_A);
      expect(block()?.localSaveError).toBe(true);
    } finally {
      session.dispose();
    }
  });

  test('a save sent after the user leaves the thread shows its value on return', async () => {
    const { session, block } = await sessionWithBlock(() => true);
    try {
      await session.dispatchUiLocalPatch?.({
        threadId: THREAD_A,
        turnId: TURN,
        blockId: BLOCK,
        patches: [op('note', 'old')],
      });
      await session.selectThread(THREAD_B);
      await session.dispatchUiLocalPatch?.({
        threadId: THREAD_A,
        turnId: TURN,
        blockId: BLOCK,
        patches: [op('note', 'new')],
      });
      await session.selectThread(THREAD_A);
      const vars = block()?.state?.openuiVars as { note?: string } | undefined;
      expect(vars?.note).toBe('new');
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps the warning until the resend saves, and a second Retry meanwhile sends nothing', async () => {
    let fail = true;
    const held = Promise.withResolvers<boolean>();
    const { session, submits, block } = await sessionWithBlock(() => (fail ? false : held.promise));
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'x')] });
      expect(block()?.localSaveError).toBe(true);
      fail = false;
      const retry = session.retryUiLocalSave?.(patch);
      // The resend is still in flight, so the field is still unsaved.
      expect(block()?.localSaveError).toBe(true);
      expect(await session.retryUiLocalSave?.(patch)).toBe(false);
      expect(submits).toHaveLength(2);
      held.resolve(true);
      expect(await retry).toBe(true);
      expect(block()?.localSaveError).toBeUndefined();
    } finally {
      session.dispose();
    }
  });

  test('a save sent after leaving a thread whose block is only in history shows on a quick return', async () => {
    const row = (seq: number, kind: string, payload: unknown) => ({
      seq: String(seq),
      turnId: TURN,
      kind,
      presetId: 'builder' as const,
      presetVersion: 1,
      createdAt: seq,
      payloadJson: JSON.stringify(payload),
    });
    const noop = createNoopChatIpc();
    const held = Promise.withResolvers<boolean>();
    const ipc: ChatSessionIpc = {
      ...noop,
      openThread: async (threadId, afterSeq, limit) =>
        threadId !== THREAD_A
          ? noop.openThread(threadId, afterSeq, limit)
          : {
              threadId,
              title: 'A',
              archived: false,
              pinned: false,
              rows: [
                row(1, 'turn.started', { prompt: 'hi' }),
                row(2, 'ui.spec_patch', {
                  blockId: BLOCK,
                  sourceTier: 'frontier-spec',
                  patches: [
                    { op: 'add', path: '/state/openuiSource', value: 'root = Text("hi")' },
                    { op: 'add', path: '/state/openuiVars', value: { note: 'old' } },
                  ],
                  isComplete: true,
                }),
              ],
              nextAfterSeq: null,
            },
      subscribeGenUi: () => () => undefined,
      // The save has not landed in history when the user comes back.
      submitUiInteraction: async (input) => {
        await held.promise;
        return {
          threadId: input.threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId: input.actionId,
          status: 'ok',
        };
      },
    };
    const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
    const note = () =>
      (
        session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state?.openuiVars as
          | { note?: string }
          | undefined
      )?.note;
    try {
      await session.selectThread(THREAD_A);
      expect(note()).toBe('old');
      await session.selectThread(THREAD_B);
      const pending = session.dispatchUiLocalPatch?.({
        threadId: THREAD_A,
        turnId: TURN,
        blockId: BLOCK,
        patches: [op('note', 'new')],
      });
      await session.selectThread(THREAD_A);
      expect(note()).toBe('new');
      // The thread is published with the save already in its history blocks, so a control that
      // mounts during that publish (and seeds itself once) shows the new value too.
      const published = session
        .activeThread()
        ?.turns.find((t) => t.turnId === TURN)
        ?.genUiBlocks?.find((b) => b.blockId === BLOCK)?.state?.openuiVars as
        | { note?: string }
        | undefined;
      expect(published?.note).toBe('new');
      // A second return while the save is still pending shows it too.
      await session.selectThread(THREAD_B);
      await session.selectThread(THREAD_A);
      expect(note()).toBe('new');
      held.resolve(true);
      expect(await pending).toBe(true);
    } finally {
      session.dispose();
    }
  });

  test('a value too large to save replaces the older failed one and is never sent', async () => {
    let failing = true;
    const { session, submits, block } = await sessionWithBlock(() => !failing);
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...patch,
          patches: [op('note', 'older'), op('done', true)],
        }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      const huge = 'x'.repeat(GENUI_MAX_JSON_BYTES);
      // Fails without a send, and takes the place of the older failed "note".
      expect(await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', huge)] })).toBe(
        false,
      );
      expect(submits.length).toBe(before);
      expect(await session.retryUiLocalSave?.(patch)).toBe(false);
      expect(submits.slice(before).flatMap(paths)).toEqual(['/state/openuiVars/done']);
      expect(block()?.localSaveError).toBe(true);
      // Shortening the field saves it and clears the warning.
      expect(
        await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'short')] }),
      ).toBe(true);
      expect(block()?.localSaveError).toBeFalsy();
    } finally {
      session.dispose();
    }
  });

  test('a failed parent save keeps a child edit that was accepted after it', async () => {
    const parent = Promise.withResolvers<boolean>();
    let first = true;
    const { session, submits } = await sessionWithBlock(() => {
      if (first) {
        first = false;
        return parent.promise;
      }
      return true;
    });
    try {
      const patch = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      const parentSave = session.dispatchUiLocalPatch?.({
        ...patch,
        patches: [{ op: 'add', path: '/state/openuiVars', value: { a: 1 } }],
      });
      expect(await session.dispatchUiLocalPatch?.({ ...patch, patches: [op('b', 2)] })).toBe(true);
      parent.resolve(false);
      expect(await parentSave).toBe(false);
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(patch)).toBe(true);
      const resent = submits.slice(before)[0];
      expect(resent?.interaction.kind === 'local' ? resent.interaction.patches : []).toEqual([
        { op: 'add', path: '/state/openuiVars', value: { a: 1, b: 2 } },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('two appends to the same array in one save are both sent', async () => {
    const { session, submits } = await sessionWithBlock(() => true);
    try {
      const appends: JsonPatchOp[] = [
        { op: 'add', path: '/state/items/-', value: 'x' },
        { op: 'add', path: '/state/items/-', value: 'y' },
      ];
      expect(
        await session.dispatchUiLocalPatch?.({
          threadId: THREAD_A,
          turnId: TURN,
          blockId: BLOCK,
          patches: appends,
        }),
      ).toBe(true);
      const sent = submits.at(-1);
      expect(sent?.interaction.kind === 'local' ? sent.interaction.patches : []).toEqual(appends);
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
