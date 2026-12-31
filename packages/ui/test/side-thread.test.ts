import './setup-dom';
import { describe, expect, test } from 'bun:test';
import type { CommittedRow } from '@usagii/shared';
import type { ChatSessionIpc, PayloadOf } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';
import {
  createSideModelSelection,
  createSideThreadStore,
  getOrCreateSideModelSelection,
} from '../src/lib/side-thread';

const TID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

interface FakeState {
  rows: CommittedRow[];
  deltas: Array<{ startByte: number; text: string }>;
  sent: Array<Parameters<ChatSessionIpc['sendTurn']>[0]>;
  stopped: string[];
  retried: string[];
  approvals: Array<PayloadOf<'approval.respond'>>;
  failSendWith: string | null;
}

const row = (
  seq: number,
  kind: string,
  turnId: string,
  payload: Record<string, unknown>,
): CommittedRow =>
  ({
    seq: String(seq),
    turnId,
    kind,
    presetId: 'builder',
    presetVersion: 1,
    createdAt: seq,
    payloadJson: JSON.stringify(payload),
  }) as CommittedRow;

function createFakeIpc(): { ipc: ChatSessionIpc; state: FakeState } {
  const state: FakeState = {
    rows: [],
    deltas: [],
    sent: [],
    stopped: [],
    retried: [],
    approvals: [],
    failSendWith: null,
  };
  const base = createNoopChatIpc();
  const ipc: ChatSessionIpc = {
    ...base,
    async createThread(title) {
      expect(title.trim().length).toBeGreaterThan(0);
      return { threadId: TID, turnId: null, firstSeq: '0', lastSeq: '0' };
    },
    async openThread(threadId) {
      return {
        threadId,
        title: 'Side chat',
        archived: false,
        pinned: false,
        rows: state.rows,
        nextAfterSeq: null,
      };
    },
    async sendTurn(input) {
      state.sent.push(input);
      if (state.failSendWith)
        throw Object.assign(new Error('refused'), { code: state.failSendWith });
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.started', TURN, { prompt: input.prompt }),
      ];
      return { threadId: input.threadId, turnId: TURN, firstSeq: '1', lastSeq: '1' };
    },
    async getTurnDisplay(threadId, turnId) {
      const delta = state.deltas.shift();
      return {
        threadId,
        turnId,
        batch: delta ? 1 : 0,
        committedSeq: null,
        delivery: delta
          ? { kind: 'delta' as const, startByte: delta.startByte, text: delta.text }
          : { kind: 'unchanged' as const },
      };
    },
    async stopTurn(threadId, turnId) {
      state.stopped.push(turnId);
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.ended', TURN, { status: 'stopped' }),
      ];
      return { threadId, turnId, firstSeq: '2', lastSeq: '2' };
    },
    async retryTurn(threadId, turnId) {
      state.retried.push(turnId);
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.started', TURN, { prompt: 'retry' }),
      ];
      return { threadId, turnId: TURN, firstSeq: '3', lastSeq: '3' };
    },
    async respondApproval(input) {
      state.approvals.push(input);
      return { ...input, applied: true };
    },
  };
  return { ipc, state };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('side-thread store', () => {
  test('open creates the thread and hydrates its rows', async () => {
    const { ipc } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      const tid = await store.open('  Refactor sweep  ');
      expect(tid).toBe(TID);
      expect(store.threadId()).toBe(TID);
      expect(store.title()).toBe('Side chat');
      expect(store.turns()).toEqual([]);
      expect(store.busy()).toBe(false);
    } finally {
      store.dispose();
    }
  });

  test('an idle send carries the builder/acp defaults and no queue mode', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open();
      const ok = await store.send('What does pinRemainder do?', { modelId: 'claude-sonnet-4-5' });
      expect(ok).toBe(true);
      expect(state.sent).toHaveLength(1);
      const first = state.sent[0];
      expect(first).toMatchObject({
        threadId: TID,
        prompt: 'What does pinRemainder do?',
        presetId: 'builder',
        route: 'acp',
        modelId: 'claude-sonnet-4-5',
      });
      expect(first?.queueMode).toBeUndefined();
      expect(store.turns().map((t) => t.turnId)).toEqual([TURN]);
      expect(store.turns().at(0)?.status).toBe('open');
      expect(store.busy()).toBe(true);
    } finally {
      store.dispose();
    }
  });

  test('a send while a turn is open queues instead of starting a new turn', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open();
      await store.send('first');
      await store.send('second');
      expect(state.sent[1]?.queueMode).toBe('queue');
    } finally {
      store.dispose();
    }
  });

  test('polling streams display deltas and settles when the turn ends', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    try {
      await store.open();
      await store.send('hi');
      state.deltas.push(
        { startByte: 0, text: 'It pins ' },
        { startByte: 8, text: 'the remainder.' },
      );
      await wait(80);
      expect(store.streamingText()[TURN]).toContain('It pins the remainder.');
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'text.range', TURN, {
          startByte: 0,
          text: 'It pins the remainder.',
        }),
        row(state.rows.length + 2, 'turn.ended', TURN, { status: 'completed' }),
      ];
      await wait(120);
      const settled = store.turns().find((t) => t.turnId === TURN);
      expect(settled?.status).toBe('completed');
      expect(settled?.assistantText).toBe('It pins the remainder.');
      expect(store.busy()).toBe(false);
    } finally {
      store.dispose();
    }
  });

  test('a refused send surfaces the engine code', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open();
      state.failSendWith = 'thread_busy';
      expect(await store.send('too soon')).toBe(false);
      expect(store.errorCode()).toBe('thread_busy');
    } finally {
      store.dispose();
    }
  });

  test('stop ends the open turn and respondApproval forwards the thread id', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    try {
      await store.open();
      await store.send('hi');
      await store.stop();
      expect(state.stopped).toEqual([TURN]);
      await wait(60);
      expect(store.turns().find((t) => t.turnId === TURN)?.status).toBe('stopped');
      await store.respondApproval('req-1', 'allow_once');
      expect(state.approvals).toEqual([
        { threadId: TID, requestId: 'req-1', decision: 'allow_once' },
      ]);
    } finally {
      store.dispose();
    }
  });

  test('retry forwards the turn id and rehydrates the fresh turn', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open();
      await store.send('hi');
      await store.retry(TURN);
      expect(state.retried).toEqual([TURN]);
      expect(store.turns().some((t) => t.status === 'open')).toBe(true);
      expect(store.busy()).toBe(true);
    } finally {
      store.dispose();
    }
  });

  test('dispose stops polling', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    await store.open();
    await store.send('hi');
    await wait(30);
    store.dispose();
    const readsAfterDispose = state.deltas.length;
    state.deltas.push({ startByte: 0, text: 'late delta' });
    await wait(40);
    expect(store.streamingText()[TURN] ?? '').not.toContain('late delta');
    expect(readsAfterDispose).toBeGreaterThanOrEqual(0);
  });

  test('side chats are ephemeral: the store deletes the side thread it created on reset and dispose', async () => {
    const { ipc, state } = createFakeIpc();
    const log: string[] = [];
    const created: unknown[] = [];
    let busyOnce = true;
    const store = createSideThreadStore(
      {
        ...ipc,
        createThread: async (title, options) => {
          created.push(options);
          return ipc.createThread(title, options);
        },
        stopTurn: async (threadId, turnId) => {
          log.push(`stop:${turnId}`);
          return ipc.stopTurn(threadId, turnId);
        },
        deleteThread: async (threadId) => {
          // The first delete after a stop finds the turn still winding down.
          if (busyOnce && log.some((entry) => entry.startsWith('stop:'))) {
            busyOnce = false;
            log.push('busy');
            throw new Error('thread_busy');
          }
          log.push(`delete:${threadId}`);
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
      },
      { pollIntervalMs: 5, discardRetryMs: 1, parentThreadId: () => 'parent-1' },
    );
    try {
      // Created as a side thread beside Main's open session.
      await store.open();
      expect(created).toEqual([{ side: { parentThreadId: 'parent-1' } }]);
      store.reset();
      expect(store.threadId()).toBeNull();
      expect(store.turns()).toEqual([]);
      await wait(10);
      expect(log).toEqual([`delete:${TID}`]);

      // A thread with a finished turn is deleted too (Clear chat, Promote): nothing survives.
      await store.open();
      await store.send('first');
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.ended', TURN, { status: 'completed' }),
      ];
      await wait(160);
      store.reset();
      await wait(10);
      expect(log).toEqual([`delete:${TID}`, `delete:${TID}`]);

      // Closing the tab (dispose) mid-turn stops the turn, then deletes, retrying while busy.
      log.length = 0;
      state.rows = [];
      await store.open();
      await store.send('still running');
      await wait(20);
      store.dispose();
      await wait(30);
      expect(log).toEqual([`stop:${TURN}`, 'busy', `delete:${TID}`]);
    } finally {
      store.dispose();
    }
  });

  test('an adopted thread belongs to someone else and is never deleted', async () => {
    const { ipc } = createFakeIpc();
    const deleted: string[] = [];
    const store = createSideThreadStore(
      {
        ...ipc,
        deleteThread: async (threadId) => {
          deleted.push(threadId);
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
      },
      { pollIntervalMs: 5 },
    );
    await store.adoptThread?.(TID);
    store.reset();
    store.dispose();
    await wait(10);
    expect(deleted).toEqual([]);
  });

  test('adopting the thread it shows reads it again, after a failed load too, and stops nothing', async () => {
    const { ipc, state } = createFakeIpc();
    let down = true;
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (...args) => {
          if (down) throw Object.assign(new Error('down'), { code: 'timeout' });
          return ipc.openThread(...args);
        },
      },
      { pollIntervalMs: 5 },
    );
    try {
      expect(await store.adoptThread?.(TID)).toBeNull();
      expect(store.errorCode()).toBe('timeout');
      down = false;
      state.rows = [row(1, 'turn.started', TURN, { prompt: 'from Main' })];
      expect(await store.adoptThread?.(TID)).toBe(TID);
      expect(store.errorCode()).toBeNull();
      expect(store.turns().map((turn) => turn.prompt)).toEqual(['from Main']);
      await store.adoptThread?.(TID);
      expect(state.stopped).toEqual([]);
      expect(store.busy()).toBe(true);
    } finally {
      store.dispose();
    }
  });

  test('a slow read that ends after a newer one does not hide the turn that started', async () => {
    const { ipc, state } = createFakeIpc();
    const slow = Promise.withResolvers<void>();
    let reads = 0;
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (...args) => {
          reads += 1;
          const first = reads === 1;
          const snap = await ipc.openThread(...args);
          if (first) await slow.promise;
          return snap;
        },
      },
      { pollIntervalMs: 1000 },
    );
    try {
      const older = store.adoptThread?.(TID);
      await Promise.resolve();
      await Promise.resolve();
      state.rows = [row(1, 'turn.started', TURN, { prompt: 'from Main' })];
      await store.adoptThread?.(TID);
      expect(store.busy()).toBe(true);
      slow.resolve();
      await older;
      expect(store.turns().map((turn) => turn.prompt)).toEqual(['from Main']);
      expect(store.busy()).toBe(true);
    } finally {
      store.dispose();
    }
  });

  test('an older read of the same thread overwrites neither the title nor the state of a newer one', async () => {
    const { ipc, state } = createFakeIpc();
    state.rows = [row(1, 'turn.started', TURN, { prompt: 'from Main' })];
    const older = Promise.withResolvers<void>();
    const parts = Promise.withResolvers<void>();
    let reads = 0;
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (...args) => {
          reads += 1;
          const read = reads;
          const snap = await ipc.openThread(...args);
          if (read === 1) await older.promise;
          return { ...snap, title: read === 1 ? 'Old name' : 'New name' };
        },
        getMessageParts: async () => {
          await parts.promise;
          return [];
        },
      },
      { pollIntervalMs: 1000 },
    );
    try {
      const first = store.adoptThread?.(TID);
      const second = store.adoptThread?.(TID);
      await wait(5);
      older.resolve();
      await wait(5);
      parts.resolve();
      await Promise.all([first, second]);
      expect(store.title()).toBe('New name');
    } finally {
      store.dispose();
    }
  });

  test('an older read that fails after a newer one worked shows no error', async () => {
    const { ipc } = createFakeIpc();
    const older = Promise.withResolvers<void>();
    let reads = 0;
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (...args) => {
          reads += 1;
          if (reads === 1) await older.promise;
          return ipc.openThread(...args);
        },
      },
      { pollIntervalMs: 1000 },
    );
    try {
      const first = store.adoptThread?.(TID);
      expect(await store.adoptThread?.(TID)).toBe(TID);
      older.reject(Object.assign(new Error('late'), { code: 'timeout' }));
      expect(await first).toBeNull();
      expect(store.errorCode()).toBeNull();
    } finally {
      store.dispose();
    }
  });

  test('reset stops an open turn before clearing', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open();
      await store.send('hi');
      store.reset();
      await wait(10);
      expect(state.stopped).toEqual([TURN]);
      expect(store.turns()).toEqual([]);
      expect(store.busy()).toBe(false);
    } finally {
      store.dispose();
    }
  });

  test('createSideModelSelection and getOrCreateSideModelSelection sandbox model/effort per store', () => {
    const { ipc } = createFakeIpc();
    const storeA = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    const storeB = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      const seed = () => ({
        route: 'acp' as const,
        harnessId: 'claude-code',
        modelId: 'claude-opus-4-5',
        providerId: null,
        effort: 'high' as const,
      });
      const selA = getOrCreateSideModelSelection(storeA, seed);
      const selB = getOrCreateSideModelSelection(storeB, seed);
      const standalone = createSideModelSelection(seed());

      selA.setSelection({
        route: 'openrouter',
        harnessId: null,
        modelId: 'gpt-5.2-mini',
        providerId: 'openrouter',
      });
      selA.setEffort('low');

      expect(selA.toSendSelection()).toMatchObject({
        route: 'openrouter',
        harnessId: null,
        modelId: 'gpt-5.2-mini',
        providerId: 'openrouter',
        effort: 'low',
      });
      expect(selB.toSendSelection()).toMatchObject({
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'claude-opus-4-5',
        effort: 'high',
      });
      expect(standalone.modelId()).toBe('claude-opus-4-5');
    } finally {
      storeA.dispose();
      storeB.dispose();
    }
  });

  test('open discards stale createThread responses that resolve after reset', async () => {
    const { ipc } = createFakeIpc();
    const deleted: string[] = [];
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const store = createSideThreadStore(
      {
        ...ipc,
        createThread: async () => {
          await createGate;
          return { threadId: TID, turnId: null, firstSeq: '0', lastSeq: '0' };
        },
        deleteThread: async (threadId) => {
          deleted.push(threadId);
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
      },
      { pollIntervalMs: 5 },
    );
    try {
      const pending = store.open('Stale');
      store.reset();
      releaseCreate();
      expect(await pending).toBeNull();
      expect(store.threadId()).toBeNull();
      expect(deleted).toEqual([TID]);
    } finally {
      store.dispose();
    }
  });

  test('send preserves acceptance and starts polling when post-send hydration throws', async () => {
    const { ipc, state } = createFakeIpc();
    let failNextOpen = false;
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (threadId, afterSeq, limit, peek) => {
          if (failNextOpen) {
            failNextOpen = false;
            throw new Error('transient_open_failure');
          }
          return ipc.openThread(threadId, afterSeq, limit, peek);
        },
      },
      { pollIntervalMs: 5 },
    );
    try {
      await store.open('Side chat');
      failNextOpen = true;
      const accepted = await store.send('Hello once');
      expect(accepted).toBe(true);
      expect(state.sent).toHaveLength(1);
    } finally {
      store.dispose();
    }
  });

  test('reconciles queuedFollowUps to zero via listQueue when a queued follow-up is blocked/cancelled', async () => {
    const { ipc, state } = createFakeIpc();
    let queueItems: readonly { readonly itemId: string }[] = [{ itemId: 'q1' }];
    const store = createSideThreadStore(
      {
        ...ipc,
        listQueue: async (threadId) => ({
          threadId,
          items: queueItems as never,
        }),
      },
      { pollIntervalMs: 5 },
    );
    try {
      await store.open('Side chat');
      await store.send('First');
      // Queue a follow-up while first turn is open.
      await store.send('Blocked follow-up');
      expect(store.busy()).toBe(true);
      // First turn completes AND engine drops the queued item (e.g. prompt_blocked).
      state.rows.push(row(2, 'turn.ended', TURN, { status: 'completed' }));
      queueItems = [];
      await store.respondApproval('noop', 'reject_once');
      expect(store.busy()).toBe(false);
    } finally {
      store.dispose();
    }
  });

  test('expands attachedSessions transcripts with peek=true before sendTurn', async () => {
    const { ipc, state } = createFakeIpc();
    const OTHER_TID = '99999999-9999-4999-8999-999999999999';
    const OTHER_TURN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const peekCalls: boolean[] = [];
    const store = createSideThreadStore(
      {
        ...ipc,
        openThread: async (threadId, afterSeq, limit, peek) => {
          if (threadId === OTHER_TID) {
            peekCalls.push(Boolean(peek));
            return {
              threadId: OTHER_TID,
              title: 'Auth refactor',
              rows: [
                row(1, 'turn.started', OTHER_TURN, { prompt: 'Why did JWT fail?' }),
                row(2, 'text.range', OTHER_TURN, {
                  startByte: 0,
                  text: 'Clock skew exceeded 30s.',
                }),
                row(3, 'turn.ended', OTHER_TURN, { status: 'completed' }),
              ],
              nextAfterSeq: null,
            };
          }
          return ipc.openThread(threadId, afterSeq, limit, peek);
        },
      },
      { pollIntervalMs: 5 },
    );
    try {
      await store.open('Side chat');
      await store.send('Check this [session session:9999: Auth refactor]', {
        attachedSessions: [
          {
            threadId: OTHER_TID,
            refId: `session:${OTHER_TID}`,
            label: 'Auth refactor',
          },
        ],
      });
      expect(peekCalls).toEqual([true]);
      expect(state.sent[0]?.prompt).toContain('Context from the attached session "Auth refactor"');
      expect(state.sent[0]?.prompt).toContain('Clock skew exceeded 30s.');
    } finally {
      store.dispose();
    }
  });

  test('reset({ suspendAutoOpen: true }) suppresses auto-open until resumed or adoptThread', async () => {
    const { ipc } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5 });
    try {
      await store.open('Quote');
      store.reset({ suspendAutoOpen: true });
      expect(store.autoOpenSuspended?.()).toBe(true);
      store.resumeAutoOpen?.();
      expect(store.autoOpenSuspended?.()).toBe(false);
      await store.adoptThread?.(TID);
      expect(store.threadId()).toBe(TID);
    } finally {
      store.dispose();
    }
  });
});
