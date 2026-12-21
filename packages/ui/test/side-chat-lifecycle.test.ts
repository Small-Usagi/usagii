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
  createModelQuoteAnchor,
  createSideChatLifecycle,
  formatSideChatTranscript,
  passageAnchorKey,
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
  /** Tab host stub: records opened / closed tab ids the way AppShell's right split would. */
  function makeTabs() {
    const open = new Set<string>();
    const closed: string[] = [];
    let seq = 0;
    return {
      open,
      closed,
      openSideChatTab: (existingTabId?: string): string | null => {
        if (existingTabId && open.has(existingTabId)) return existingTabId;
        seq += 1;
        const id = `side-tab-${seq}`;
        open.add(id);
        return id;
      },
      closeSideChatTab: (tabId: string): void => {
        open.delete(tabId);
        closed.push(tabId);
      },
    };
  }

  test('preserves Main unsent draft on promotion rejection and keeps the tab', async () => {
    const ipc: ChatSessionIpc = createNoopChatIpc();
    const original = createOrderedDraft('Keep my unsent draft');
    const session = makeFakeSession({
      initialDraft: original,
      sendOutcome: async () => 'rejected',
    });
    const tabs = makeTabs();
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      ...tabs,
      flush: () => {},
    });
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    lifecycle.getSideChatStore('tab-1');

    await lifecycle.promoteSideChatThread('tab-1');
    expect(session.sentPrompts.length).toBe(1);
    expect(session.sentPrompts[0]).toContain('> Hello world!');
    expect(session.getDraft()).toEqual(original);
    expect(tabs.closed).toEqual([]);

    lifecycle.dispose();
  });

  test('does not close or reset a tab whose quote changed while promotion is in flight', async () => {
    const ipc: ChatSessionIpc = createNoopChatIpc();
    let resolveSend: ((v: 'accepted') => void) | undefined;
    const session = makeFakeSession({
      sendOutcome: () =>
        new Promise<'accepted'>((resolve) => {
          resolveSend = resolve;
        }),
    });
    const tabs = makeTabs();
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      ...tabs,
      flush: () => {},
    });
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    lifecycle.getSideChatStore('tab-1');

    const pending = lifecycle.promoteSideChatThread('tab-1');
    // The tab is re-quoted before Main's send resolves.
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_B);
    resolveSend?.('accepted');
    await pending;

    expect(tabs.closed).toEqual([]);
    expect(lifecycle.sideChatAnchor('tab-1')).toEqual(ANCHOR_B);
    lifecycle.dispose();
  });

  test('"By the way…" opens a Side chat tab quoting the passage and consumes the request', () => {
    const session = makeFakeSession({});
    const tabs = makeTabs();
    const lifecycle = createSideChatLifecycle({
      ipc: createNoopChatIpc(),
      chatSession: session.bridge,
      ...tabs,
      flush: () => {},
    });

    lifecycle.syncQuoteAnchor(ANCHOR_A);
    expect([...tabs.open]).toEqual(['side-tab-1']);
    expect(lifecycle.sideChatAnchor('side-tab-1')).toEqual(ANCHOR_A);
    expect(session.getDiscardCount()).toBe(1);

    // Another passage gets its own tab; the first keeps its quote (per-tab anchor, not shell-wide).
    lifecycle.syncQuoteAnchor(ANCHOR_B);
    expect([...tabs.open]).toEqual(['side-tab-1', 'side-tab-2']);
    expect(lifecycle.sideChatAnchor('side-tab-1')).toEqual(ANCHOR_A);
    expect(lifecycle.sideChatAnchor('side-tab-2')).toEqual(ANCHOR_B);

    // The same passage again focuses the tab that already quotes it.
    lifecycle.syncQuoteAnchor({ ...ANCHOR_A });
    expect([...tabs.open]).toEqual(['side-tab-1', 'side-tab-2']);

    // A null anchor (the consumed request) does nothing.
    lifecycle.syncQuoteAnchor(null);
    expect([...tabs.open]).toHaveLength(2);
    lifecycle.dispose();
  });

  test('clearSideChatThread resets in place and drops the quote without closing the tab', () => {
    const session = makeFakeSession({});
    const tabs = makeTabs();
    const lifecycle = createSideChatLifecycle({
      ipc: createNoopChatIpc(),
      chatSession: session.bridge,
      ...tabs,
      flush: () => {},
    });
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    const store = lifecycle.getSideChatStore('tab-1');
    store.reset({ suspendAutoOpen: true });

    lifecycle.clearSideChatThread('tab-1');
    expect(tabs.closed).toEqual([]);
    expect(lifecycle.sideChatAnchor('tab-1')).toBeNull();
    expect(lifecycle.getSideChatStore('tab-1')).toBe(store);
    // A cleared pane auto-opens a fresh thread again.
    expect(store.autoOpenSuspended?.()).toBe(false);
    lifecycle.dispose();
  });

  test('removeSideChatQuote drops only the quote and keeps the thread', async () => {
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      createThread: async () => ({
        threadId: 'quote-tid',
        turnId: null,
        firstSeq: '0',
        lastSeq: '0',
      }),
    };
    const session = makeFakeSession({});
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      ...makeTabs(),
      flush: () => {},
    });
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    const store = lifecycle.getSideChatStore('tab-1');
    await store.open('Side chat');
    lifecycle.removeSideChatQuote('tab-1');
    expect(lifecycle.sideChatAnchor('tab-1')).toBeNull();
    expect(store.threadId()).toBe('quote-tid');
    lifecycle.dispose();
  });

  test('transferSideChatStore moves the store and quote across tab ID changes; dispose cleans all stores', () => {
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
      ...makeTabs(),
      flush: () => {},
    });

    const originalStore = lifecycle.getSideChatStore('tab-1');
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    lifecycle.transferSideChatStore('tab-1', 'moved-tab-2');
    expect(lifecycle.getSideChatStore('moved-tab-2')).toBe(originalStore);
    expect(lifecycle.sideChatAnchor('moved-tab-2')).toEqual(ANCHOR_A);
    expect(lifecycle.sideChatAnchor('tab-1')).toBeNull();

    lifecycle.dispose();
    expect(lifecycle.sideChatAnchor('moved-tab-2')).toBeNull();
    // Shell unmount disposes stores without deleting engine threads.
    expect(deleted).toBe(0);
  });

  test('disposeSideChatStore drops the closed tab’s store and quote', () => {
    const session = makeFakeSession({});
    const lifecycle = createSideChatLifecycle({
      ipc: createNoopChatIpc(),
      chatSession: session.bridge,
      ...makeTabs(),
      flush: () => {},
    });
    const store = lifecycle.getSideChatStore('tab-1');
    lifecycle.setSideChatAnchor('tab-1', ANCHOR_A);
    lifecycle.disposeSideChatStore('tab-1');
    expect(lifecycle.sideChatAnchor('tab-1')).toBeNull();
    expect(lifecycle.getSideChatStore('tab-1')).not.toBe(store);
    lifecycle.dispose();
  });

  test('promoteSideChatThread sends the transcript to Main, preserves Main draft, and closes the tab with auto-open suspended', async () => {
    let seq = 0;
    const rows: Array<Record<string, unknown>> = [];
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      async createThread() {
        return { threadId: 'side-tid', turnId: null, firstSeq: '0', lastSeq: '0' };
      },
      async openThread(threadId) {
        return {
          threadId,
          title: 'Side chat',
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
    const tabs = makeTabs();
    const lifecycle = createSideChatLifecycle({
      ipc,
      chatSession: session.bridge,
      ...tabs,
      flush: () => {},
    });

    const store = lifecycle.getSideChatStore('tab-p1');
    await store.open('Side chat');
    await store.send('Check cache TTL');
    await lifecycle.promoteSideChatThread('tab-p1');

    expect(session.sentPrompts).toHaveLength(1);
    expect(session.sentPrompts[0]).toContain('Question: Check cache TTL');
    expect(session.getDraft()).toEqual(originalDraft);
    expect(tabs.closed).toEqual(['tab-p1']);
    expect(store.turns()).toHaveLength(0);
    expect(store.threadId()).toBeNull();
    // A retained exit-animating pane cannot leak a fresh thread.
    expect(store.autoOpenSuspended?.()).toBe(true);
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

  test('createModelQuoteAnchor pins a model quote with the same quote block a first send carries', () => {
    const anchor = createModelQuoteAnchor('Line one\nLine two', 'thread-x');
    expect(anchor.text).toBe('Line one\nLine two');
    expect(passageAnchorKey(anchor)).toContain('model-quote:thread-x');
    expect(formatSideChatTranscript(anchor, [])).toBe('> Line one\n> Line two');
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
        title: 'Side chat',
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
      ...makeTabs(),
      flush: () => {},
    });
    const store = lifecycle.getSideChatStore('tab-keyed');
    await store.open('Side chat');
    await store.send('Question');
    await lifecycle.promoteSideChatThread('tab-keyed');

    expect(drafts.get('session-A')).toEqual(createOrderedDraft('Draft A'));
    expect(drafts.get('session-B')).toEqual(createOrderedDraft('Draft B'));
    lifecycle.dispose();
  });
});
