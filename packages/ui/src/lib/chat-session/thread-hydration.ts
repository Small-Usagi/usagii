import { type CommittedRow, type InlineShellRun, THREAD_OPEN_MAX_LIMIT } from '@usagii/shared';
import type { ChatSessionIpc, PayloadOf } from '../engine-ipc';
import { trimMarkdownHighlightCache } from '../markdown';
import { createSyncedSignal } from '../sync-signal';
import type { ComposerSelection } from './composer-selection';
import type { GenUiLive } from './genui-live';
import { applyDeferredLiveOps, parseRowsIntoTurns } from './hydrate';
import { type ChatState, replacePendingQuestions, withoutKey } from './state';
import type { Streaming } from './streaming';
import { createThreadRowReader, type ThreadRows } from './thread-rows';
import { parseShellRunRows } from './turn-reducers';
import { HOT_THREAD_MRU_MAX, type HydratedThread, type HydratedTurn } from './types';

/** Waits before an older page that could not be read is asked for again. */
const OLDER_PAGE_RETRY_MS = [500, 2_000] as const;
const KNOWN_REFS = ['issue:42', 'pr:7', 'issue:1'] as const;

/**
 * @primitive createThreadHydration
 * @invariants
 * - Loads a thread's rows and publishes it as the open one. Only the newest request publishes: one the user has
 *   left behind is dropped.
 * - A cold thread shows once its newest turns are read; the older ones follow in the background, and
 *   `whenWhole` waits for them. A page that fails is tried again a few times, then reported; the next read of
 *   the thread or `whenWhole` goes on from there. A thread that already shows turns never goes back to fewer because of that.
 * - Keeps at most `HOT_THREAD_MRU_MAX` threads in memory with their rows; a warm one shows at once and
 *   then reads only what is new.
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
    activeThread,
    setActiveThread,
    setPendingApprovals,
    setPendingQuestionsByThread,
    setChecklistTurnId,
    setChecklistItems,
    setChecklistStale,
    hotThreads,
    deferredLiveOps,
    life,
    captureError,
  } = deps.state;
  const { ensurePolling, pruneEvictedTurnState, stopPolling, syncWithHistory } = deps.streaming;
  const { rememberThread } = deps.composer;
  const { updateLiveGenUiBlock } = deps.genUi;
  const [attachments, setAttachments] = createSyncedSignal<
    Readonly<Record<string, PayloadOf<'attachment.result'>>>
  >({});

  const reader = createThreadRowReader(ipc);
  // The rows behind the threads in `hotThreads`; one goes when its thread does.
  const sources = new Map<string, ThreadRows>();
  const fills = new WeakMap<ThreadRows, Promise<void>>();
  /** Takes back the error a thread's older pages ended in, once they are read after all. */
  const fillErrors = new WeakMap<ThreadRows, () => void>();
  interface ParsedRows {
    readonly version: number;
    readonly turns: readonly HydratedTurn[];
    readonly shellRuns: readonly InlineShellRun[];
  }
  const parsedRows = new WeakMap<ThreadRows, ParsedRows>();
  const parse = (source: ThreadRows): ParsedRows => {
    const known = parsedRows.get(source);
    if (known?.version === source.version) return known;
    const parsed = {
      version: source.version,
      turns: parseRowsIntoTurns(source.rows, source.parts, source.threadId),
      shellRuns: parseShellRunRows(source.rows),
    };
    parsedRows.set(source, parsed);
    return parsed;
  };
  const dropColdSources = (): void => {
    for (const threadId of sources.keys()) {
      if (!hotThreads.has(threadId)) sources.delete(threadId);
    }
  };

  /** Reads the rows of another session, oldest first, without resuming its queued follow-ups. */
  const peekAllThreadRows = async (
    threadId: string,
    maxPages: number,
  ): Promise<{ title: string; rows: CommittedRow[] }> => {
    let afterSeq: string | null = null;
    const rows: CommittedRow[] = [];
    let title = '';
    for (let page = 0; page < maxPages; page++) {
      const snap: PayloadOf<'thread.snapshot'> = await ipc.openThread(
        threadId,
        afterSeq,
        THREAD_OPEN_MAX_LIMIT,
        true,
      );
      title = snap.title;
      rows.push(...snap.rows);
      if (!snap.nextAfterSeq) break;
      afterSeq = snap.nextAfterSeq;
    }
    return { title, rows };
  };

  const hydrateAttachmentsForThread = async (
    threadId: string,
    isCurrent = () => !life.disposed,
  ): Promise<void> => {
    const entries = await Promise.all(
      KNOWN_REFS.map(async (refId) => {
        const denied = { threadId, refId, granted: false as const };
        return [refId, await ipc.readAttachment(threadId, refId).catch(() => denied)] as const;
      }),
    );
    if (isCurrent()) {
      setAttachments(Object.fromEntries(entries));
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
    dropColdSources();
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

  /** Shows what has been read of a thread. `header` has its title and marks when those are newer elsewhere. */
  const publish = (
    source: ThreadRows,
    header: Pick<HydratedThread, 'title' | 'archived' | 'pinned'> = source,
  ): void => {
    const { threadId } = source;
    const { title, archived, pinned } = header;
    const { turns, shellRuns } = parse(source);
    // Saves sent while this thread was closed go into the published turns themselves, so a block
    // that mounts during the publish seeds its controls from the saved values. A save for a turn that
    // is still to be read waits for it.
    const saves = deferredLiveOps.get(threadId) ?? [];
    const loaded = new Set(turns.map((turn) => turn.turnId));
    const deferred =
      source.olderThan === null ? saves : saves.filter((save) => loaded.has(save.turnId));
    const waiting = saves.filter((save) => !deferred.includes(save));
    if (waiting.length > 0) deferredLiveOps.set(threadId, waiting);
    else deferredLiveOps.delete(threadId);
    const publishedTurns = deferred.length > 0 ? applyDeferredLiveOps(turns, deferred) : turns;
    const shown = activeThread();
    const unchanged =
      shown?.threadId === threadId &&
      shown.turns === publishedTurns &&
      shown.shellRuns === shellRuns &&
      shown.title === title &&
      shown.archived === archived &&
      shown.pinned === pinned;
    const hydrated: HydratedThread = unchanged
      ? shown
      : { threadId, title, archived, pinned, turns: publishedTurns, shellRuns };
    setActiveThreadId(threadId);
    rememberThread(threadId);
    if (!unchanged) setActiveThread(hydrated);
    sources.set(threadId, source);
    rememberHotThread(hydrated);
    dropColdSources();
    // Keep those saves in the live cache too, so a later return before history has caught up still
    // shows them.
    for (const entry of deferred) {
      updateLiveGenUiBlock(entry.turnId, entry.blockId, (existing) => existing);
    }
    syncWithHistory(turns);
    if (!publishedTurns.some((t) => t.status === 'open')) {
      setPendingQuestionsByThread((prev) =>
        prev.has(threadId) ? withoutKey(prev, threadId) : prev,
      );
    }
  };

  /** Reads the rest of a thread that shows only its newest turns, and stops when it is left. */
  const readRest = (source: ThreadRows): void => {
    if (source.olderThan === null || fills.has(source)) return;
    const { threadId } = source;
    const isShown = (): boolean =>
      !life.disposed &&
      sources.get(threadId) === source &&
      activeThreadId() === threadId &&
      requestedThreadId === threadId;
    const readAll = async (): Promise<void> => {
      while (source.olderThan !== null) {
        if (!isShown()) return;
        if (!(await reader.readOlder(source))) {
          if (isShown()) await hydrateThread(threadId, true, true);
          return;
        }
      }
      fillErrors.get(source)?.();
      fillErrors.delete(source);
      // Older pages say nothing new about the title, which may have changed since they were asked for.
      const shown = activeThread();
      if (isShown()) publish(source, shown?.threadId === threadId ? shown : source);
    };
    const run = async (): Promise<void> => {
      try {
        for (const ms of OLDER_PAGE_RETRY_MS) {
          try {
            return await readAll();
          } catch {
            await new Promise((resolve) => setTimeout(resolve, ms));
          }
        }
        await readAll();
      } catch (err) {
        if (isShown()) fillErrors.set(source, captureError(err));
      } finally {
        fills.delete(source);
      }
    };
    fills.set(source, run());
  };
  /** Resolves once the open thread has all its turns, or its rest could not be read. */
  const whenWhole = async (): Promise<void> => {
    for (let last: ThreadRows | undefined; ; ) {
      const source = sources.get(activeThreadId() ?? '');
      // A thread that was rewound meanwhile is read anew, into other rows.
      if (!source || source === last) return;
      readRest(source);
      await fills.get(source);
      // The rest may have arrived while another thread was open: then all is read, but not shown yet.
      const shown = activeThread();
      if (
        source.olderThan === null &&
        requestedThreadId === source.threadId &&
        shown?.threadId === source.threadId &&
        shown.turns.length < parse(source).turns.length
      ) {
        publish(source, shown);
      }
      last = source;
    }
  };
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
    const known = hotThreads.has(threadId) ? sources.get(threadId) : undefined;
    const source =
      known && (await reader.readNew(known, peek))
        ? known
        : await reader.readNewest(threadId, {
            peek,
            whole: hotThreads.has(threadId) || activeThread()?.threadId === threadId,
          });
    const { turns } = parse(source);
    const latestTurn = turns[turns.length - 1] ?? null;
    const nextChecklistTurnId = latestTurn?.turnId ?? null;
    const [checklist, approvals, pendingQuestionIds] = await Promise.all([
      nextChecklistTurnId !== null
        ? ipc.getChecklist(threadId, nextChecklistTurnId).catch(() => [])
        : Promise.resolve([]),
      ipc.listApprovals(threadId).catch(() => []),
      ipc.listPendingQuestions ? ipc.listPendingQuestions(threadId).catch(() => null) : Promise.resolve(null),
    ]);

    if (!isCurrent()) return;

    publish(source);
    readRest(source);
    setChecklistTurnId(nextChecklistTurnId);
    setChecklistItems(checklist);
    setChecklistStale(false);
    setPendingApprovals(approvals);
    if (pendingQuestionIds !== null) {
      setPendingQuestionsByThread((prev) =>
        replacePendingQuestions(prev, threadId, pendingQuestionIds),
      );
    }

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
    peekAllThreadRows,
    hydrateAttachmentsForThread,
    evictColdThreads,
    hotThreadIds,
    hydrateThread,
    whenWhole,
    abandonHydration,
  };
}

export type ThreadHydration = ReturnType<typeof createThreadHydration>;
