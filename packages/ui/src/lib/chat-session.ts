import type { AhpClient } from './ahp-client';
import { subscribeAhp } from './chat-session/ahp-bridge';
import type { ChatSession, ChatSessionOptions } from './chat-session/api';
import { createComposerSelection } from './chat-session/composer-selection';
import { createDraftsBridge } from './chat-session/drafts-bridge';
import { createGenUiLive } from './chat-session/genui-live';
import { createLocalOpLedger } from './chat-session/genui-local-ops';
import { createLocalRetry } from './chat-session/genui-local-retry';
import { createLocalSaves } from './chat-session/genui-local-save';
import { createPassages } from './chat-session/passages';
import { createFollowUpQueue } from './chat-session/queue';
import { createReadModel } from './chat-session/read-model';
import { createSending } from './chat-session/sending';
import { createChatState } from './chat-session/state';
import { createStreaming } from './chat-session/streaming';
import { createThreadHydration, type ThreadHydration } from './chat-session/thread-hydration';
import { createThreadList, type ThreadList } from './chat-session/threads';
import { createTitlesAndRecap } from './chat-session/titles-and-recap';
import { createTurnActions } from './chat-session/turn-actions';
import type { ChatSessionIpc } from './engine-ipc';

export type { ChatSession, ChatSessionOptions } from './chat-session/api';
export { parseRowsIntoTurns } from './chat-session/hydrate';
export {
  fitSessionContext,
  sessionContextHeader,
  truncateToGraphemes,
  withoutSessionContext,
} from './chat-session/session-context';
export type {
  CompactionInProgress,
  HydratedActivity,
  HydratedAutoVerifyReceipt,
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedPlanEntry,
  HydratedTurn,
  NewSessionCheckout,
  SideChatState,
} from './chat-session/types';

/**
 * Reactive workspace session binding per-thread drafts, streaming display, search, grants and Side Chat.
 *
 * @primitive createChatSession
 * @invariants
 * - Builds the modules in `chat-session/` and holds no chat logic itself. Callers import from this file only.
 * - Modules never import this file. Where two need each other at run time (polling and hydration, UI blocks and
 *   hydration), the later one is handed over as a callback here.
 * - Subscriptions start in one fixed order: AHP, UI blocks, queue, compaction, titles. `dispose` ends them all.
 * @consumers `AppShell`, `components/shell/*`, `ChatWorkspace`, `Composer`, `Timeline`
 */
