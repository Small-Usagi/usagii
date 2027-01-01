import type { SearchHitItem, ThreadFilter, ThreadListItem } from '@usagii/shared';
import type { ChatSessionIpc } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { ComposerSelection } from './composer-selection';
import type { DraftsBridge } from './drafts-bridge';
import type { FollowUpQueue } from './queue';
import type { ChatState } from './state';
import type { ThreadHydration } from './thread-hydration';
import type { TitlesAndRecap } from './titles-and-recap';

/** Sessions per request; the most the engine hands out at once. */
const THREAD_PAGE_SIZE = 128;
const SEARCH_PAUSE_MS = 120;

/** Keeps the objects of unchanged rows, so the sidebar does not draw them again. */
const mergeThreadItems = (
  prev: readonly ThreadListItem[],
  next: readonly ThreadListItem[],
): readonly ThreadListItem[] => {
  const byId = new Map(prev.map((item) => [item.threadId, item]));
  return next.map((item) => {
    const old = byId.get(item.threadId);
    if (
      old &&
      old.title === item.title &&
      old.archived === item.archived &&
      old.pinned === item.pinned &&
      old.updatedAt === item.updatedAt &&
      old.activeTurnId === item.activeTurnId &&
      old.reviewStatus === item.reviewStatus &&
      old.outcomeAt === item.outcomeAt &&
      old.attention?.kind === item.attention?.kind &&
      old.attention?.title === item.attention?.title &&
      old.attention?.detail === item.attention?.detail &&
      old.attention?.count === item.attention?.count &&
      old.lastReply === item.lastReply
    ) {
      return old;
    }
    return item;
  });
};

/**
 * @primitive createThreadList
 * @invariants
 * - The session list with its filter and search, and what opens, closes, archives, pins or deletes a session.
 * - A slower, older list answer never replaces a newer one.
 * - A new session is only a draft; no thread exists until its first message is sent.
 * @consumers `createChatSession`, `sending.ts`, `turn-actions.ts`, `passages.ts`
 */
