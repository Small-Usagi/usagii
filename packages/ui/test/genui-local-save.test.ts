import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { GENUI_MAX_JSON_BYTES, type JsonPatchOp } from '@usagii/shared';
import { createChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import { applyLocalPatchesToBlock } from '../src/lib/genui-store';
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
const lastOf = (submit: Submit): JsonPatchOp | undefined =>
  submit.interaction.kind === 'local' ? submit.interaction.patches.at(-1) : undefined;
const paths = (submit: Submit | undefined): string[] =>
  submit?.interaction.kind === 'local' ? submit.interaction.patches.map((p) => p.path) : [];

/**
 * A session whose THREAD_A block (with `items: []`) is only in history, left open on THREAD_B.
 * `committed` gives the local patch lists history holds on each load; `decide` answers each save.
 */
async function closedThreadSession(
  committed: () => readonly (readonly JsonPatchOp[])[],
  decide: (input: Submit) => boolean | Promise<boolean>,
) {
  const row = (seq: number, kind: string, payload: unknown) => ({
    seq: String(seq),
    turnId: TURN,
    kind,
    presetId: 'builder' as const,
    presetVersion: 1,
    createdAt: seq,
    payloadJson: JSON.stringify(payload),
  });
  const spec = (patches: readonly JsonPatchOp[]) => ({
    blockId: BLOCK,
    sourceTier: 'frontier-spec',
    patches,
    isComplete: true,
  });
  const noop = createNoopChatIpc();
  const submits: Submit[] = [];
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
              row(
                2,
                'ui.spec_patch',
                spec([
                  { op: 'add', path: '/state/openuiSource', value: 'root = Text("hi")' },
                  { op: 'add', path: '/state/items', value: [] },
                ]),
              ),
              ...committed().map((patches, i) => row(3 + i, 'ui.spec_patch', spec(patches))),
            ],
            nextAfterSeq: null,
          },
    subscribeGenUi: () => () => undefined,
    submitUiInteraction: async (input) => {
      submits.push(input);
      const ids = {
        threadId: input.threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        actionId: input.actionId,
      };
      return (await decide(input))
        ? { ...ids, status: 'ok' }
        : { ...ids, status: 'rejected', code: 'invalid_value' };
    },
  };
  const session = createChatSession(ipc, { pollIntervalMs: 10_000 });
  await session.selectThread(THREAD_A);
  await session.selectThread(THREAD_B);
  const items = () =>
    session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state?.items;
  return { session, submits, items };
}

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
      const newer = session.dispatchUiLocalPatch?.({ ...patch, patches: [op('note', 'new')] });
      // The newer save of the same field waits until the older one is answered.
      expect(submits).toHaveLength(1);
      first.resolve(false);
      expect(await slow).toBe(false);
      expect(await newer).toBe(true);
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

  test('an append sent while its thread is closed is not shown twice once history holds it', async () => {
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
    let committed = false;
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
                    { op: 'add', path: '/state/items', value: [] },
                  ],
                  isComplete: true,
                }),
                ...(committed
                  ? [
                      row(3, 'ui.spec_patch', {
                        blockId: BLOCK,
                        sourceTier: 'frontier-spec',
                        patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
                        isComplete: true,
                      }),
                    ]
                  : []),
              ],
              nextAfterSeq: null,
            },
      subscribeGenUi: () => () => undefined,
      // The journal holds the append as soon as it is sent.
      submitUiInteraction: async (input) => {
        committed = true;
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
    const items = () =>
      session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state?.items;
    try {
      await session.selectThread(THREAD_A);
      expect(items()).toEqual([]);
      await session.selectThread(THREAD_B);
      expect(
        await session.dispatchUiLocalPatch?.({
          threadId: THREAD_A,
          turnId: TURN,
          blockId: BLOCK,
          patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
        }),
      ).toBe(true);
      await session.selectThread(THREAD_A);
      expect(items()).toEqual(['x']);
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
      const childSave = session.dispatchUiLocalPatch?.({ ...patch, patches: [op('b', 2)] });
      expect(submits).toHaveLength(1);
      parent.resolve(false);
      expect(await parentSave).toBe(false);
      expect(await childSave).toBe(true);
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

  const lastPatches = (submits: Submit[]): JsonPatchOp[] => {
    const sent = submits.at(-1)?.interaction;
    return sent?.kind === 'local' ? [...sent.patches] : [];
  };
  const blockRef = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };

  test('Retry of a failed whole-object replace keeps its fields and a child edit saved after it', async () => {
    const parent = Promise.withResolvers<boolean>();
    let first = true;
    const { session, submits } = await sessionWithBlock(() => {
      if (!first) return true;
      first = false;
      return parent.promise;
    });
    try {
      const parentSave = session.dispatchUiLocalPatch?.({
        ...blockRef,
        patches: [{ op: 'replace', path: '/state/openuiVars', value: { a: 1, c: 3 } }],
      });
      const childSave = session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('b', 2)] });
      expect(submits).toHaveLength(1);
      parent.resolve(false);
      expect(await parentSave).toBe(false);
      expect(await childSave).toBe(true);
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual([
        { op: 'add', path: '/state/openuiVars', value: { a: 1, c: 3, b: 2 } },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry of a failed list keeps an item appended and saved after it', async () => {
    const { session, submits, block } = await sessionWithBlock(() => submits.length !== 1);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/items', value: [] }],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
        }),
      ).toBe(true);
      expect(block()?.localSaveError).toBe(true);
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual([{ op: 'add', path: '/state/items', value: ['x'] }]);
      expect(block()?.localSaveError).toBeFalsy();
    } finally {
      session.dispose();
    }
  });

  test('Retry of a failed list with appends sends the list as it shows, once and in order', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/items', value: [] },
            { op: 'add', path: '/state/items/-', value: 'x' },
          ],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/list', value: [] },
            { op: 'add', path: '/state/list/-', value: 'y' },
            { op: 'add', path: '/state/list', value: [] },
          ],
        }),
      ).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const resent = lastPatches(submits).sort((a, b) => a.path.localeCompare(b.path));
      expect(resent).toEqual([
        { op: 'add', path: '/state/items', value: ['x'] },
        { op: 'add', path: '/state/list', value: [] },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a failed append is retried as the whole list, so it is never added twice', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      await session.dispatchUiLocalPatch?.({
        ...blockRef,
        patches: [{ op: 'add', path: '/state/items', value: ['a'] }],
      });
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/items/-', value: 'b' }],
        }),
      ).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual([
        { op: 'add', path: '/state/items', value: ['a', 'b'] },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a child save that fails after a newer parent save leaves no warning', async () => {
    const child = Promise.withResolvers<boolean>();
    let first = true;
    const { session, submits, block } = await sessionWithBlock(() => {
      if (!first) return true;
      first = false;
      return child.promise;
    });
    try {
      const childSave = session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('note', 'a')] });
      const parentSave = session.dispatchUiLocalPatch?.({
        ...blockRef,
        patches: [{ op: 'add', path: '/state/openuiVars', value: { note: 'b', done: true } }],
      });
      expect(submits).toHaveLength(1);
      child.resolve(false);
      expect(await childSave).toBe(false);
      expect(await parentSave).toBe(true);
      expect(block()?.localSaveError).toBeFalsy();
      expect(block()?.state.openuiVars).toEqual({ note: 'b', done: true });
    } finally {
      session.dispose();
    }
  });

  test('a list with a test op is never split across saves', async () => {
    const { session, submits } = await sessionWithBlock(() => true);
    try {
      const half = 'x'.repeat(Math.ceil(GENUI_MAX_JSON_BYTES / 2));
      const before = submits.length;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'test', path: '/state/openuiVars/done', value: false },
            op('a', half),
            op('b', half),
          ],
        }),
      ).toBe(false);
      expect(submits.length).toBe(before);
      const small: JsonPatchOp[] = [
        { op: 'test', path: '/state/openuiVars/done', value: false },
        op('a', 'one'),
        op('b', 'two'),
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: small })).toBe(true);
      expect(lastPatches(submits)).toEqual(small);
    } finally {
      session.dispose();
    }
  });

  test('Retry reads each value again just before its save, so an edit accepted meanwhile is kept', async () => {
    let failing = true;
    let hold: Promise<boolean> | undefined;
    const { session, submits } = await sessionWithBlock(() => (failing ? false : (hold ?? true)));
    try {
      const big = 'x'.repeat(Math.ceil(GENUI_MAX_JSON_BYTES * 0.6));
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/a', value: big },
            { op: 'add', path: '/state/b', value: big },
            { op: 'add', path: '/state/items', value: [] },
          ],
        }),
      ).toBe(false);
      failing = false;
      const first = Promise.withResolvers<boolean>();
      hold = first.promise;
      const retry = session.retryUiLocalSave?.(blockRef);
      await Promise.resolve();
      hold = undefined;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
        }),
      ).toBe(true);
      first.resolve(true);
      expect(await retry).toBe(true);
      // "a" went first and was held; "b" and the list went after the append was accepted.
      expect(lastPatches(submits)).toEqual([
        { op: 'add', path: '/state/b', value: big },
        { op: 'add', path: '/state/items', value: ['x'] },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry of a guarded list too large for one save sends it whole, with its test, or not at all', async () => {
    const { session, submits } = await sessionWithBlock(() => true);
    try {
      const half = 'x'.repeat(Math.ceil(GENUI_MAX_JSON_BYTES / 2));
      const guard: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const before = submits.length;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guard, op('a', half), op('b', half)],
        }),
      ).toBe(false);
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(false);
      expect(submits.length).toBe(before);
      // A later save of "b" leaves "a" failed. Retry replays the list as it was, so it still does
      // not fit, and nothing is sent.
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('b', 'short')] }),
      ).toBe(true);
      const afterB = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(false);
      expect(submits.length).toBe(afterB);
    } finally {
      session.dispose();
    }
  });

  test('a Retry still in flight is answered before a later edit of the same field is sent', async () => {
    let failing = true;
    let hold: Promise<boolean> | undefined;
    const { session, submits } = await sessionWithBlock(() => (failing ? false : (hold ?? true)));
    try {
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('note', 'A')] }),
      ).toBe(false);
      failing = false;
      const held = Promise.withResolvers<boolean>();
      hold = held.promise;
      const retry = session.retryUiLocalSave?.(blockRef);
      hold = undefined;
      expect(lastPatches(submits)).toEqual([op('note', 'A')]);
      const before = submits.length;
      const edit = session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('note', 'B')] });
      expect(submits.length).toBe(before);
      held.resolve(true);
      expect(await retry).toBe(true);
      expect(await edit).toBe(true);
      expect(lastPatches(submits)).toEqual([op('note', 'B')]);
    } finally {
      session.dispose();
    }
  });

  test('Retry of guarded lists uses the guard of the newest failed edit of each field', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const doneIs = (value: boolean): JsonPatchOp => ({
        op: 'test',
        path: '/state/openuiVars/done',
        value,
      });
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [doneIs(false), op('note', 'A')],
        }),
      ).toBe(false);
      failing = false;
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('done', true)] }),
      ).toBe(true);
      failing = true;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [doneIs(true), op('note', 'B')],
        }),
      ).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual([doneIs(true), op('note', 'B')]);
    } finally {
      session.dispose();
    }
  });

  test('Retry of a guarded list keeps each test after the writes it checks', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const list: JsonPatchOp[] = [
        op('rev', 1),
        { op: 'test', path: '/state/openuiVars/rev', value: 1 },
        op('x', 'new'),
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: list })).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual(list);
    } finally {
      session.dispose();
    }
  });

  test('Retry of a guarded list that writes one value twice passes its test when history loads', async () => {
    let failing = true;
    const { session, submits, block } = await sessionWithBlock(() => !failing);
    try {
      const before = block();
      if (!before) throw new Error('no block');
      const list: JsonPatchOp[] = [
        op('rev', 1),
        { op: 'test', path: '/state/openuiVars/rev', value: 1 },
        op('rev', 2),
        { op: 'add', path: '/state/openuiVars/tags', value: [] },
        { op: 'add', path: '/state/openuiVars/tags/-', value: 't' },
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: list })).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = lastPatches(submits);
      // The list as it was, then the list it appended to, whole; `rev` already ends on its value.
      expect(sent).toEqual([...list, op('tags', ['t'])]);
      // Applied to the state before the edit (as history does), the test passes and the list lands.
      expect(applyLocalPatchesToBlock(before, sent).state.openuiVars).toEqual(
        block()?.state.openuiVars,
      );
      // Applied again (a save that did land the first time), it still ends on the same state.
      expect(
        applyLocalPatchesToBlock(applyLocalPatchesToBlock(before, list), sent).state.openuiVars,
      ).toEqual(block()?.state.openuiVars);
    } finally {
      session.dispose();
    }
  });

  test('Retry of two guarded lists keeps an edit saved while the first one waits', async () => {
    let failing = true;
    let release: ((ok: boolean) => void) | undefined;
    let holdNext = false;
    const { session, submits, block } = await sessionWithBlock(() => {
      if (failing) return false;
      if (!holdNext) return true;
      holdNext = false;
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    });
    try {
      const first: JsonPatchOp[] = [
        { op: 'test', path: '/state/openuiVars/done', value: false },
        op('a', 'A1'),
      ];
      const second: JsonPatchOp[] = [
        { op: 'test', path: '/state/openuiVars/note', value: '' },
        op('b', 'B1'),
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: first })).toBe(false);
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: second })).toBe(false);
      failing = false;
      holdNext = true;
      const retry = session.retryUiLocalSave?.(blockRef);
      await Bun.sleep(5);
      expect(submits).toHaveLength(3);
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('b', 'C')] })).toBe(
        true,
      );
      release?.(true);
      expect(await retry).toBe(true);
      // The second list still goes whole, and its last write of `b` is the value shown now.
      expect(lastPatches(submits).at(-1)).toEqual(op('b', 'C'));
      expect(block()?.state.openuiVars).toMatchObject({ a: 'A1', b: 'C' });
    } finally {
      session.dispose();
    }
  });

  test('Retry of a guarded list that fits once sends it without repeating its values', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const list: JsonPatchOp[] = [
        { op: 'test', path: '/state/openuiVars/done', value: false },
        op('note', 'x'.repeat(40_000)),
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: list })).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual(list);
    } finally {
      session.dispose();
    }
  });

  test('Retry sends a failed parent with a newer guarded child after the child test', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, x: 1 } },
          ],
        }),
      ).toBe(false);
      const guard: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guard, op('note', 'B')] }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      // One save: the child's list as it was, then the parent's current value, so the parent
      // carries the child's value only where the child's test holds.
      expect(submits.slice(before)).toHaveLength(1);
      expect(lastPatches(submits)).toEqual([
        guard,
        op('note', 'B'),
        { op: 'add', path: '/state/openuiVars', value: { note: 'B', done: false, x: 1 } },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry of a failed parent keeps each guarded child behind its own test', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, x: 1 } },
          ],
        }),
      ).toBe(false);
      const guardA: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardB: JsonPatchOp = { op: 'test', path: '/state/openuiVars/x', value: 1 };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardA, op('a', 1)] }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardB, op('b', 2)] }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // The parent goes behind the first test without `b`, which goes only behind its own test.
      expect(sent).toEqual([
        [
          guardA,
          op('a', 1),
          { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, x: 1, a: 1 } },
        ],
        [guardB, op('b', 2)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps a later guarded value at what its test checked in the parent', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, b: 0 } },
          ],
        }),
      ).toBe(false);
      const guardA: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardB: JsonPatchOp = { op: 'test', path: '/state/openuiVars/b', value: 0 };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardA, op('a', 1)] }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardB, op('b', 2)] }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // The parent keeps `b` at 0, so the second list's test still holds after it.
      expect(sent).toEqual([
        [
          guardA,
          op('a', 1),
          { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, b: 0, a: 1 } },
        ],
        [guardB, op('b', 2)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry restores a field a later guarded list removed to its checkpoint', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/openuiVars', value: { done: false, b: 0 } }],
        }),
      ).toBe(false);
      const guardA: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardB: JsonPatchOp = { op: 'test', path: '/state/openuiVars/b', value: 0 };
      const removeB: JsonPatchOp = { op: 'remove', path: '/state/openuiVars/b' };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardA, op('a', 1)] }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardB, removeB, op('c', 3)],
        }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // The parent holds `b` at 0 and no `c`, so the second list's test holds and it adds `c`.
      expect(sent).toEqual([
        [
          guardA,
          op('a', 1),
          { op: 'add', path: '/state/openuiVars', value: { done: false, b: 0, a: 1 } },
        ],
        [guardB, removeB, op('c', 3)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry uses the nearest later list checkpoint for a shared value', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/openuiVars', value: { done: false, b: 0 } }],
        }),
      ).toBe(false);
      const guardB: JsonPatchOp = { op: 'test', path: '/state/openuiVars/b', value: 0 };
      const guardC: JsonPatchOp = { op: 'test', path: '/state/openuiVars/b', value: 1 };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardB, op('b', 1), op('x', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardC, op('b', 2), op('c', 3)],
        }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // The first save leaves `b` at 1, what the second list's test checks.
      expect(sent).toEqual([
        [
          guardB,
          op('b', 1),
          op('x', 1),
          { op: 'add', path: '/state/openuiVars', value: { done: false, b: 1, x: 1 } },
        ],
        [guardC, op('b', 2), op('c', 3)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry does not carry a later guarded value at the same path behind an older test', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const guard: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guard, op('f', 1), op('g', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guard, op('f', 2)] }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      expect(sent).toEqual([
        [guard, op('f', 1), op('g', 1)],
        [guard, op('f', 2)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps a newer saved value over a later guarded list checkpoint', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const guardDone: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardNote: JsonPatchOp = { op: 'test', path: '/state/openuiVars/note', value: '' };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardDone, op('f', 1), op('g', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardNote, op('f', 2), op('h', 2)],
        }),
      ).toBe(false);
      failing = false;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [op('f', 4), op('note', 'changed')],
        }),
      ).toBe(true);
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // `f` was saved as 4 after both lists, so neither list's save sets it back.
      expect(sent).toEqual([
        [guardDone, op('f', 1), op('g', 1), op('f', 4)],
        [guardNote, op('f', 2), op('h', 2), op('f', 4)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps an earlier list checkpoint inside a later list checkpoint of its parent', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const guardDone: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardNote: JsonPatchOp = { op: 'test', path: '/state/openuiVars/note', value: '' };
      const groupX: JsonPatchOp = { op: 'add', path: '/state/openuiVars/group/x', value: 1 };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardDone, op('group', { x: 0 }), op('s', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guardNote, groupX] }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardNote, op('group', { x: 2 })],
        }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // Each save leaves `group/x` at what the next list's test saw: 0 after the first, 1 after
      // the second (not the third list's 2).
      expect(sent).toEqual([
        [guardDone, op('group', { x: 0 }), op('s', 1)],
        [guardNote, groupX],
        [guardNote, op('group', { x: 2 })],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps a value saved below a later list checkpoint of its parent', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const guardDone: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardNote: JsonPatchOp = { op: 'test', path: '/state/openuiVars/note', value: '' };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardDone, op('group', { x: 1 }), op('s', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardNote, op('group', { x: 2 }), op('h', 2)],
        }),
      ).toBe(false);
      failing = false;
      const groupX: JsonPatchOp = { op: 'add', path: '/state/openuiVars/group/x', value: 4 };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [groupX, op('note', 'changed')],
        }),
      ).toBe(true);
      const before = submits.length;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      const sent = submits
        .slice(before)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // `group/x` was saved as 4 after the second list, so the first list's save keeps it.
      expect(sent).toEqual([
        [guardDone, op('group', { x: 1 }), op('s', 1), op('group', { x: 4 })],
        [guardNote, op('group', { x: 2 }), op('h', 2), op('group', { x: 4 })],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps a value saved while it waited over a later list checkpoint', async () => {
    let failing = true;
    const gate = Promise.withResolvers<boolean>();
    const { session, submits } = await sessionWithBlock((input) => {
      const patches = input.interaction.kind === 'local' ? input.interaction.patches : [];
      if (patches.some((p) => p.path === '/state/openuiVars/note' && p.op === 'add')) {
        return gate.promise;
      }
      return !failing;
    });
    try {
      const guardDone: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      const guardNote: JsonPatchOp = { op: 'test', path: '/state/openuiVars/note', value: '' };
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardDone, op('f', 1), op('g', 1)],
        }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [guardNote, op('f', 2), op('h', 2)],
        }),
      ).toBe(false);
      failing = false;
      const before = submits.length;
      const saving = session.dispatchUiLocalPatch?.({
        ...blockRef,
        patches: [op('f', 4), op('note', 'changed')],
      });
      while (submits.length === before) await new Promise((r) => setTimeout(r, 0));
      const retrying = session.retryUiLocalSave?.(blockRef);
      await new Promise((r) => setTimeout(r, 0));
      gate.resolve(true);
      expect(await saving).toBe(true);
      expect(await retrying).toBe(true);
      const sent = submits
        .slice(before + 1)
        .map((s) => (s.interaction.kind === 'local' ? s.interaction.patches : []));
      // The save of `f` landed while Retry waited, so neither list's save sets it back.
      expect(sent).toEqual([
        [guardDone, op('f', 1), op('g', 1), op('f', 4)],
        [guardNote, op('f', 2), op('h', 2), op('f', 4)],
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a second Retry still carries the parent a refused guarded Retry was sent with', async () => {
    let failing = true;
    const { session, submits, block } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/openuiVars', value: { note: '', done: false } }],
        }),
      ).toBe(false);
      const guard: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guard, op('a', 1)] }),
      ).toBe(false);
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual([
        guard,
        op('a', 1),
        { op: 'add', path: '/state/openuiVars', value: { note: '', done: false, a: 1 } },
      ]);
      expect(block()?.localSaveError).toBeUndefined();
    } finally {
      session.dispose();
    }
  });

  test('Retry follows only own keys when it leaves out a value', async () => {
    // A probe on the shared prototype, removed again below, shows whether Retry deletes through it.
    // oxlint-disable-next-line no-extend-native
    Object.defineProperty(Object.prototype, '__usagiProbe', {
      value: 1,
      configurable: true,
      writable: true,
    });
    let failing = true;
    const { session } = await sessionWithBlock(() => !failing);
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/openuiVars', value: { note: '', done: false } }],
        }),
      ).toBe(false);
      const guard: JsonPatchOp = { op: 'test', path: '/state/openuiVars/done', value: false };
      expect(
        await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [guard, op('a', 1)] }),
      ).toBe(false);
      expect(
        await session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [
            guard,
            { op: 'add', path: '/state/openuiVars/__proto__/__usagiProbe', value: 2 },
          ],
        }),
      ).toBe(false);
      failing = false;
      await session.retryUiLocalSave?.(blockRef);
      expect(Object.hasOwn(Object.prototype, '__usagiProbe')).toBe(true);
    } finally {
      session.dispose();
      delete (Object.prototype as Record<string, unknown>).__usagiProbe;
    }
  });

  test('Retry leaves out a value its list already sets with an add and then a replace', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const list: JsonPatchOp[] = [
        op('note', 'A'),
        { op: 'test', path: '/state/openuiVars/done', value: false },
        { op: 'replace', path: '/state/openuiVars/note', value: 'B' },
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: list })).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      expect(lastPatches(submits)).toEqual(list);
    } finally {
      session.dispose();
    }
  });

  test('Retry keeps its add after a guarded replace of the same value', async () => {
    let failing = true;
    const { session, submits } = await sessionWithBlock(() => !failing);
    try {
      const list: JsonPatchOp[] = [
        { op: 'test', path: '/state/openuiVars/done', value: false },
        { op: 'replace', path: '/state/openuiVars/note', value: 'B' },
      ];
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: list })).toBe(false);
      failing = false;
      expect(await session.retryUiLocalSave?.(blockRef)).toBe(true);
      // History may lack `note`, where the `replace` does nothing, so the `add` stays.
      expect(lastPatches(submits)).toEqual([...list, op('note', 'B')]);
    } finally {
      session.dispose();
    }
  });

  test('two inserts at the same index waiting behind a save are both sent', async () => {
    let release: ((ok: boolean) => void) | undefined;
    let hold = false;
    const { session, submits } = await sessionWithBlock(() => {
      if (!hold) return true;
      hold = false;
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    });
    try {
      expect(await session.dispatchUiLocalPatch?.({ ...blockRef, patches: [op('list', [])] })).toBe(
        true,
      );
      hold = true;
      const first = session.dispatchUiLocalPatch?.({
        ...blockRef,
        patches: [op('list', ['a'])],
      });
      const insert = (value: string) =>
        session.dispatchUiLocalPatch?.({
          ...blockRef,
          patches: [{ op: 'add', path: '/state/openuiVars/list/0', value }],
        });
      const x = insert('x');
      const y = insert('y');
      await Bun.sleep(5);
      release?.(true);
      expect(await Promise.all([first, x, y])).toEqual([true, true, true]);
      expect(submits.slice(-2).map(lastOf)).toEqual([
        { op: 'add', path: '/state/openuiVars/list/0', value: 'x' },
        { op: 'add', path: '/state/openuiVars/list/0', value: 'y' },
      ]);
    } finally {
      session.dispose();
    }
  });

  test('a list sent while its thread is closed is shown whole or not at all', async () => {
    const list: JsonPatchOp[] = [
      { op: 'replace', path: '/state/items', value: ['a'] },
      { op: 'add', path: '/state/items/-', value: 'b' },
    ];
    let committed = false;
    const { session, items } = await closedThreadSession(
      () => (committed ? [list] : []),
      () => {
        committed = true;
        return true;
      },
    );
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          threadId: THREAD_A,
          turnId: TURN,
          blockId: BLOCK,
          patches: list,
        }),
      ).toBe(true);
      await session.selectThread(THREAD_A);
      expect(items()).toEqual(['a', 'b']);
    } finally {
      session.dispose();
    }
  });

  test('an append the engine refuses while its thread is closed shows on return, and Retry saves it', async () => {
    let refuse = true;
    const { session, items, submits } = await closedThreadSession(
      () => [],
      () => !refuse,
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...ref,
          patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
        }),
      ).toBe(false);
      await session.selectThread(THREAD_A);
      expect(items()).toEqual(['x']);
      expect(
        session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.localSaveError,
      ).toBeTruthy();
      refuse = false;
      expect(await session.retryUiLocalSave?.(ref)).toBe(true);
      expect(lastPatches(submits)).toEqual([{ op: 'add', path: '/state/items', value: ['x'] }]);
    } finally {
      session.dispose();
    }
  });

  test('an append the engine refuses after its thread opens again shows on the open block', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const { session, items } = await closedThreadSession(
      () => [],
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const saved = session.dispatchUiLocalPatch?.({
        threadId: THREAD_A,
        turnId: TURN,
        blockId: BLOCK,
        patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
      });
      await session.selectThread(THREAD_A);
      expect(items()).toEqual([]);
      release?.(false);
      expect(await saved).toBe(false);
      expect(items()).toEqual(['x']);
    } finally {
      session.dispose();
    }
  });

  test('an append saved after a replace kept for a closed thread shows on return', async () => {
    for (const historyHolds of [true, false]) {
      const log: (readonly JsonPatchOp[])[] = [];
      const { session, items } = await closedThreadSession(
        () => (historyHolds ? log : []),
        (input) => {
          if (input.interaction.kind === 'local') log.push(input.interaction.patches);
          return true;
        },
      );
      const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
      try {
        expect(
          await session.dispatchUiLocalPatch?.({
            ...ref,
            patches: [{ op: 'replace', path: '/state/items', value: ['a'] }],
          }),
        ).toBe(true);
        expect(
          await session.dispatchUiLocalPatch?.({
            ...ref,
            patches: [{ op: 'add', path: '/state/items/-', value: 'b' }],
          }),
        ).toBe(true);
        await session.selectThread(THREAD_A);
        expect(items()).toEqual(['a', 'b']);
      } finally {
        session.dispose();
      }
    }
  });

  test('a refused append does not show over a newer replace of its list', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const log: (readonly JsonPatchOp[])[] = [];
    const { session, items } = await closedThreadSession(
      () => log,
      (input) => {
        if (release === undefined) {
          return new Promise<boolean>((resolve) => {
            release = resolve;
          });
        }
        if (input.interaction.kind === 'local') log.push(input.interaction.patches);
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      const append = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
      });
      await Bun.sleep(5);
      const replace = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'replace', path: '/state/items', value: ['y'] }],
      });
      await Bun.sleep(5);
      release?.(false);
      expect(await append).toBe(false);
      expect(await replace).toBe(true);
      await session.selectThread(THREAD_A);
      expect(items()).toEqual(['y']);
    } finally {
      session.dispose();
    }
  });

  test('a refused guarded list keeps its checks and a newer edit stays on top', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const log: (readonly JsonPatchOp[])[] = [];
    const { session } = await closedThreadSession(
      () => log,
      (input) => {
        if (release === undefined) {
          return new Promise<boolean>((resolve) => {
            release = resolve;
          });
        }
        if (input.interaction.kind === 'local') log.push(input.interaction.patches);
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      const guarded = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [
          { op: 'add', path: '/state/rev', value: 1 },
          { op: 'test', path: '/state/rev', value: 1 },
          { op: 'add', path: '/state/note', value: 'A' },
        ],
      });
      await Bun.sleep(5);
      const newer = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'add', path: '/state/rev', value: 2 }],
      });
      await Bun.sleep(5);
      release?.(false);
      expect(await guarded).toBe(false);
      expect(await newer).toBe(true);
      await session.selectThread(THREAD_A);
      const state = session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state;
      expect(state).toMatchObject({ rev: 2, note: 'A' });
    } finally {
      session.dispose();
    }
  });

  test('a refused move keeps its source removal under a newer edit of its target', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const log: (readonly JsonPatchOp[])[] = [
      [
        { op: 'add', path: '/state/a', value: 'x' },
        { op: 'add', path: '/state/b', value: 'old' },
      ],
    ];
    const { session } = await closedThreadSession(
      () => log,
      (input) => {
        if (release === undefined) {
          return new Promise<boolean>((resolve) => {
            release = resolve;
          });
        }
        if (input.interaction.kind === 'local') log.push(input.interaction.patches);
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      const move = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'move', from: '/state/a', path: '/state/b' }],
      });
      await Bun.sleep(5);
      const newer = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'add', path: '/state/b', value: 'new' }],
      });
      await Bun.sleep(5);
      release?.(false);
      expect(await move).toBe(false);
      expect(await newer).toBe(true);
      await session.selectThread(THREAD_A);
      const state = session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state;
      expect(state?.b).toBe('new');
      expect(state).not.toHaveProperty('a');
    } finally {
      session.dispose();
    }
  });

  test('an append saved after a refused guarded replace shows once on return', async () => {
    let refuse = true;
    const log: (readonly JsonPatchOp[])[] = [];
    const { session, items } = await closedThreadSession(
      () => log,
      (input) => {
        if (refuse) return false;
        if (input.interaction.kind === 'local') log.push(input.interaction.patches);
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      expect(
        await session.dispatchUiLocalPatch?.({
          ...ref,
          patches: [
            { op: 'test', path: '/state/items', value: [] },
            { op: 'add', path: '/state/items', value: ['a'] },
          ],
        }),
      ).toBe(false);
      refuse = false;
      expect(
        await session.dispatchUiLocalPatch?.({
          ...ref,
          patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
        }),
      ).toBe(true);
      await session.selectThread(THREAD_A);
      expect(items()).toEqual(['x']);
    } finally {
      session.dispose();
    }
  });

  test('a refused append stays failed under a newer guarded list whose test fails', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const { session, items } = await closedThreadSession(
      () => [],
      () => {
        if (release === undefined) {
          return new Promise<boolean>((resolve) => {
            release = resolve;
          });
        }
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      const append = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'add', path: '/state/items/-', value: 'x' }],
      });
      await session.selectThread(THREAD_A);
      const guarded = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [
          { op: 'test', path: '/state/allowed', value: true },
          { op: 'add', path: '/state/items', value: ['y'] },
        ],
      });
      await Bun.sleep(5);
      release?.(false);
      expect(await append).toBe(false);
      expect(await guarded).toBe(true);
      // The guarded list changed nothing (its test fails), so the append shows and stays failed.
      expect(items()).toEqual(['x']);
      const shown = session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK);
      expect(shown?.localSaveError).toBe(true);
    } finally {
      session.dispose();
    }
  });

  test('a newer edit stays when a refused list removes its key', async () => {
    let release: ((ok: boolean) => void) | undefined;
    const { session } = await closedThreadSession(
      () => [[{ op: 'add', path: '/state/openuiVars', value: { note: 'old', done: false } }]],
      () => {
        if (release === undefined) {
          return new Promise<boolean>((resolve) => {
            release = resolve;
          });
        }
        return true;
      },
    );
    const ref = { threadId: THREAD_A, turnId: TURN, blockId: BLOCK };
    try {
      const refused = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [
          { op: 'test', path: '/state/openuiVars/done', value: false },
          { op: 'remove', path: '/state/openuiVars/note' },
          { op: 'add', path: '/state/openuiVars/other', value: 'A' },
        ],
      });
      await session.selectThread(THREAD_A);
      const newer = session.dispatchUiLocalPatch?.({
        ...ref,
        patches: [{ op: 'replace', path: '/state/openuiVars/note', value: 'new' }],
      });
      await Bun.sleep(5);
      release?.(false);
      expect(await refused).toBe(false);
      expect(await newer).toBe(true);
      const state = session.genUiBlocksForTurn?.(TURN).find((b) => b.blockId === BLOCK)?.state;
      expect(state?.openuiVars).toEqual({ note: 'new', done: false, other: 'A' });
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
