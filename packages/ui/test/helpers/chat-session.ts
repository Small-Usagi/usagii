import type { PendingApprovalItem, ThreadListItem } from '@usagii/shared';
import type { ChatSession, HydratedTurn } from '../../src/lib/chat-session';
import type { PayloadOf } from '../../src/lib/engine-ipc';
import { createOrderedDraft, type OrderedDraftState } from '../../src/lib/ordered-draft';
import { createSyncedSignal as createSignal } from '../../src/lib/sync-signal';

export const DEFAULT_OPENCODE_HARNESS: PayloadOf<'harness.list.result'>['harnesses'][number] = {
  harnessId: 'opencode',
  displayName: 'OpenCode',
  availability: 'available',
  blocker: null,
  verifiedVersion: '2.1.0',
  enforceableReadOnly: true,
  isCustom: false,
  supportsModel: false,
  supportsEffort: false,
  customEndpointStyles: [],
};

/** Builds a completed `HydratedTurn` fixture with optional index and field overrides. */
export function makeHydratedTurn(index = 1, overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: `turn-${index}`,
    presetId: 'builder',
    presetVersion: 1,
    route: 'acp',
    harnessId: 'opencode',
    model: 'sonnet',
    effort: 'default',
    permission: 'ask',
    prompt: `User prompt ${index}`,
    parts: [{ ordinal: 0, kind: 'text', text: `User prompt ${index}` }],
    assistantText: `Assistant response number ${index}`,
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    reason: 'done',
    needsReview: false,
    lastSeq: '1',
    byteEnd: 0,
    startedAt: 1_700_000_000_000 + index * 1000,
    endedAt: 1_700_000_000_500 + index * 1000,
    ...overrides,
  };
}

export interface FakeChatSessionOptions {
  readonly turns?: readonly HydratedTurn[];
  readonly threads?: readonly ThreadListItem[];
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly harnesses?: PayloadOf<'harness.list.result'>['harnesses'];
  readonly onRespondApproval?: (requestId: string, decision: string) => void;
  readonly overrides?: Record<string, unknown>;
}

/** Builds a stub `ChatSession` suitable for Timeline, Composer, and alignment unit tests. */
export function makeFakeChatSession(options: FakeChatSessionOptions = {}): ChatSession {
  const noop = () => {};
  const asyncNoop = async () => {};
  const threads = options.threads ?? [];
  const turns = options.turns ?? [];
  const harnesses = options.harnesses ?? [DEFAULT_OPENCODE_HARNESS];
  const activeThreadId = threads[0]?.threadId ?? 'thread-1';

  return {
    harnesses: () => harnesses,
    modelsByHarness: () => ({}),
    threads: () => threads,
    threadFilter: () => 'active',
    activeThreadId: () => activeThreadId,
    activeThread: () => ({
      threadId: activeThreadId,
      title: 'Test Thread',
      archived: false,
      pinned: false,
      turns,
    }),
    streamingTextByTurn: () => ({}),
    pendingApprovals: () => options.pendingApprovals ?? [],
    checklistItems: () => [],
    checklistStale: () => false,
    highlightedAnchor: () => null,
    savedNotes: () => [],
    sideChat: () => [],
    thumbsUp: () => ({}),
    setThreadFilter: asyncNoop,
    createThread: async () => activeThreadId,
    openThread: asyncNoop,
    setThreadArchived: asyncNoop,
    setThreadPinned: asyncNoop,
    sendTurn: async () => null,
    stopTurn: asyncNoop,
    retryTurn: asyncNoop,
    respondToApproval: async (requestId: string, decision: string) => {
      options.onRespondApproval?.(requestId, decision);
    },
    toggleChecklistItem: asyncNoop,
    refreshChecklist: asyncNoop,
    commentOnPassage: noop,
    openSideChat: noop,
    addPassageToNotes: noop,
    togglePassageThumbsUp: noop,
    highlightAnchor: noop,
    splitFromTurn: asyncNoop,
    promoteSideChat: asyncNoop,
    discardSideChat: noop,
    clearError: noop,
    error: () => null,
    directRouteConfigured: () => false,
    setOpenRouterKey: async () => false,
    removeOpenRouterKey: asyncNoop,
    setPreset: noop,
    selectedPreset: () => 'builder',
    ...options.overrides,
  } as unknown as ChatSession;
}

/** Builds a reactive `ChatSession` stub with live draft and permission signals. */
export function makeBaseChatSession(
  options: {
    readonly threads?: readonly ThreadListItem[];
    readonly activeTurns?: readonly HydratedTurn[];
    readonly permission?: 'full' | 'ask' | 'read_only';
    readonly initialDraftText?: string;
  } = {},
): {
  session: ChatSession;
  getDraftText: () => string;
  setPermissionSignal: (p: 'full' | 'ask' | 'read_only') => void;
} {
  const [draft, setDraft] = createSignal<OrderedDraftState>(
    createOrderedDraft(options.initialDraftText ?? ''),
  );
  const [permission, setPermission] = createSignal<'full' | 'ask' | 'read_only' | null>(
    options.permission ?? 'ask',
  );

  const session = makeFakeChatSession({
    threads: options.threads,
    turns: options.activeTurns,
    overrides: {
      searchQuery: () => '',
      searchHits: () => [],
      preset: () => 'builder',
      route: () => 'fake',
      selectedHarnessId: () => null,
      modelId: () => null,
      providerId: () => null,
      effort: () => 'default',
      permission,
      renderMode: () => 'auto',
      errorCode: () => null,
      contextTokens: () => 1000,
      localFavorites: () => ({}),
      isLocalFavorite: () => false,
      harnessPicker: () => ({ order: [], hidden: [] }),
      setHarnessPicker: () => {},
      defaultNewSession: () => null,
      currentDraft: draft,
      updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => {
        setDraft((prev) => updater(prev));
      },
      setPermission: (next: 'full' | 'ask' | 'read_only' | null) => setPermission(next),
      setEffort: () => {},
      setRoute: () => {},
      setSelectedHarnessId: () => {},
      setModelId: () => {},
      setProviderId: () => {},
      setLocalFavorite: () => {},
      setDefaultNewSession: () => {},
      sendCurrentDraft: async () => null,
      stopActiveTurn: async () => {},
      selectThread: async () => {},
      createAndOpenThread: async () => 'thread-2',
      startNewSession: () => {},
      filter: () => 'active',
      setFilter: async () => {},
      search: async () => {},
    },
  });

  return {
    session,
    getDraftText: () =>
      draft()
        .parts.map((p) => (p.kind === 'text' ? p.text : ''))
        .join(''),
    setPermissionSignal: (p) => setPermission(p),
  };
}
