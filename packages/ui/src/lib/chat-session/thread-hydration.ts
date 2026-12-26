import type { CommittedRow, HydratedMessagePart } from '@usagii/shared';
import type { ChatSessionIpc, PayloadOf } from '../engine-ipc';
import { trimMarkdownHighlightCache } from '../markdown';
import { createSyncedSignal } from '../sync-signal';
import type { ComposerSelection } from './composer-selection';
import type { GenUiLive } from './genui-live';
import { applyDeferredLiveOps, parseRowsIntoTurns } from './hydrate';
import type { ChatState } from './state';
import type { Streaming } from './streaming';
import { parseShellRunRows } from './turn-reducers';
import { HOT_THREAD_MRU_MAX, type HydratedThread } from './types';

const KNOWN_REFS = ['issue:42', 'pr:7', 'issue:1'] as const;

/**
 * @primitive createThreadHydration
 * @invariants
 * - Loads a thread's rows and publishes it as the open one. Only the newest request publishes: one the user has
 *   left behind is dropped.
 * - Keeps at most `HOT_THREAD_MRU_MAX` threads in memory; a warm one shows at once and is then read again.
 * @consumers `createChatSession`, `threads.ts`, `sending.ts`, `turn-actions.ts`, `passages.ts`
 */
export function createThreadHydration(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly streaming: Streaming;
  readonly composer: ComposerSelection;
  readonly genUi: GenUiLive;
}) {
  const { ipc } = deps;
  const {
    activeThreadId,
    setActiveThreadId,
    setActiveThread,
    setPendingApprovals,
    setChecklistTurnId,
    setChecklistItems,
    setChecklistStale,
    hotThreads,
    deferredLiveOps,
    life,
  } = deps.state;
  const { ensurePolling, pruneEvictedTurnState, stopPolling, syncWithHistory } = deps.streaming;
  const { rememberThread } = deps.composer;
  const { updateLiveGenUiBlock } = deps.genUi;
  const [attachments, setAttachments] = createSyncedSignal<
    Readonly<Record<string, PayloadOf<'attachment.result'>>>
  >({});

  /** Reads every row of a thread; `peek` reads without resuming its queued follow-ups. */
  const fetchAllThreadRows = async (
    threadId: string,
    maxPages = 64,
    peek = false,
  ): Promise<{
    title: string;
    archived: boolean;
    pinned: boolean;
    rows: CommittedRow[];
  }> => {
    let afterSeq: string | null = null;
    const allRows: CommittedRow[] = [];
    let title = '';
    let archived = false;
    let pinned = false;

    for (let page = 0; page < maxPages; page++) {
      const snap: PayloadOf<'thread.snapshot'> = peek
        ? await ipc.openThread(threadId, afterSeq, 16, true)
        : await ipc.openThread(threadId, afterSeq, 16);
      title = snap.title;
      archived = Boolean(snap.archived);
      pinned = Boolean(snap.pinned);
      allRows.push(...snap.rows);
      if (!snap.nextAfterSeq) {
        break;
      }
      afterSeq = snap.nextAfterSeq;
    }
    return { title, archived, pinned, rows: allRows };
  };

  const hydrateAttachmentsForThread = async (
    threadId: string,
    isCurrent = () => !life.disposed,
  ): Promise<void> => {
    const entries: Record<string, PayloadOf<'attachment.result'>> = {};
    for (const refId of KNOWN_REFS) {
      try {
        entries[refId] = await ipc.readAttachment(threadId, refId);
      } catch {
        entries[refId] = { threadId, refId, granted: false };
      }
    }
    if (isCurrent()) {
      setAttachments(entries);
    }
  };

  const evictColdThreads = (keepMax: number = HOT_THREAD_MRU_MAX): number => {
    const cap = Math.max(1, Math.floor(keepMax));
    const currentId = activeThreadId();
    let evictedCount = 0;
    for (const [tid, cached] of hotThreads) {
      if (hotThreads.size <= cap) break;
      if (tid === currentId) continue;
      hotThreads.delete(tid);
      pruneEvictedTurnState(cached);
      evictedCount++;
    }
    if (evictedCount > 0 || cap === 1) {
      trimMarkdownHighlightCache(cap === 1 ? 0 : 128);
    }
    return evictedCount;
  };

  const rememberHotThread = (hydrated: HydratedThread): void => {
    hotThreads.delete(hydrated.threadId);
    hotThreads.set(hydrated.threadId, hydrated);
    if (hotThreads.size > HOT_THREAD_MRU_MAX) {
      evictColdThreads(HOT_THREAD_MRU_MAX);
    }
  };

  let hydrationSelection = 0;
  let requestedThreadId: string | null = null;
  const hydrateThread = async (
    threadId: string,
    refreshOnly = false,
    peek = false,
  ): Promise<void> => {
    if (!refreshOnly) {
      hydrationSelection += 1;
      requestedThreadId = threadId;
      // Instant paint from MRU cache if warm while SQLite WAL revalidates in background.
      const warm = hotThreads.get(threadId);
      if (warm && !life.disposed) {
        hotThreads.delete(threadId);
        hotThreads.set(threadId, warm);
        if (activeThreadId() !== threadId) {
          // Approvals and the checklist belong to the thread being left; never show them (or let
          // them be answered) under the warm thread before its own copies arrive below.
          setPendingApprovals([]);
          setChecklistTurnId(null);
          setChecklistItems([]);
          setChecklistStale(false);
        }
        setActiveThreadId(threadId);
        setActiveThread(warm);
      }
    }
    const selection = hydrationSelection;
    const isCurrent = (): boolean =>
      !life.disposed &&
      selection === hydrationSelection &&
      (!refreshOnly || (activeThreadId() === threadId && requestedThreadId === threadId));
    if (!isCurrent()) return;
    const { title, archived, pinned, rows } = await fetchAllThreadRows(threadId, 64, peek);
    const turnIds = new Set<string>();
    for (const row of rows) {
      if (row.turnId && row.kind === 'turn.started') {
        turnIds.add(row.turnId);
      }
    }

    const partsByTurn = new Map<string, readonly HydratedMessagePart[]>();
    await Promise.all(
      [...turnIds].map(async (turnId) => {
        try {
          const parts = await ipc.getMessageParts(threadId, turnId, 0);
          if (parts.length > 0) {
            partsByTurn.set(turnId, parts);
          }
        } catch {
          // Non-fatal if turn has no parts yet.
        }
      }),
    );

    const turns = parseRowsIntoTurns(rows, partsByTurn, threadId);
    const latestTurn = turns[turns.length - 1] ?? null;
    const nextChecklistTurnId = latestTurn?.turnId ?? null;
    const [checklist, approvals] = await Promise.all([
      nextChecklistTurnId !== null
        ? ipc.getChecklist(threadId, nextChecklistTurnId).catch(() => [])
        : Promise.resolve([]),
      ipc.listApprovals(threadId).catch(() => []),
    ]);

    if (!isCurrent()) return;

    // Saves sent while this thread was closed go into the published turns themselves, so a block
    // that mounts during the publish seeds its controls from the saved values.
    const deferred = deferredLiveOps.get(threadId);
    deferredLiveOps.delete(threadId);
    const publishedTurns = deferred ? applyDeferredLiveOps(turns, deferred) : turns;
    const hydrated: HydratedThread = {
      threadId,
      title,
      archived,
      pinned,
      turns: publishedTurns,
      shellRuns: parseShellRunRows(rows),
    };
    setActiveThreadId(threadId);
    rememberThread(threadId);
    setActiveThread(hydrated);
    rememberHotThread(hydrated);
    setChecklistTurnId(nextChecklistTurnId);
    setChecklistItems(checklist);
    setChecklistStale(false);
    setPendingApprovals(approvals);
    // Keep those saves in the live cache too, so a later return before history has caught up still
    // shows them.
    for (const entry of deferred ?? []) {
      updateLiveGenUiBlock(entry.turnId, entry.blockId, (existing) => existing);
    }
    syncWithHistory(turns);

    await hydrateAttachmentsForThread(threadId, isCurrent);
    if (!isCurrent()) return;
    const hasOpenTurn = turns.some((t) => t.status === 'open');
    if (hasOpenTurn) {
      ensurePolling(threadId);
    } else {
      stopPolling();
    }
  };
  /** Drops the result of any load still running: the user left for a new-session draft. */
  const abandonHydration = (): void => {
    hydrationSelection += 1;
    requestedThreadId = null;
  };
  const hotThreadIds = (): readonly string[] => [...hotThreads.keys()];

  return {
    attachments,
    fetchAllThreadRows,
    hydrateAttachmentsForThread,
    evictColdThreads,
    hotThreadIds,
    hydrateThread,
    abandonHydration,
  };
}

export type ThreadHydration = ReturnType<typeof createThreadHydration>;
