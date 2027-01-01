import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import type { CommittedRow } from '@usagii/shared';
import { type ChatSession, createChatSession } from '../src/lib/chat-session';
import { createPendingQuestions } from '../src/lib/chat-session/pending-questions';
import type { ChatSessionIpc } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';

const uuid = (n: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${n.toString(16).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);
const turnId = (n: number): string => uuid(1000 + n);

type OpenArgs = Parameters<ChatSessionIpc['openThread']>;

/** Pages like the engine: rows in ascending order, a cursor for more, a counter for rewinds. */
function createPagedEngine(turnCount: number) {
  const threads = new Map<string, CommittedRow[]>([
    [A, []],
    [B, []],
  ]);
  let seq = 0;
  let rewindRev = '0.0';
  const opens: OpenArgs[] = [];
  const partRequests: string[] = [];
  let gate: Promise<void> | undefined;
  let failures = 0;
  let afterOpen: (() => void) | undefined;
  /** Turns whose parts were not saved yet when their rows were read. */
  const late = new Set<string>();

  const add = (threadId: string, kind: string, n: number, payload: object): void => {
    seq += 1;
    threads.get(threadId)?.push({
      seq: String(seq),
      eventId: `e-${seq}`,
      turnId: turnId(n),
      kind,
      presetId: 'builder',
      presetVersion: 1,
      createdAt: seq,
      payloadJson: JSON.stringify(payload),
    });
  };
  const addTurn = (threadId: string, n: number): void => {
    add(threadId, 'turn.started', n, { prompt: `prompt ${n}`, agent: { route: 'acp' } });
    add(threadId, 'text.range', n, { startByte: 0, text: `reply ${n}` });
    add(threadId, 'turn.ended', n, { status: 'completed' });
  };
  for (let n = 1; n <= turnCount; n += 1) addTurn(A, n);
  addTurn(B, 9000);

  const ipc: ChatSessionIpc = {
    ...createNoopChatIpc(),
    async openThread(...args) {
      opens.push(args);
      const [threadId, afterSeq = null, limit = 16, , page = {}] = args;
      const all = threads.get(threadId) ?? [];
      const { beforeSeq } = page;
      if (typeof beforeSeq === 'string' && gate) await gate;
      if (typeof beforeSeq === 'string' && failures > 0) {
        failures -= 1;
        throw new Error('no answer');
      }
      let rows: CommittedRow[];
      let more: boolean;
      if (beforeSeq !== undefined) {
        const older = all.filter((r) => beforeSeq === null || Number(r.seq) < Number(beforeSeq));
        rows = older.slice(-limit);
        more = older.length > rows.length;
      } else {
        const newer = all.filter((r) => Number(r.seq) > Number(afterSeq ?? 0));
        rows = newer.slice(0, limit);
        more = newer.length > rows.length;
      }
      const rev = rewindRev;
      const then = afterOpen;
      afterOpen = undefined;
      then?.();
      return {
        threadId,
        title: 'T',
        archived: false,
        pinned: false,
        rows,
        nextAfterSeq: beforeSeq === undefined && more ? (rows.at(-1)?.seq ?? null) : null,
        ...(beforeSeq === undefined ? {} : { prevBeforeSeq: more ? (rows[0]?.seq ?? null) : null }),
        rewindRev: rev,
        ...(page.withParts
          ? {
              turnParts: rows
                .filter((r) => r.kind === 'turn.started' && !late.has(r.turnId ?? ''))
                .map((r) => ({
                  turnId: r.turnId ?? '',
                  parts: [{ ordinal: 0, kind: 'text' as const, text: 'part' }],
                })),
            }
          : {}),
      };
    },
    async setThreadTitle(threadId, title) {
      return { threadId, title, titleSource: 'user' };
    },
    async getMessageParts(_threadId, id) {
      partRequests.push(id);
      return late.has(id) ? [{ ordinal: 0, kind: 'text' as const, text: 'late part' }] : [];
    },
  };
  return {
    ipc,
    opens,
    partRequests,
    late,
    add,
    addTurn,
    /** Holds back older pages until the returned function is called. */
    holdOlder: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
    failOlder: (times: number) => {
      failures = times;
    },
    /** Runs once, right after the next page was read. */
    onNextOpen: (run: () => void) => {
      afterOpen = run;
    },
    rewindTo: (n: number) => {
      rewindRev = '1.0';
      const first = threads.get(A)?.findIndex((r) => r.turnId === turnId(n)) ?? 0;
      threads.set(A, threads.get(A)?.slice(0, first) ?? []);
    },
    rewrite: () => {
      const rows = threads.get(A) ?? [];
      threads.set(
        A,
        rows.map((r) => ({ ...r, seq: String(Number(r.seq) + 50_000) })),
      );
    },
  };
}

const sessions: ChatSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  restoreTimers();
});
const start = (engine: ReturnType<typeof createPagedEngine>): ChatSession => {
  const session = createChatSession(engine.ipc, { pollIntervalMs: 100_000 });
  sessions.push(session);
  return session;
};
/** Makes the waits before a retry pass at once. */
const skipRetryWaits = (): void => {
  const real = globalThis.setTimeout;
  const quick = (run: () => void, ms?: number) => real(run, ms === 500 || ms === 2_000 ? 1 : ms);
  globalThis.setTimeout = quick as typeof setTimeout;
  restoreTimers = () => {
    globalThis.setTimeout = real;
  };
};
let restoreTimers = (): void => {};
const settle = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 1));
  expect(check()).toBe(true);
};
const shown = (session: ChatSession): string[] =>
  session.activeThread()?.turns.map((turn) => turn.turnId) ?? [];
