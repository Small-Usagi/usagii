import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { createSignal, flush } from 'solid-js';
import type { HydratedTurn, SideChatState } from '../src/lib/chat-session';
import type { ChatSessionIpc } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';
import {
  createOrderedDraft,
  type OrderedDraftState,
  toPlainPrompt,
} from '../src/lib/ordered-draft';
import type { PassageAnchor } from '../src/lib/passage-anchor';
import {
  createSideChatLifecycle,
  formatSideChatTranscript,
  type SideChatSessionBridge,
} from '../src/lib/side-chat-lifecycle';

const ANCHOR_A: PassageAnchor = {
  messageId: 'msg-1',
  revision: 1,
  partOrdinal: 0,
  utf16Start: 0,
  utf16End: 12,
  text: 'Hello world!',
  prefix: '',
  suffix: '',
};

const ANCHOR_B: PassageAnchor = {
  messageId: 'msg-2',
  revision: 1,
  partOrdinal: 0,
  utf16Start: 0,
  utf16End: 10,
  text: 'Next quote',
  prefix: '',
  suffix: '',
};

function makeTurn(overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: 'turn-1',
    prompt: 'Explain this',
    assistantText: '',
    thoughtText: '',
    status: 'open',
    errorCode: null,
    toolCalls: [],
    ...overrides,
  } as HydratedTurn;
}

function makeFakeSession(options: {
  initialDraft?: OrderedDraftState;
  initialAnchor?: PassageAnchor | null;
  sendOutcome?: () => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
}) {
  const [draft, setDraft] = createSignal<OrderedDraftState>(
    options.initialDraft ?? createOrderedDraft('unsent main draft'),
  );
  const [sideChat, setSideChat] = createSignal<SideChatState>({
    open: options.initialAnchor != null,
    anchor: options.initialAnchor ?? null,
    entries: [],
  });
  let discardCount = 0;
  const sentPrompts: string[] = [];

  const bridge: SideChatSessionBridge = {
    preset: () => 'builder',
    route: () => 'acp',
    selectedHarnessId: () => null,
    modelId: () => 'claude-sonnet-4-5',
    providerId: () => 'anthropic',
    effort: () => 'medium',
    permission: () => null,
    currentDraft: draft,
    sideChat,
    updateCurrentDraft: (updater) => {
      setDraft((prev) => updater(prev));
      flush();
    },
    sendCurrentDraft: async () => {
      sentPrompts.push(toPlainPrompt(draft()));
      const outcome = options.sendOutcome ? await options.sendOutcome() : 'accepted';
      if (outcome === 'accepted') {
        setDraft(createOrderedDraft(''));
        flush();
      }
      return outcome;
    },
    discardSideChat: () => {
      discardCount += 1;
      setSideChat({ open: false, anchor: null, entries: [] });
    },
  };

  return {
    bridge,
    setSideChat,
    getDraft: draft,
    sentPrompts,
    getDiscardCount: () => discardCount,
  };
}

describe('formatSideChatTranscript', () => {
  test('includes live streaming text for open turns when assistantText is not yet hydrated', () => {
    const transcript = formatSideChatTranscript(
      ANCHOR_A,
      [makeTurn({ prompt: 'Why?', assistantText: '', status: 'open' })],
      { 'turn-1': 'Because of the cache.' },
    );
    expect(transcript).toContain('Question: Why?');
    expect(transcript).toContain('Note: Because of the cache.');
  });

  test('preserves hydrated assistantText for completed turns', () => {
    const transcript = formatSideChatTranscript(
      null,
      [makeTurn({ prompt: 'Done?', assistantText: 'Yes, done.', status: 'completed' })],
      { 'turn-1': 'Ignored live text' },
    );
    expect(transcript).toBe('Question: Done?\nNote: Yes, done.');
  });
});

