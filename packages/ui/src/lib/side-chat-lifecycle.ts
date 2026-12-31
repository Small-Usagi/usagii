/**
 * Owns the lifecycle of the shell's Side chat tabs: one `SideThreadStore` per `'side-chat'` tab, each
 * with an optional quoted passage from Main pinned on top (its anchor).
 *
 * Extracted out of `AppShell.tsx` so store creation, transcript promotion, draft preservation,
 * tab-move store transfer, and shell unmount disposal stay isolated, small, and directly unit-testable.
 */
import { escapeComposerText, type PermissionLevel, type ReasoningEffort } from '@usagii/shared';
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
import { createSyncedSignal, withoutSyncFlush } from './sync-signal';

/** Narrow session contract satisfied by `ChatSession`. */
export interface SideChatSessionBridge {
  /** Main's open session, recorded as a new side thread's parent. */
  readonly activeThreadId?: Accessor<string | null>;
  readonly preset: Accessor<string>;
  readonly route: Accessor<ComposerRoute>;
  readonly selectedHarnessId: Accessor<string | null>;
  readonly modelId: Accessor<string | null>;
  readonly providerId: Accessor<string | null>;
  readonly effort: Accessor<ReasoningEffort>;
  readonly permission: Accessor<PermissionLevel | null>;
  readonly currentDraft: Accessor<OrderedDraftState>;
  readonly currentDraftKey?: () => string;
  /** Shell-wide "By the way…" request: a new anchor here opens a Side chat tab quoting it. */
  readonly sideChat: Accessor<SideChatState>;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly updateDraftForKey?: (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  readonly sendCurrentDraft: (
    effortOverride?: ReasoningEffort,
  ) => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
  /** Consumes the shell-wide "By the way…" request once a tab holds its passage. */
  readonly discardSideChat: () => void;
}

export interface SideChatLifecycleDeps {
  readonly ipc: ChatSessionIpc;
  readonly chatSession: SideChatSessionBridge;
  /** Closes the Side chat tab with this id, if it is still open. */
  readonly closeSideChatTab: (tabId: string) => void;
  /**
   * Opens a new Side chat tab and returns its id, or focuses `existingTabId` when given and still
   * open. Returns `null` when no tab could be opened.
   */
  readonly openSideChatTab: (existingTabId?: string) => string | null;
  /** Optional hook called when a side thread is created (e.g. bind to Main's checkout). */
  readonly onThreadCreated?: (threadId: string) => Promise<void> | void;
  /** Optional flush override for tests; defaults to Solid's `flush`. */
  readonly flush?: () => void;
}

export interface SideChatLifecycle {
  /** The tab's own side thread, created on first use. */
  readonly getSideChatStore: (tabId: string) => SideThreadStore;
  /** The passage pinned on top of the tab, or `null` (reactive). */
  readonly sideChatAnchor: (tabId: string) => PassageAnchor | null;
  /** Pins `anchor` on top of the tab (or clears it with `null`). */
  readonly setSideChatAnchor: (tabId: string, anchor: PassageAnchor | null) => void;
  /** Remove quote: drops the tab's passage and keeps its thread. */
  readonly removeSideChatQuote: (tabId: string) => void;
  /** Disposes the tab's store and quote (tab closed). Does not delete the engine thread. */
  readonly disposeSideChatStore: (tabId: string) => void;
  /** Moves a tab's store and quote to a new tab id (tab moved between panes / windows). */
  readonly transferSideChatStore: (fromTabId: string, toTabId: string) => void;
  readonly sideThreadSelection: () => SideThreadSendSelection;
  /** Sends the tab's conversation to Main; on success closes the tab. */
  readonly promoteSideChatThread: (tabId: string) => Promise<void>;
  /** Clear chat: resets the tab in place on a fresh thread and drops its quote. */
  readonly clearSideChatThread: (tabId: string) => void;
  /** Handles a "By the way…" passage: opens (or focuses) the Side chat tab that quotes it. */
  readonly syncQuoteAnchor: (anchor: PassageAnchor | null) => void;
  readonly dispose: () => void;
}

/**
 * Formats a side-chat conversation into a single prompt for Main.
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

/**
 * Anchor for a passage an AI model pinned through `open_side_chat { quote }`: it has no position in a
 * Main message, so it is keyed by `sourceId` (the side thread or tab) and spans the whole quote.
 */
export function createModelQuoteAnchor(text: string, sourceId: string): PassageAnchor {
  return {
    messageId: `model-quote:${sourceId}`,
    revision: 0,
    partOrdinal: 0,
    utf16Start: 0,
    utf16End: text.length,
    text,
    prefix: '',
    suffix: '',
  };
}

/** Stable identity of a quoted passage (same passage → same key). */
export function passageAnchorKey(anchor: PassageAnchor): string {
  return `${anchor.messageId}:${anchor.revision}:${anchor.partOrdinal}:${anchor.utf16Start}:${anchor.utf16End}`;
}

export function createSideChatLifecycle(deps: SideChatLifecycleDeps): SideChatLifecycle {
  const flushSync = deps.flush ?? solidFlush;
  const onThreadCreated = deps.onThreadCreated;
  const storeOptions = {
    // The session the side chat opens beside is the side thread's parent.
    parentThreadId: () => deps.chatSession.activeThreadId?.() ?? null,
    ...(onThreadCreated
      ? {
          onThreadCreated: async (threadId: string): Promise<void> => {
            await onThreadCreated(threadId);
          },
        }
      : {}),
  };
  const stores = new Map<string, SideThreadStore>();
  // Controller-owned, read by panes: a synced external-store signal (Solid 2.0 rules).
  const [anchors, setAnchors] = createSyncedSignal<Readonly<Record<string, PassageAnchor>>>({});

  const getSideChatStore = (tabId: string): SideThreadStore => {
    let store = stores.get(tabId);
    if (!store) {
      store = createSideThreadStore(deps.ipc, storeOptions);
      stores.set(tabId, store);
    }
    return store;
  };

  const sideChatAnchor = (tabId: string): PassageAnchor | null => anchors()[tabId] ?? null;

  const setSideChatAnchor = (tabId: string, anchor: PassageAnchor | null): void => {
    const current = anchors();
    if ((current[tabId] ?? null) === anchor) return;
    if (anchor) {
      setAnchors({ ...current, [tabId]: anchor });
      return;
    }
    const { [tabId]: _removed, ...rest } = current;
    setAnchors(rest);
  };

  const removeSideChatQuote = (tabId: string): void => {
    setSideChatAnchor(tabId, null);
  };

  const tabIdOfStore = (store: SideThreadStore): string | null => {
    for (const [tabId, candidate] of stores) {
      if (candidate === store) return tabId;
    }
    return null;
  };

  const disposeSideChatStore = (tabId: string): void => {
    setSideChatAnchor(tabId, null);
    const store = stores.get(tabId);
    if (!store) return;
    store.dispose();
    stores.delete(tabId);
  };

  const transferSideChatStore = (fromTabId: string, toTabId: string): void => {
    if (fromTabId === toTabId) return;
    const store = stores.get(fromTabId);
    const anchor = sideChatAnchor(fromTabId);
    if (store) {
      stores.delete(fromTabId);
      stores.set(toTabId, store);
    }
    if (anchor) {
      setSideChatAnchor(fromTabId, null);
      setSideChatAnchor(toTabId, anchor);
    }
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
    deps.chatSession.updateCurrentDraft(() => createOrderedDraft(escapeComposerText(prompt)));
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

  const promoteSideChatThread = async (tabId: string): Promise<void> => {
    const store = stores.get(tabId);
    if (!store) return;
    const promotedAnchor = sideChatAnchor(tabId);
    const promotedThreadId = store.threadId();
    const prompt = formatSideChatTranscript(promotedAnchor, store.turns(), store.streamingText());
    if (!prompt) return;

    const outcome = await sendTranscriptToMain(prompt);
    if (outcome !== 'accepted' && outcome !== 'unknown') return;

    // The tab may have moved (new id) or been cleared / re-quoted while Main's send was in flight:
    // only close the pane that still shows the conversation that was promoted.
    const currentTabId = tabIdOfStore(store);
    const stillPromotedPane =
      currentTabId !== null &&
      sideChatAnchor(currentTabId) === promotedAnchor &&
      store.threadId() === promotedThreadId;
    if (!stillPromotedPane) return;
    // Suspend automatic reopening before closing/resetting so a retained exit-animating pane
    // in RightSplitHost never leaks a fresh empty thread.
    store.reset({ suspendAutoOpen: true });
    deps.closeSideChatTab(currentTabId);
    flushSync();
    disposeSideChatStore(currentTabId);
  };

  const clearSideChatThread = (tabId: string): void => {
    setSideChatAnchor(tabId, null);
    const store = stores.get(tabId);
    // reset() without `suspendAutoOpen` re-enables auto-open, so the pane opens a fresh thread.
    store?.reset();
  };

  const syncQuoteAnchor = (anchor: PassageAnchor | null): void => {
    if (!anchor) return;
    const key = passageAnchorKey(anchor);
    // The same passage asked about again focuses the tab already quoting it.
    let existingTabId: string | undefined;
    for (const [tabId, held] of Object.entries(anchors())) {
      if (passageAnchorKey(held) === key) {
        existingTabId = tabId;
        break;
      }
    }
    const tabId = deps.openSideChatTab(existingTabId);
    if (tabId !== null) {
      const store = getSideChatStore(tabId);
      if (tabId !== existingTabId) {
        // A reused tab id (e.g. a split's root tab) starts over on this passage.
        if (sideChatAnchor(tabId) !== null || store.turns().length > 0) store.reset();
        setSideChatAnchor(tabId, anchor);
      }
      store.resumeAutoOpen?.();
    }
    // The tab holds the passage now; consume the shell-wide request so the next one fires again.
    deps.chatSession.discardSideChat();
  };

  const dispose = (): void => {
    for (const store of stores.values()) {
      store.dispose();
    }
    stores.clear();
    // Runs from the shell's unmount cleanup: queue the write instead of forcing a flush there.
    withoutSyncFlush(() => setAnchors({}));
  };

  return {
    getSideChatStore,
    sideChatAnchor,
    setSideChatAnchor,
    removeSideChatQuote,
    disposeSideChatStore,
    transferSideChatStore,
    sideThreadSelection,
    promoteSideChatThread,
    clearSideChatThread,
    syncQuoteAnchor,
    dispose,
  };
}