export function createChatSession(
  ipc: ChatSessionIpc,
  options: ChatSessionOptions = {},
): ChatSession {
  const ahp: AhpClient | undefined = options.ahp;
  const state = createChatState();
  const { life } = state;
  const drafts = createDraftsBridge({ state, ipc, draftStorage: options.draftStorage });
  const composer = createComposerSelection({
    state,
    ipc,
    drafts,
    options,
    onPermissionApplied: (threadId) => {
      void actions.refreshApprovals(threadId);
    },
  });
  const queue = createFollowUpQueue({ state, ipc });
  const streaming = createStreaming({
    state,
    ipc,
    pollIntervalMs: options.pollIntervalMs ?? 50,
    hydrateThread: (threadId) => hydration.hydrateThread(threadId),
    refreshThreads: () => threads.refreshThreads(),
  });
  const ledger = createLocalOpLedger(life);
  const genUi = createGenUiLive({
    state,
    ipc,
    ledger,
    rehydrate: (threadId) => hydration.hydrateThread(threadId, true),
    refreshThreads: () => threads.refreshThreads(),
  });
  const hydration: ThreadHydration = createThreadHydration({
    state,
    ipc,
    streaming,
    composer,
    genUi,
  });
  const titles = createTitlesAndRecap({
    state,
    ipc,
    // Peek: a new compaction row must not resume the thread's queued follow-ups.
    rehydrate: (threadId) => hydration.hydrateThread(threadId, true, true),
    onTitleApplied: () => threads.invalidateRefresh(),
  });
  const threads: ThreadList = createThreadList({
    state,
    ipc,
    drafts,
    composer,
    hydration,
    queue,
    titles,
  });
  const actions = createTurnActions({ state, ipc, ahp, composer, streaming, hydration, threads });
  const sending = createSending({
    state,
    ipc,
    ahp,
    onNewSessionThreadCreated: options.onNewSessionThreadCreated,
    drafts,
    composer,
    streaming,
    hydration,
    threads,
    queue,
    actions,
  });
  const passages = createPassages({ state, ipc, drafts, composer, hydration, threads });
  const saves = createLocalSaves({ state, ipc, ledger, live: genUi });
  const { retryUiLocalSave } = createLocalRetry({ state, ledger, saves });

  const unsubscribeAhp =
    ahp &&
    subscribeAhp({
      ahp,
      state,
      ipc,
      hydrateThread: hydration.hydrateThread,
      refreshThreads: threads.refreshThreads,
      refreshChecklist: actions.refreshChecklist,
    });
  const unsubscribeGenUi = genUi.subscribeGenUi();
  const unsubscribeQueue = ipc.subscribeQueue?.((payload) => {
    if (life.disposed) return;
    queue.applyQueuePush(payload.threadId, payload.items);
  });

  const unsubscribeCompaction = ipc.subscribeCompaction?.((payload) => {
    if (life.disposed) return;
    titles.applyCompactionPush(payload);
  });

  const unsubscribeThreadTitles = ipc.subscribeThreadTitles?.((payload) => {
    if (life.disposed) return;
    titles.applyThreadTitle(payload.threadId, payload.title);
  });

  const dispose = (): void => {
    life.disposed = true;
    void drafts.flushDrafts();
    streaming.stopPolling();
    state.hotThreads.clear();
    unsubscribeAhp?.();
    unsubscribeGenUi?.();
    unsubscribeQueue?.();
    unsubscribeCompaction?.();
    unsubscribeThreadTitles?.();
    titles.stopCompactionTimers();
  };

  return {
    ...createReadModel({
      threads: state.threads,
      filter: threads.filter,
      activeThreadId: state.activeThreadId,
      activeThread: state.activeThread,
      streamingTextByTurn: streaming.streamingTextByTurn,
      streamingReasoningByTurn: streaming.streamingReasoningByTurn,
      searchQuery: threads.searchQuery,
      searchHits: threads.searchHits,
      preset: composer.preset,
      agents: composer.agents,
      route: composer.route,
      harnesses: composer.harnesses,
      harnessPicker: composer.harnessPicker,
      selectedHarnessId: composer.selectedHarnessId,
      modelId: composer.modelId,
      providerId: composer.providerId,
      defaultNewSession: composer.defaultNewSession,
      effort: composer.effort,
      permission: composer.permission,
      appPermission: composer.appPermission,
      appModel: composer.appModel,
      isLocalFavorite: composer.isLocalFavorite,
      pendingApprovals: state.pendingApprovals,
      hasPendingQuestion: () => state.pendingQuestions.isWaiting(state.activeThreadId()),
      lastHandoff: state.lastHandoff,
      switchReplayOverride: state.switchReplayOverride,
      currentDraft: drafts.currentDraft,
      checklistTurnId: state.checklistTurnId,
      checklistItems: state.checklistItems,
      checklistStale: state.checklistStale,
      attachments: hydration.attachments,
      notes: passages.notes,
      highlightedAnchor: passages.highlightedAnchor,
      turnJump: passages.turnJump,
      thumbsUp: passages.thumbsUp,
      sideChat: passages.sideChat,
      errorCode: state.errorCode,
      newSessionDrafts: drafts.newSessionDrafts,
      openDraftId: drafts.openDraftId,
      newSessionProjectId: drafts.newSessionProjectId,
      lastNewSessionThread: drafts.lastNewSessionThread,
      hotThreadIds: hydration.hotThreadIds,
      draftCaret: drafts.draftCaret,
      currentDraftKey: drafts.draftKey,
      queuedItems: queue.queuedItems,
      compactionInProgress: titles.compactionInProgress,
      genUiBlocksForTurn: genUi.genUiBlocksForTurn,
    }),
    setPreset: composer.setPreset,
    setRoute: composer.setRoute,
    setHarnessPicker: composer.setHarnessPicker,
    setSelectedHarnessId: composer.setSelectedHarnessId,
    setModelId: composer.setModelId,
    setModelSelection: composer.setModelSelection,
    setDefaultNewSession: composer.setDefaultNewSession,
    setEffort: composer.setEffort,
    setPermission: composer.setPermission,
    setAppPermission: composer.setAppPermission,
    setLocalFavorite: composer.setLocalFavorite,
    dismissError: () => {
      state.setErrorCode(null);
    },
    refreshApprovals: actions.refreshApprovals,
    setSwitchReplayOverride: state.setSwitchReplayOverride,
    load: threads.load,
    refreshThreads: threads.refreshThreads,
    refreshHarnesses: composer.refreshHarnesses,
    switchThreadHarness: actions.switchThreadHarness,
    respondToApproval: actions.respondToApproval,
    setThreadWorktree: actions.setThreadWorktree,
    setFilter: threads.setFilter,
    createAndOpenThread: threads.createAndOpenThread,
    startNewSession: threads.startNewSession,
    openNewSessionDraft: threads.openNewSessionDraft,
    syncDrafts: drafts.syncDrafts,
    retargetNewSession: threads.retargetNewSession,
    releaseProjectDraft: threads.releaseProjectDraft,
    selectThread: threads.selectThread,
    evictColdThreads: hydration.evictColdThreads,
    renameThread: titles.renameThread,
    archiveThread: threads.archiveThread,
    deleteThread: threads.deleteThread,
    pinThread: threads.pinThread,
    search: threads.search,
    jumpToSearchHit: threads.jumpToSearchHit,
    updateCurrentDraft: drafts.updateCurrentDraft,
    setDraftCaret: drafts.setDraftCaret,
    updateDraftForThread: drafts.updateDraftForThread,
    updateDraftForKey: drafts.updateLiveDraftForKey,
    attachImageAsync: drafts.attachImageAsync,
    sendCurrentDraft: sending.sendCurrentDraft,
    sendMidStream: sending.sendMidStream,
    rewindTurn: actions.rewindTurn,
    undoRewind: actions.undoRewind,
    listQueue: queue.listQueue,
    cancelQueued: queue.cancelQueued,
    promoteQueued: queue.promoteQueued,
    stopActiveTurn: actions.stopActiveTurn,
    retryTurn: actions.retryTurn,
    splitFromTurn: actions.splitFromTurn,
    toggleChecklistItem: actions.toggleChecklistItem,
    refreshChecklist: actions.refreshChecklist,
    refreshAttachments: actions.refreshAttachments,
    grantAttachment: actions.grantAttachment,
    revokeAttachment: actions.revokeAttachment,
    commentOnPassage: passages.commentOnPassage,
    addPassageToNotes: passages.addPassageToNotes,
    togglePassageThumbsUp: passages.togglePassageThumbsUp,
    jumpToNote: passages.jumpToNote,
    jumpToTurn: passages.jumpToTurn,
    fetchToolOutput: actions.fetchToolOutput,
    readImage: actions.readImage,
    openSideChat: passages.openSideChat,
    hideSideChat: passages.hideSideChat,
    discardSideChat: passages.discardSideChat,
    askSideChat: passages.askSideChat,
    promoteSideChat: passages.promoteSideChat,
    submitUiInteraction: genUi.submitUiInteraction,
    dispatchUiLocalPatch: saves.dispatchUiLocalPatch,
    retryUiLocalSave,
    dispose,
  };
}
