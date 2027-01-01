import type {
  ChecklistItem,
  PendingApprovalItem,
  SwitchReplayMode,
  ThreadListItem,
} from '@usagii/shared';
import { AppearanceIpcError, type PayloadOf } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { DeferredLiveOps } from './hydrate';
import { createPendingQuestions } from './pending-questions';
import type { HydratedThread } from './types';

/** A copy of `map` without `key`, for signals that hold a table: always a new map. */
export function withoutKey<T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

/**
 * @primitive createChatState
 * @invariants
 * - Holds the state more than one chat-session module reads or writes; it starts no request and no timer.
 * - `life.disposed` is set once, by the session's `dispose`. Every module checks it after an await.
 * - Tables keyed by ids are `Map`s, never plain objects.
 * @consumers `createChatSession` and the modules it builds
 */
export function createChatState() {
  const life = { disposed: false };
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>([]);
  const [activeThreadId, setActiveThreadId] = createSyncedSignal<string | null>(null);
  const [activeThread, setActiveThread] = createSyncedSignal<HydratedThread | null>(null);
  const [pendingApprovals, setPendingApprovals] = createSyncedSignal<
    readonly PendingApprovalItem[]
  >([]);
  const pendingQuestions = createPendingQuestions();
  const [lastHandoff, setLastHandoff] = createSyncedSignal<PayloadOf<'harness.switched'> | null>(
    null,
  );
  const [switchReplayOverride, setSwitchReplayOverride] =
    createSyncedSignal<SwitchReplayMode | null>(null);
  const [checklistTurnId, setChecklistTurnId] = createSyncedSignal<string | null>(null);
  const [checklistItems, setChecklistItems] = createSyncedSignal<readonly ChecklistItem[]>([]);
  const [checklistStale, setChecklistStale] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  // Bounded MRU cache of hydrated threads (1 active + up to 2 MRU = HOT_THREAD_MRU_MAX).
  // Threads outside this window are evicted from JS RAM and rehydrated on demand from SQLite WAL.
  const hotThreads = new Map<string, HydratedThread>();
  // Local `/state` ops sent for a thread that was not open and had no live block to patch (a saver
  // flushed on unmount after a switch): a list that gives the same result when applied again (see
  // `dispatchUiLocalPatch`), or a batch the engine refused, which history will not hold.
  // Applied to that block in the turns published when the thread is next hydrated, and then kept in
  // the live cache, so any return that loads history before the save lands still shows the edit.
  const deferredLiveOps = new Map<string, DeferredLiveOps[]>();

  let captured = 0;
  /** Shows the error. The result takes it back, unless another one was shown since. */
  const captureError = (err: unknown): (() => void) => {
    captured += 1;
    const own = captured;
    const code = err instanceof AppearanceIpcError ? err.code : 'worker_failed';
    setErrorCode(code);
    return () => {
      if (captured === own && errorCode() === code) setErrorCode(null);
    };
  };

  return {
    threads,
    setThreads,
    activeThreadId,
    setActiveThreadId,
    activeThread,
    setActiveThread,
    pendingApprovals,
    setPendingApprovals,
    pendingQuestions,
    lastHandoff,
    setLastHandoff,
    switchReplayOverride,
    setSwitchReplayOverride,
    checklistTurnId,
    setChecklistTurnId,
    checklistItems,
    setChecklistItems,
    checklistStale,
    setChecklistStale,
    errorCode,
    setErrorCode,
    captureError,
    hotThreads,
    deferredLiveOps,
    life,
  };
}

export type ChatState = ReturnType<typeof createChatState>;