describe('createSideChatLifecycle', () => {
  test('preserves Main unsent draft on both promotion acceptance and rejection', async () => {
    const ipc: ChatSessionIpc = createNoopChatIpc();
    const original = createOrderedDraft('Keep my unsent draft');
    const session = makeFakeSession({
      initialDraft: original,
      initialAnchor: ANCHOR_A,
      sendOutcome: async () => 'rejected',
    });
    let closed = 0;
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      closeSideChatPane: () => {
        closed += 1;
      },
      openSideChatPane: () => {},
      flush: () => {},
    });

    await lifecycle.promoteSideChatThread();
    expect(session.sentPrompts.length).toBe(1);
    expect(session.getDraft()).toEqual(original);
    expect(closed).toBe(0);

    lifecycle.dispose();
  });

  test('does not close or reset when a newer quote opens while promotion is in flight', async () => {
    const ipc: ChatSessionIpc = createNoopChatIpc();
    let resolveSend: ((v: 'accepted') => void) | undefined;
    const session = makeFakeSession({
      initialAnchor: ANCHOR_A,
      sendOutcome: () =>
        new Promise<'accepted'>((resolve) => {
          resolveSend = resolve;
        }),
    });
    let closed = 0;
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      closeSideChatPane: () => {
        closed += 1;
      },
      openSideChatPane: () => {},
      flush: () => {},
    });

    const pending = lifecycle.promoteSideChatThread();
    // Newer quote arrives before Main's send resolves.
    session.setSideChat({ open: true, anchor: ANCHOR_B, entries: [] });
    resolveSend?.('accepted');
    await pending;

    expect(closed).toBe(0);
    expect(session.getDiscardCount()).toBe(0);
    expect(session.bridge.sideChat().anchor).toEqual(ANCHOR_B);
    lifecycle.dispose();
  });

  test('resetSideChatInPlace resets without closing the pane', () => {
    let closed = 0;
    const session = makeFakeSession({});
    const lifecycle = createSideChatLifecycle({
      ipc: createNoopChatIpc(),
      chatSession: session.bridge,
      closeSideChatPane: () => {
        closed += 1;
      },
      openSideChatPane: () => {},
      flush: () => {},
    });

    lifecycle.resetSideChatInPlace();
    expect(closed).toBe(0);
    lifecycle.dispose();
  });

  test('transferParallelChatStore preserves the store across tab ID changes and dispose cleans all stores', () => {
    let deleted = 0;
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      deleteThread: async (threadId) => {
        deleted += 1;
        return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
      },
    };
    const session = makeFakeSession({});
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      closeSideChatPane: () => {},
      openSideChatPane: () => {},
      flush: () => {},
    });

    const originalStore = lifecycle.getParallelChatStore('tab-1');
    lifecycle.transferParallelChatStore('tab-1', 'moved-tab-2');
    expect(lifecycle.getParallelChatStore('moved-tab-2')).toBe(originalStore);

    lifecycle.dispose();
    // Shell unmount disposes stores without deleting engine threads.
    expect(deleted).toBe(0);
  });

  test('promoteParallelChatThread promotes transcript to Main, preserves Main draft, and resets the parallel store', async () => {
    let seq = 0;
    const rows: Array<Record<string, unknown>> = [];
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      async createThread() {
        return { threadId: 'parallel-tid', turnId: null, firstSeq: '0', lastSeq: '0' };
      },
      async openThread(threadId) {
        return {
          threadId,
          title: 'Parallel chat',
          archived: false,
          pinned: false,
          rows: rows as never,
          nextAfterSeq: null,
        };
      },
      async sendTurn(input) {
        seq += 1;
        rows.push({
          seq: String(seq),
          turnId: 'turn-p1',
          kind: 'turn.started',
          presetId: 'builder',
          presetVersion: 1,
          createdAt: seq,
          payloadJson: JSON.stringify({ prompt: input.prompt, model: 'claude-sonnet-4-5' }),
        });
        seq += 1;
        rows.push({
          seq: String(seq),
          turnId: 'turn-p1',
          kind: 'turn.ended',
          presetId: 'builder',
          presetVersion: 1,
          createdAt: seq,
          payloadJson: JSON.stringify({ status: 'completed', assistantText: 'Checked it.' }),
        });
        return { threadId: input.threadId, turnId: 'turn-p1', firstSeq: '1', lastSeq: '2' };
      },
    };
    const originalDraft = createOrderedDraft('Keep main draft');
    const session = makeFakeSession({ initialDraft: originalDraft });
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      closeSideChatPane: () => {},
      openSideChatPane: () => {},
      flush: () => {},
    });

    const store = lifecycle.getParallelChatStore('tab-p1');
    await store.open('Parallel chat');
    await store.send('Check cache TTL');
    await lifecycle.promoteParallelChatThread('tab-p1');

    expect(session.sentPrompts).toHaveLength(1);
    expect(session.sentPrompts[0]).toContain('Question: Check cache TTL');
    expect(session.getDraft()).toEqual(originalDraft);
    expect(store.turns()).toHaveLength(0);
    expect(store.threadId()).toBeNull();
    lifecycle.dispose();
  });

  test('formatSideChatTranscript prefers live streaming text over shorter persisted text on open turns', () => {
    const transcript = formatSideChatTranscript(
      null,
      [
        makeTurn({
          turnId: 't-open',
          prompt: 'Explain caching',
          assistantText: 'Hello',
          status: 'open',
        }),
      ],
      { 't-open': 'Hello world with full live delta' },
    );
    expect(transcript).toContain('Note: Hello world with full live delta');
  });

  test('discardSideChatThread suspends auto-open so a retained pane cannot leak a fresh thread', async () => {
    const ipc = createNoopChatIpc();
    const session = makeFakeSession({});
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      closeSideChatPane: () => {},
      openSideChatPane: () => {},
      flush: () => {},
    });
    await lifecycle.sideChatStore.open('Quick question');
    lifecycle.discardSideChatThread();
    expect(lifecycle.sideChatStore.threadId()).toBeNull();
    expect(lifecycle.sideChatStore.autoOpenSuspended?.()).toBe(true);
    lifecycle.dispose();
  });

  test('promote restores draft under the captured session key even if active session changes mid-send', async () => {
    const baseIpc = createNoopChatIpc();
    const rows: Parameters<typeof baseIpc.openThread> extends unknown[] ? unknown[] : never = [];
    const ipc: ChatSessionIpc = {
      ...baseIpc,
      createThread: async () => ({
        threadId: 'thread-keyed',
        turnId: null,
        firstSeq: '0',
        lastSeq: '0',
      }),
      openThread: async (threadId) => ({
        threadId,
        title: 'Parallel chat',
        rows: rows as never,
        nextAfterSeq: null,
      }),
      sendTurn: async (input) => {
        rows.push({
          seq: '1',
          turnId: 'turn-k1',
          kind: 'turn.started',
          presetId: 'builder',
          presetVersion: 1,
          createdAt: 1,
          payloadJson: JSON.stringify({ prompt: input.prompt, model: 'claude-sonnet-4-5' }),
        });
        rows.push({
          seq: '2',
          turnId: 'turn-k1',
          kind: 'turn.ended',
          presetId: 'builder',
          presetVersion: 1,
          createdAt: 2,
          payloadJson: JSON.stringify({ status: 'completed' }),
        });
        return { threadId: input.threadId, turnId: 'turn-k1', firstSeq: '1', lastSeq: '2' };
      },
    };
    const drafts = new Map<string, ReturnType<typeof createOrderedDraft>>([
      ['session-A', createOrderedDraft('Draft A')],
      ['session-B', createOrderedDraft('Draft B')],
    ]);
    let activeKey = 'session-A';
    const base = makeFakeSession({});
    const bridge: SideChatSessionBridge = {
      ...base.bridge,
      currentDraft: () => drafts.get(activeKey) ?? createOrderedDraft(''),
      currentDraftKey: () => activeKey,
      updateCurrentDraft: (updater) => {
        drafts.set(activeKey, updater(drafts.get(activeKey) ?? createOrderedDraft('')));
      },
      updateDraftForKey: (key, updater) => {
        drafts.set(key, updater(drafts.get(key) ?? createOrderedDraft('')));
      },
      sendCurrentDraft: async () => {
        // Clear session-A's draft on send, then simulate user switching to session-B while in flight.
        drafts.set('session-A', createOrderedDraft(''));
        activeKey = 'session-B';
        return 'accepted' as const;
      },
    };
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: bridge,
      closeSideChatPane: () => {},
      openSideChatPane: () => {},
      flush: () => {},
    });
    const store = lifecycle.getParallelChatStore('tab-keyed');
    await store.open('Parallel chat');
    await store.send('Question');
    await lifecycle.promoteParallelChatThread('tab-keyed');

    expect(drafts.get('session-A')).toEqual(createOrderedDraft('Draft A'));
    expect(drafts.get('session-B')).toEqual(createOrderedDraft('Draft B'));
    lifecycle.dispose();
  });
});