const range = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => turnId(from + i));

describe('reading a long thread', () => {
  test('shows the newest turns first and then all of them, past 1,024 rows', async () => {
    const engine = createPagedEngine(500);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);

    const first = shown(session);
    expect(first.length).toBeGreaterThan(20);
    expect(first.length).toBeLessThan(60);
    expect(first.at(-1)).toBe(turnId(500));
    expect(engine.opens).toHaveLength(2);

    release();
    await settle(() => shown(session).length === 500);
    expect(shown(session)).toEqual(range(1, 500));
    expect(session.activeThread()?.turns[0]?.assistantText).toBe('reply 1');
    expect(session.activeThread()?.turns[0]?.parts).toHaveLength(1);
    expect(engine.partRequests).toEqual([]);
    expect(engine.opens.length).toBeLessThan(10);
  });

  test('a later read asks only for what is new, and resumes follow-ups like an open', async () => {
    const engine = createPagedEngine(200);
    const session = start(engine);
    await session.selectThread(A);
    await settle(() => shown(session).length === 200);
    engine.opens.length = 0;

    engine.addTurn(A, 201);
    await session.selectThread(A);
    expect(shown(session)).toEqual(range(1, 201));
    expect(engine.opens).toHaveLength(1);
    expect(engine.opens[0]?.[1]).not.toBeNull();
    expect(engine.opens[0]?.[4]?.resume).toBe(true);
  });

  test('parts saved after their turn was read come with the next read, also when a turn follows', async () => {
    const engine = createPagedEngine(3);
    engine.late.add(turnId(3));
    const session = start(engine);
    await session.selectThread(A);
    engine.addTurn(A, 4);
    await session.selectThread(A);
    expect(engine.partRequests).toEqual([turnId(3)]);
    expect(session.activeThread()?.turns[2]?.parts).toHaveLength(1);
  });

  test('a read that finds nothing new leaves the shown thread as it is', async () => {
    const engine = createPagedEngine(3);
    const session = start(engine);
    await session.selectThread(A);
    const before = session.activeThread();
    await session.selectThread(A);
    expect(session.activeThread()).toBe(before);
  });

  test('a rewind takes its turns away, without going back to fewer than what is left', async () => {
    const engine = createPagedEngine(200);
    const session = start(engine);
    await session.selectThread(A);
    await settle(() => shown(session).length === 200);
    engine.rewindTo(180);
    await session.selectThread(A);
    expect(shown(session)).toEqual(range(1, 179));
  });

  test('a thread that was written anew is read again', async () => {
    const engine = createPagedEngine(5);
    const session = start(engine);
    await session.selectThread(A);
    engine.rewrite();
    await session.selectThread(A);
    expect(shown(session)).toEqual(range(1, 5));
    expect(Number(session.activeThread()?.turns.at(-1)?.lastSeq)).toBeGreaterThan(50_000);
  });

  test('leaving while older turns load keeps them out of the next thread, and coming back goes on', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    await session.selectThread(B);
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(session.activeThreadId()).toBe(B);
    expect(shown(session)).toEqual([turnId(9000)]);

    await session.selectThread(A);
    await settle(() => shown(session).length === 300);
    expect(shown(session)).toEqual(range(1, 300));
  });

  test('new rows that arrive while older ones load are neither lost nor doubled', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    engine.addTurn(A, 301);
    await Promise.all([session.selectThread(A), session.selectThread(A)]);
    expect(shown(session).at(-1)).toBe(turnId(301));
    release();
    await settle(() => shown(session).length === 301);
    expect(shown(session)).toEqual(range(1, 301));
    expect(session.activeThread()?.turns.at(-1)?.assistantText).toBe('reply 301');
  });

  test('a jump to a turn that is still loading happens once it is there', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    session.jumpToTurn(turnId(2));
    await new Promise((r) => setTimeout(r, 5));
    expect(session.turnJump?.()).toBeNull();
    release();
    await settle(() => session.turnJump?.()?.turnId === turnId(2));
    expect(shown(session)).toContain(turnId(2));
  });

  test('a thread with interface blocks near its end shows only once it is whole', async () => {
    const engine = createPagedEngine(200);
    engine.add(A, 'ui.spec_patch', 200, { blockId: 'b', patches: [] });
    const session = start(engine);
    await session.selectThread(A);
    expect(shown(session)).toHaveLength(200);
  });

  test('a later jump wins over one that still waits for its turn', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    session.jumpToTurn(turnId(2));
    session.jumpToTurn(turnId(299));
    release();
    await settle(() => shown(session).length === 300);
    await new Promise((r) => setTimeout(r, 5));
    expect(session.turnJump?.()?.turnId).toBe(turnId(299));
  });

  test('a jump right after coming back waits for the older turns', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    await session.selectThread(B);
    release();
    await new Promise((r) => setTimeout(r, 20));
    const releaseAgain = engine.holdOlder();
    const back = session.selectThread(A);
    session.jumpToTurn(turnId(2));
    await back;
    await new Promise((r) => setTimeout(r, 5));
    expect(session.turnJump?.()).toBeNull();
    releaseAgain();
    await settle(() => session.turnJump?.()?.turnId === turnId(2));
    expect(shown(session)).toEqual(range(1, 300));
  });

  test('a jump right after coming back finds turns that arrived meanwhile', async () => {
    const engine = createPagedEngine(100);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    await session.selectThread(B);
    release();
    await new Promise((r) => setTimeout(r, 20));
    const back = session.selectThread(A);
    session.jumpToTurn(turnId(2));
    for (let i = 0; i < 50 && !session.turnJump?.(); i += 1) await Promise.resolve();
    expect(session.turnJump?.()?.turnId).toBe(turnId(2));
    expect(shown(session)).toEqual(range(1, 100));
    await back;
    expect(shown(session)).toEqual(range(1, 100));
  });

  test('an older page that fails once is asked for again', async () => {
    const engine = createPagedEngine(300);
    engine.failOlder(1);
    skipRetryWaits();
    const session = start(engine);
    await session.selectThread(A);
    await settle(() => shown(session).length === 300);
    expect(session.errorCode()).toBeNull();
  });

  test('older pages that keep failing are reported, and a jump goes on from there', async () => {
    const engine = createPagedEngine(300);
    engine.failOlder(3);
    skipRetryWaits();
    const session = start(engine);
    await session.selectThread(A);
    await settle(() => session.errorCode() !== null);
    session.jumpToTurn(turnId(2));
    await settle(() => shown(session).length === 300);
    expect(session.errorCode()).toBeNull();
  });

  test('a new title stays when the older turns arrive', async () => {
    const engine = createPagedEngine(300);
    const release = engine.holdOlder();
    const session = start(engine);
    await session.selectThread(A);
    await session.renameThread?.(A, 'Renamed');
    expect(session.activeThread()?.title).toBe('Renamed');
    release();
    await settle(() => shown(session).length === 300);
    expect(session.activeThread()?.title).toBe('Renamed');
  });

  test('a rewind between two pages of new rows leaves nothing hidden behind', async () => {
    const engine = createPagedEngine(5);
    const session = start(engine);
    await session.selectThread(A);
    for (let n = 6; n <= 1_000; n += 1) engine.addTurn(A, n);
    engine.onNextOpen(() => engine.rewindTo(50));
    await session.selectThread(A);
    await settle(() => shown(session).length === 49);
    expect(shown(session)).toEqual(range(1, 49));
  });

  test('a title update invalidates and reruns an in-flight paginated refreshThreads', async () => {
    const engine = createPagedEngine(1);
    let currentTitle = 'Old Title';
    let listCalls = 0;
    let releasePage2 = () => {};
    let page2Held = false;
    let notifyTitle:
      | ((p: { threadId: string; title: string; titleSource: 'user' }) => void)
      | undefined;
    const ipc: ChatSessionIpc = {
      ...engine.ipc,
      subscribeThreadTitles: (listener) => {
        notifyTitle = listener;
        return () => {
          notifyTitle = undefined;
        };
      },
      async listThreads(cursor) {
        if (cursor === null) {
          listCalls += 1;
          const call = listCalls;
          return {
            items: [
              {
                threadId: A,
                title: currentTitle,
                archived: false,
                pinned: false,
                updatedAt: 1,
                activeTurnId: null,
              },
            ],
            nextCursor: call === 1 ? 'page-2' : null,
          };
        }
        page2Held = true;
        await new Promise<void>((resolve) => {
          releasePage2 = resolve;
        });
        return {
          items: [
            {
              threadId: B,
              title: 'Other',
              archived: false,
              pinned: false,
              updatedAt: 1,
              activeTurnId: null,
            },
          ],
          nextCursor: null,
        };
      },
    };
    const session = createChatSession(ipc);
    sessions.push(session);
    const firstRefresh = session.refreshThreads();
    await settle(() => page2Held);

    currentTitle = 'New Title';
    notifyTitle?.({ threadId: A, title: 'New Title', titleSource: 'user' });
    releasePage2();
    await firstRefresh;
    await settle(
      () =>
        listCalls >= 2 && session.threads().find((t) => t.threadId === A)?.title === 'New Title',
    );
    expect(session.threads().find((t) => t.threadId === A)?.title).toBe('New Title');
    expect(listCalls).toBe(2);
  });

  test('hasPendingQuestion tracks only question gates independently of the sidebar list and clears on settle', async () => {
    const engine = createPagedEngine(1);
    let sendEnvelopes: ((envelopes: never[]) => void) | undefined;
    const ahp = {
      subscribe: (listener: {
        envelopes: (envelopes: never[]) => void;
        fullReload: () => void;
      }) => {
        sendEnvelopes = listener.envelopes;
        return () => {
          sendEnvelopes = undefined;
        };
      },
    };
    const session = createChatSession(engine.ipc, { ahp: ahp as never });
    sessions.push(session);
    await session.selectThread(A);
    expect(session.threads()).toHaveLength(0);
    expect(session.hasPendingQuestion?.()).toBe(false);

    // Non-question approval gate does not mark the thread as waiting for a question.
    sendEnvelopes?.([
      {
        threadId: A,
        payload: { kind: 'gate.status', gateId: 'req-1', status: 'pending' },
      },
    ] as never[]);
    expect(session.hasPendingQuestion?.()).toBe(false);

    // Question gate marks pending even while the active thread is absent from the filtered sidebar list.
    sendEnvelopes?.([
      {
        threadId: A,
        payload: { kind: 'gate.status', gateId: 'question:q1', status: 'pending' },
      },
    ] as never[]);
    expect(session.hasPendingQuestion?.()).toBe(true);

    // Settling the question clears the state.
    sendEnvelopes?.([
      {
        threadId: A,
        payload: { kind: 'gate.status', gateId: 'question:q1', status: 'approved' },
      },
    ] as never[]);
    expect(session.hasPendingQuestion?.()).toBe(false);
  });

  test('fullReload restores pending question gate IDs from authoritative snapshot including filtered-out threads', async () => {
    const engine = createPagedEngine(1);
    const snapshot = new Map<string, readonly string[]>([[A, ['question:q-restored']]]);
    const ipc = {
      ...engine.ipc,
      listPendingQuestions: async (tid: string) => snapshot.get(tid) ?? [],
    };
    let triggerFullReload: (() => void) | undefined;
    const ahp = {
      subscribe: (listener: {
        envelopes: (envelopes: never[]) => void;
        fullReload: () => void;
      }) => {
        triggerFullReload = listener.fullReload;
        return () => {
          triggerFullReload = undefined;
        };
      },
    };
    const session = createChatSession(ipc, { ahp: ahp as never });
    sessions.push(session);
    await session.selectThread(A);
    // Sidebar list is empty (thread excluded by filter), yet snapshot restores the pending gate.
    expect(session.threads()).toHaveLength(0);
    expect(session.hasPendingQuestion?.()).toBe(true);

    // fullReload re-reads the authoritative snapshot rather than blindly clearing it.
    triggerFullReload?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.hasPendingQuestion?.()).toBe(true);

    // When the snapshot settles to empty, fullReload clears it.
    snapshot.set(A, []);
    triggerFullReload?.();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.hasPendingQuestion?.()).toBe(false);
  });

  test('what a gate event says is not undone by a list that was asked for before it', () => {
    const questions = createPendingQuestions();
    questions.change(A, 'question:answered', true);
    const apply = questions.startRead(A);
    questions.change(A, 'question:answered', false);
    questions.change(A, 'question:new', true);
    apply(['question:answered']);
    expect(questions.isWaiting(A)).toBe(true);
    questions.change(A, 'question:new', false);
    expect(questions.isWaiting(A)).toBe(false);

    const late = questions.startRead(A);
    questions.endTurn(A);
    late(['question:new']);
    expect(questions.isWaiting(A)).toBe(false);
    questions.startRead(A)(['question:open']);
    expect(questions.isWaiting(A)).toBe(true);
  });

  test('ready guided-tools card alone does not mark hasPendingQuestion without a pending gate', async () => {
    const engine = createPagedEngine(1);
    let emitGenUi: ((payload: never, frameId?: string) => void) | undefined;
    const ipc = {
      ...engine.ipc,
      subscribeGenUi: (listener: (payload: never, frameId?: string) => void) => {
        emitGenUi = listener;
        return () => {
          emitGenUi = undefined;
        };
      },
    };
    const session = createChatSession(ipc);
    sessions.push(session);
    await session.selectThread(A);
    expect(session.hasPendingQuestion?.()).toBe(false);

    emitGenUi?.({
      threadId: A,
      turnId: '00000000-0000-4000-8000-000000000099',
      blockId: 'blk-ready',
      sourceTier: 'guided-tools',
      isComplete: true,
      patches: [
        { op: 'add', path: '/root', value: 'main' },
        {
          op: 'add',
          path: '/elements/main',
          value: { type: 'Choice', props: { q: 'Pick one', opts: [{ id: 'a', label: 'A' }] } },
        },
      ],
    } as never);
    expect(session.hasPendingQuestion?.()).toBe(false);
  });
});