export function createThreadList(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly drafts: DraftsBridge;
  readonly composer: ComposerSelection;
  readonly hydration: ThreadHydration;
  readonly queue: FollowUpQueue;
  readonly titles: TitlesAndRecap;
}) {
  const { ipc } = deps;
  const {
    setThreads,
    activeThreadId,
    setActiveThreadId,
    setActiveThread,
    setPendingApprovals,
    setChecklistTurnId,
    setChecklistItems,
    setChecklistStale,
    setErrorCode,
    captureError,
    hotThreads,
    life,
  } = deps.state;
  const {
    newSessionProjectId,
    newSessionDrafts,
    restoreDrafts,
    takeBlankDraft,
    openDraft,
    findDraft,
    moveOpenDraft,
    forgetDraft,
  } = deps.drafts;
  const { applyHarnesses, applyDefaultNewSession, applyMovedDraft, dropPicks, lastThreadId } =
    deps.composer;
  const { abandonHydration, hydrateThread } = deps.hydration;
  const { listQueue } = deps.queue;
  const { migrateStoredRenames } = deps.titles;
  const [filter, setFilterSignal] = createSyncedSignal<ThreadFilter>('active');
  const [searchQuery, setSearchQuery] = createSyncedSignal('');
  const [searchHits, setSearchHits] = createSyncedSignal<readonly SearchHitItem[]>([]);

  let threadsAsked = 0;
  let threadsShown = 0;
  let threadsInFlight = 0;
  /** Every session, not only the newest: the engine hands them out in pages. */
  const listAllThreads = async (): Promise<readonly ThreadListItem[]> => {
    const items = new Map<string, ThreadListItem>();
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof ipc.listThreads>> = await ipc.listThreads(
        cursor,
        THREAD_PAGE_SIZE,
      );
      for (const item of page.items) items.set(item.threadId, item);
      cursor = page.nextCursor === cursor ? null : page.nextCursor;
    } while (cursor !== null && !life.disposed);
    return [...items.values()];
  };

  const refreshThreads = async (): Promise<void> => {
    threadsAsked += 1;
    const asked = threadsAsked;
    threadsInFlight += 1;
    try {
      const items = await listAllThreads();
      // A slower, older answer must not replace a newer one.
      if (!life.disposed && asked > threadsShown) {
        threadsShown = asked;
        // Preserve existing references for unchanged rows so `<For>` in the sidebar does not
        // recreate DOM nodes (which restarts the Running-pill spinner and eats in-flight clicks).
        setThreads((prev) => mergeThreadItems(prev, items));
      }
    } catch (err) {
      captureError(err);
    } finally {
      threadsInFlight -= 1;
    }
  };

  /** Discards any in-flight refresh (e.g. after a title update) and reruns it so stale pages cannot win. */
  const invalidateRefresh = (): void => {
    if (threadsInFlight === 0) return;
    threadsShown = threadsAsked;
    void refreshThreads();
  };

  const load = async (): Promise<void> => {
    void restoreDrafts();
    threadsAsked += 1;
    const asked = threadsAsked;
    threadsInFlight += 1;
    try {
      const [currentFilter, list, harnessList] = await Promise.all([
        ipc.getThreadFilter(),
        listAllThreads(),
        ipc.listHarnesses().catch(() => []),
      ]);
      if (life.disposed) return;
      setFilterSignal(currentFilter);
      if (asked > threadsShown) {
        threadsShown = asked;
        setThreads(list);
      }
      applyHarnesses(harnessList);
      void migrateStoredRenames();

      const last = lastThreadId();
      const firstId = (list.find((item) => item.threadId === last) ?? list[0])?.threadId;
      if (firstId && !activeThreadId()) {
        await hydrateThread(firstId);
      }
    } catch (err) {
      captureError(err);
    } finally {
      threadsInFlight -= 1;
    }
  };

  const setFilter = async (next: ThreadFilter): Promise<void> => {
    try {
      setErrorCode(null);
      const saved = await ipc.setThreadFilter(next);
      setFilterSignal(saved);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  /**
   * Leaves the open thread for a new-session draft. No thread exists until the first message is
   * sent: sending with no active thread creates one titled from the prompt.
   */
  const showNewDraft = (key: string): void => {
    openDraft(key);
    abandonHydration();
    setErrorCode(null);
    applyDefaultNewSession(newSessionProjectId());
    setActiveThreadId(null);
    setActiveThread(null);
    setChecklistTurnId(null);
    setChecklistItems([]);
    setChecklistStale(false);
    setPendingApprovals([]);
  };

  const startNewSession = (projectId: string | null = null): void => {
    showNewDraft(takeBlankDraft(projectId, dropPicks));
  };

  const openNewSessionDraft = (id: string): void => {
    const key = findDraft(id);
    if (key !== undefined) showNewDraft(key);
  };

  const retargetNewSession = (projectId: string | null): void => {
    if (activeThreadId() !== null) return;
    if (moveOpenDraft(projectId)) applyMovedDraft(projectId);
  };

  const releaseProjectDraft = (projectId: string): 'kept' | 'empty' => {
    if (activeThreadId() === null && newSessionProjectId() === projectId) startNewSession(null);
    return newSessionDrafts().some((draft) => draft.projectId === projectId) ? 'kept' : 'empty';
  };

  const createAndOpenThread = async (title: string): Promise<string | null> => {
    try {
      setErrorCode(null);
      const cleanTitle = title.trim() || 'New conversation';
      const accepted = await ipc.createThread(cleanTitle);
      applyDefaultNewSession();
      await refreshThreads();
      await hydrateThread(accepted.threadId);
      return accepted.threadId;
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const selectThread = async (threadId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await hydrateThread(threadId);
      await listQueue(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const archiveThread = async (threadId: string, archived: boolean): Promise<boolean> => {
    let written = false;
    try {
      setErrorCode(null);
      await ipc.archiveThread(threadId, archived);
      written = true;
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
    return written;
  };

  const deleteThread = async (
    threadId: string,
    homeProjectId?: string | null,
  ): Promise<boolean> => {
    if (!ipc.deleteThread) {
      setErrorCode('unavailable');
      return false;
    }
    try {
      setErrorCode(null);
      await ipc.deleteThread(threadId);
      forgetDraft(threadId);
      hotThreads.delete(threadId);
      // The open session went away: show a blank draft in its own project instead.
      if (activeThreadId() === threadId) startNewSession(homeProjectId ?? null);
      await refreshThreads();
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const pinThread = async (threadId: string, pinned: boolean): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.pinThread(threadId, pinned);
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  let searchesAsked = 0;
  const search = async (query: string): Promise<void> => {
    searchesAsked += 1;
    const asked = searchesAsked;
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchHits([]);
      return;
    }
    // Typing asks once it pauses, not for every letter.
    await new Promise((resolve) => setTimeout(resolve, SEARCH_PAUSE_MS));
    if (life.disposed || asked !== searchesAsked) return;
    try {
      setErrorCode(null);
      const hits = await ipc.searchThreads(query, 20);
      if (!life.disposed && asked === searchesAsked) {
        setSearchHits(hits);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const jumpToSearchHit = async (hit: SearchHitItem): Promise<void> => {
    await selectThread(hit.threadId);
  };

  return {
    filter,
    searchQuery,
    searchHits,
    refreshThreads,
    invalidateRefresh,
    load,
    setFilter,
    startNewSession,
    openNewSessionDraft,
    retargetNewSession,
    releaseProjectDraft,
    createAndOpenThread,
    selectThread,
    archiveThread,
    deleteThread,
    pinThread,
    search,
    jumpToSearchHit,
  };
}

export type ThreadList = ReturnType<typeof createThreadList>;
