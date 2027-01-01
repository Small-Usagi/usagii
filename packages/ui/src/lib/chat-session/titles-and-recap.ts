import { AppearanceIpcError, type ChatSessionIpc, type PayloadOf } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import {
  clearThreadTitleOverride,
  fitThreadTitle,
  setThreadTitleOverride,
  threadTitleOverrides,
} from '../thread-titles';
import { type ChatState, withoutKey } from './state';
import { COMPACTION_STALE_MS, type CompactionInProgress } from './types';

/**
 * @primitive createTitlesAndRecap
 * @invariants
 * - A rename shows at once and stays stored on this device until the engine has taken it.
 * - The live compaction summary of a thread ends with its settle push, or after `COMPACTION_STALE_MS` without one.
 * - `rehydrate` must only read the thread: showing a new compaction row never resumes its queued follow-ups.
 * @consumers `createChatSession`, `threads.ts`
 */
export function createTitlesAndRecap(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly rehydrate: (threadId: string) => Promise<void>;
  readonly onTitleApplied?: () => void;
}) {
  const { ipc, rehydrate, onTitleApplied } = deps;
  const { setThreads, activeThreadId, setActiveThread, hotThreads, life } = deps.state;

  // Threads whose context is being compacted right now (`context.compaction.state` pushes).
  const [compactingByThread, setCompactingByThread] = createSyncedSignal<
    ReadonlyMap<string, CompactionInProgress>
  >(new Map());
  const compactionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearCompacting = (tid: string): void => {
    const timer = compactionTimers.get(tid);
    if (timer) clearTimeout(timer);
    compactionTimers.delete(tid);
    setCompactingByThread((prev) => (prev.has(tid) ? withoutKey(prev, tid) : prev));
  };
  const applyCompactionPush = (payload: PayloadOf<'context.compaction.state'>): void => {
    const tid = payload.threadId;
    if (payload.state === 'running') {
      // A later `running` push carries the summary so far: keep when the compaction started.
      setCompactingByThread((prev) => {
        const before = prev.get(tid);
        const summaryMd = payload.summaryMd ?? before?.summaryMd;
        return new Map(prev).set(tid, {
          manual: payload.manual,
          startedAt: before?.startedAt ?? Date.now(),
          ...(summaryMd ? { summaryMd } : {}),
        });
      });
      const old = compactionTimers.get(tid);
      if (old) clearTimeout(old);
      // A lost settle push (engine restart) must not leave the block up forever.
      compactionTimers.set(
        tid,
        setTimeout(() => clearCompacting(tid), COMPACTION_STALE_MS),
      );
      return;
    }
    clearCompacting(tid);
    if (payload.state !== 'done') return;
    // The new `context_compacted` row was written after the turn ended: reload to show it.
    hotThreads.delete(tid);
    // Peek: showing the new row must not resume the thread's queued follow-ups.
    if (activeThreadId() === tid) void rehydrate(tid).catch(() => undefined);
  };
  const compactionInProgress = (): CompactionInProgress | null => {
    const tid = activeThreadId();
    return tid ? (compactingByThread().get(tid) ?? null) : null;
  };
  const stopCompactionTimers = (): void => {
    for (const timer of compactionTimers.values()) clearTimeout(timer);
    compactionTimers.clear();
  };

  /** Shows an engine-stored title in the list, the open session and the warm cache. */
  const applyThreadTitle = (threadId: string, title: string): void => {
    setThreads((prev) =>
      prev.some((item) => item.threadId === threadId && item.title !== title)
        ? prev.map((item) => (item.threadId === threadId ? { ...item, title } : item))
        : prev,
    );
    const warm = hotThreads.get(threadId);
    if (warm) hotThreads.set(threadId, { ...warm, title });
    setActiveThread((prev) =>
      prev && prev.threadId === threadId && prev.title !== title ? { ...prev, title } : prev,
    );
    onTitleApplied?.();
  };

  /** Hands one device-stored rename to the engine; `false` when the engine could not be reached. */
  const pushThreadRename = async (threadId: string, title: string): Promise<boolean> => {
    if (!ipc.setThreadTitle) return false;
    const fitted = fitThreadTitle(title);
    if (!fitted) {
      clearThreadTitleOverride(threadId, title);
      return true;
    }
    try {
      const saved = await ipc.setThreadTitle(threadId, fitted);
      if (life.disposed) return true;
      applyThreadTitle(threadId, saved.title);
      clearThreadTitleOverride(threadId, title);
      return true;
    } catch (err) {
      if (err instanceof AppearanceIpcError && err.code === 'not_found') {
        clearThreadTitleOverride(threadId, title);
        return true;
      }
      return false;
    }
  };

  const renameThread = async (threadId: string, title: string): Promise<void> => {
    const next = title.trim();
    if (!next) return;
    setThreadTitleOverride(threadId, next);
    await pushThreadRename(threadId, next);
  };

  /** Renames made before the engine stored titles (or while it was away) move over once. */
  const migrateStoredRenames = async (): Promise<void> => {
    if (!ipc.setThreadTitle) return;
    for (const [threadId, title] of Object.entries(threadTitleOverrides())) {
      if (life.disposed || !(await pushThreadRename(threadId, title))) return;
    }
  };

  return {
    compactionInProgress,
    applyCompactionPush,
    stopCompactionTimers,
    applyThreadTitle,
    renameThread,
    migrateStoredRenames,
  };
}

export type TitlesAndRecap = ReturnType<typeof createTitlesAndRecap>;
