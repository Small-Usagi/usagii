/**
 * Owns the lifecycle of the shell's quote side-chat store and parallel-chat pane stores.
 *
 * Extracted out of `AppShell.tsx` so store creation, transcript promotion, draft preservation,
 * tab-move store transfer, and shell unmount disposal stay isolated, small, and directly unit-testable.
 */
import type { PermissionLevel, ReasoningEffort } from '@usagii/shared';
import { type Accessor, flush as solidFlush } from 'solid-js';
import type { HydratedTurn, SideChatState } from './chat-session';
import type { ComposerRoute } from './composer-preferences';
import type { ChatSessionIpc } from './engine-ipc';
import { createOrderedDraft, type OrderedDraftState, toPlainPrompt } from './ordered-draft';
import { formatAnchoredPassageQuote, type PassageAnchor } from './passage-anchor';
import {
  createSideThreadStore,
  type SideThreadSendSelection,
  type SideThreadStore,
} from './side-thread';

/** Narrow session contract satisfied by `ChatSession`. */
export interface SideChatSessionBridge {
  readonly preset: Accessor<'builder' | 'reviewer'>;
  readonly route: Accessor<ComposerRoute>;
  readonly selectedHarnessId: Accessor<string | null>;
  readonly modelId: Accessor<string | null>;
  readonly providerId: Accessor<string | null>;
  readonly effort: Accessor<ReasoningEffort>;
  readonly permission: Accessor<PermissionLevel | null>;
  readonly currentDraft: Accessor<OrderedDraftState>;
  readonly currentDraftKey?: () => string;
  readonly sideChat: Accessor<SideChatState>;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly updateDraftForKey?: (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  readonly sendCurrentDraft: (
    effortOverride?: ReasoningEffort,
  ) => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
  readonly discardSideChat: () => void;
}

export interface SideChatLifecycleDeps {
  readonly ipc: ChatSessionIpc;
  readonly chatSession: SideChatSessionBridge;
  readonly closeSideChatPane: () => void;
  readonly openSideChatPane: () => void;
  /** Optional hook called when a side/parallel thread is created (e.g. bind to Main's checkout). */
  readonly onThreadCreated?: (threadId: string) => Promise<void> | void;
  /** Optional flush override for tests; defaults to Solid's `flush`. */
  readonly flush?: () => void;
}

export interface SideChatLifecycle {
  readonly sideChatStore: SideThreadStore;
  readonly getParallelChatStore: (tabId: string) => SideThreadStore;
  readonly disposeParallelChatStore: (tabId: string) => void;
  readonly transferParallelChatStore: (fromTabId: string, toTabId: string) => void;
  readonly sideThreadSelection: () => SideThreadSendSelection;
  readonly promoteSideChatThread: () => Promise<void>;
  readonly promoteParallelChatThread: (tabId: string) => Promise<void>;
  readonly discardSideChatThread: () => void;
  readonly resetSideChatInPlace: () => void;
  readonly syncQuoteAnchor: (anchor: PassageAnchor | null) => void;
  readonly dispose: () => void;
}

/**
 * Formats a side-chat quote conversation into a single prompt for Main.
 * Includes live streaming text when an open turn has received deltas not yet hydrated into `assistantText`.
 */
export function formatSideChatTranscript(
  anchor: PassageAnchor | null,
  turns: readonly HydratedTurn[],
  liveStreamingText: Readonly<Record<string, string>> = {},
): string {
  const lines: string[] = [];
  const prefix = anchor ? formatAnchoredPassageQuote(anchor) : '';
  if (prefix) lines.push(prefix.trimEnd());
  for (const turn of turns) {
    const prompt =
      prefix && turn.prompt.startsWith(prefix) ? turn.prompt.slice(prefix.length) : turn.prompt;
    if (prompt.trim()) lines.push(`Question: ${prompt.trim()}`);
    const liveText = liveStreamingText[turn.turnId]?.trim() ?? '';
    const answer =
      turn.status === 'open' ? liveText || turn.assistantText.trim() : turn.assistantText.trim();
    if (answer) lines.push(`Note: ${answer}`);
  }
  return lines.join('\n').trim();
}

export function createSideChatLifecycle(deps: SideChatLifecycleDeps): SideChatLifecycle {
  const flushSync = deps.flush ?? solidFlush;
  const onThreadCreated = deps.onThreadCreated;
  const storeOptions = onThreadCreated
    ? {
        onThreadCreated: async (threadId: string): Promise<void> => {
          await onThreadCreated(threadId);
        },
      }
    : undefined;
  const sideChatStore = createSideThreadStore(deps.ipc, storeOptions);
  const parallelChatStores = new Map<string, SideThreadStore>();
  let activeQuoteKey: string | null = null;

  const getParallelChatStore = (tabId: string): SideThreadStore => {
    let store = parallelChatStores.get(tabId);
    if (!store) {
      store = createSideThreadStore(deps.ipc, storeOptions);
      parallelChatStores.set(tabId, store);
    }
    return store;
  };

  const disposeParallelChatStore = (tabId: string): void => {
    const store = parallelChatStores.get(tabId);
    if (!store) return;
    store.dispose();
    parallelChatStores.delete(tabId);
  };

  const transferParallelChatStore = (fromTabId: string, toTabId: string): void => {
    if (fromTabId === toTabId) return;
    const store = parallelChatStores.get(fromTabId);
    if (!store) return;
    parallelChatStores.delete(fromTabId);
    parallelChatStores.set(toTabId, store);
  };

  const sideThreadSelection = (): SideThreadSendSelection => {
    const activeRoute = deps.chatSession.route();
    const chosenModel = deps.chatSession.modelId();
    const chosenProvider = deps.chatSession.providerId();
    const chosenPermission = deps.chatSession.permission();
    return {
      presetId: deps.chatSession.preset(),
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? deps.chatSession.selectedHarnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      effort: deps.chatSession.effort(),
      ...(chosenPermission !== null ? { permission: chosenPermission } : {}),
    };
  };

  const sendTranscriptToMain = async (
    prompt: string,
  ): Promise<'accepted' | 'rejected' | 'unknown' | undefined> => {
    const keyBefore = deps.chatSession.currentDraftKey?.();
    const previousDraft = deps.chatSession.currentDraft();
    deps.chatSession.updateCurrentDraft(() => createOrderedDraft(prompt));
    const outcome = await deps.chatSession.sendCurrentDraft();

    // Restore Main's unsent draft under the session key captured before the send (so switching
    // sessions mid-flight restores Session A without overwriting Session B), unless edited anew.
    if (keyBefore !== undefined && deps.chatSession.updateDraftForKey) {
      deps.chatSession.updateDraftForKey(keyBefore, (afterDraft) => {
        const afterText = toPlainPrompt(afterDraft);
        return afterText === '' || afterText === prompt ? previousDraft : afterDraft;
      });
    } else {
      const afterText = toPlainPrompt(deps.chatSession.currentDraft());
      if (afterText === '' || afterText === prompt) {
        deps.chatSession.updateCurrentDraft(() => previousDraft);
      }
    }
    return outcome;
  };

  const promoteSideChatThread = async (): Promise<void> => {
    const promotedAnchor = deps.chatSession.sideChat().anchor;
    const promotedThreadId = sideChatStore.threadId();
    const prompt = formatSideChatTranscript(
      promotedAnchor,
      sideChatStore.turns(),
      sideChatStore.streamingText(),
    );
    if (!prompt) return;

    const outcome = await sendTranscriptToMain(prompt);

    const stillPromotedPane =
      deps.chatSession.sideChat().anchor === promotedAnchor &&
      sideChatStore.threadId() === promotedThreadId;
    if ((outcome === 'accepted' || outcome === 'unknown') && stillPromotedPane) {
      if (promotedAnchor) {
        // Suspend automatic reopening before closing/resetting so a retained exit-animating pane
        // in RightSplitHost never leaks a fresh empty thread.
        sideChatStore.reset({ suspendAutoOpen: true });
        deps.closeSideChatPane();
        flushSync();
        deps.chatSession.discardSideChat();
        activeQuoteKey = null;
      } else {
        sideChatStore.reset();
      }
    }
  };

  const promoteParallelChatThread = async (tabId: string): Promise<void> => {
    const store = parallelChatStores.get(tabId);
    if (!store) return;
    const promotedThreadId = store.threadId();
    const prompt = formatSideChatTranscript(null, store.turns(), store.streamingText());
    if (!prompt) return;

    const outcome = await sendTranscriptToMain(prompt);

    if (
      (outcome === 'accepted' || outcome === 'unknown') &&
      parallelChatStores.get(tabId) === store &&
      store.threadId() === promotedThreadId
    ) {
      store.reset();
    }
  };

  const discardSideChatThread = (): void => {
    // Suspend automatic reopening before closing/resetting so a retained exit-animating pane
    // in RightSplitHost never leaks a fresh empty thread.
    sideChatStore.reset({ suspendAutoOpen: true });
    deps.closeSideChatPane();
    flushSync();
    deps.chatSession.discardSideChat();
    activeQuoteKey = null;
  };

  const resetSideChatInPlace = (): void => {
    sideChatStore.reset();
  };

  const syncQuoteAnchor = (anchor: PassageAnchor | null): void => {
    if (!anchor) {
      activeQuoteKey = null;
      return;
    }
    const key = `${anchor.messageId}:${anchor.revision}:${anchor.partOrdinal}:${anchor.utf16Start}:${anchor.utf16End}`;
    if (activeQuoteKey !== key) {
      sideChatStore.reset();
      activeQuoteKey = key;
    } else {
      sideChatStore.resumeAutoOpen?.();
    }
    deps.openSideChatPane();
  };

  const dispose = (): void => {
    sideChatStore.dispose();
    for (const store of parallelChatStores.values()) {
      store.dispose();
    }
    parallelChatStores.clear();
  };

  return {
    sideChatStore,
    getParallelChatStore,
    disposeParallelChatStore,
    transferParallelChatStore,
    sideThreadSelection,
    promoteSideChatThread,
    promoteParallelChatThread,
    discardSideChatThread,
    resetSideChatInPlace,
    syncQuoteAnchor,
    dispose,
  };
}
