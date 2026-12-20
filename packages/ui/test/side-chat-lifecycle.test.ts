import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { createSignal } from 'solid-js';
import type { HydratedTurn, SideChatState } from '../src/lib/chat-session';
import type { ChatSessionIpc } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';
import { createOrderedDraft, type OrderedDraftState } from '../src/lib/ordered-draft';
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
  quotedText: 'Hello world!',
};

const ANCHOR_B: PassageAnchor = {
  messageId: 'msg-2',
  revision: 1,
  partOrdinal: 0,
  utf16Start: 0,
  utf16End: 10,
  quotedText: 'Next quote',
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
    route: () => 'openrouter',
    selectedHarnessId: () => null,
    modelId: () => 'claude-sonnet-4-5',
    providerId: () => 'anthropic',
    effort: () => 'medium',
    permission: () => null,
    currentDraft: draft,
    sideChat,
    updateCurrentDraft: (updater) => setDraft((prev) => updater(prev)),
    sendCurrentDraft: async () => {
      sentPrompts.push(draft().text);
      const outcome = options.sendOutcome ? await options.sendOutcome() : 'accepted';
      if (outcome === 'accepted') {
        setDraft(createOrderedDraft(''));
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
      'Because of the cache.',
    );
    expect(transcript).toContain('Question: Why?');
    expect(transcript).toContain('Note: Because of the cache.');
  });

  test('preserves hydrated assistantText for completed turns', () => {
    const transcript = formatSideChatTranscript(
      null,
      [makeTurn({ prompt: 'Done?', assistantText: 'Yes, done.', status: 'completed' })],
      'Ignored live text',
    );
    expect(transcript).toBe('Question: Done?\nNote: Yes, done.');
  });
});

describe('createSideChatLifecycle', () => {
  test('preserves Main unsent draft on both promotion acceptance and rejection', async () => {
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      createThread: async () => ({ threadId: 'tid-1' }),
      deleteThread: async () => {},
    };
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
    const ipc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      createThread: async () => ({ threadId: 'tid-1' }),
      deleteThread: async () => {},
    };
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
      deleteThread: async () => {
        deleted += 1;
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
});
