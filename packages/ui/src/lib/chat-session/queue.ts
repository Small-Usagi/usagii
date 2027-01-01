import type { QueuedFollowUpItem } from '@usagii/shared';
import type { ChatSessionIpc } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { ChatSession } from './api';
import type { ChatState } from './state';
import type { HydratedThread } from './types';

/** A steer that left the queue, and the turn that took it. */
interface TakenSteer {
  readonly item: QueuedFollowUpItem;
  readonly turnId: string;
}

/** The steers taken by a turn that still runs and whose loaded history does not show them yet. */
function stillArriving(
  taken: readonly TakenSteer[],
  items: readonly QueuedFollowUpItem[],
  thread: HydratedThread | null,
): readonly QueuedFollowUpItem[] {
  return taken
    .filter(({ item, turnId }) => {
      const turn = thread?.turns.find((entry) => entry.turnId === turnId);
      return (
        turn?.status === 'open' &&
        !items.some((entry) => entry.id === item.id) &&
        !turn.activity.some((entry) => entry.kind === 'steer' && entry.itemId === item.id)
      );
    })
    .map(({ item }) => item);
}

/**
 * @primitive createFollowUpQueue
 * @invariants
 * - Follow-ups waiting behind a running turn, per thread. A pushed list always wins over a reply that was asked
 *   for before it.
 * - A steer the model just took stays listed until its bubble is in the loaded turn, so it never blinks out.
 * @consumers `createChatSession`, `threads.ts`, `sending.ts`
 */
export function createFollowUpQueue(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
}) {
  const { ipc } = deps;
  const { activeThreadId, activeThread, setErrorCode, captureError } = deps.state;

  const [queuedByThread, setQueuedByThread] = createSyncedSignal<
    ReadonlyMap<string, readonly QueuedFollowUpItem[]>
  >(new Map());
  // Per-thread queue version, bumped by every `queue.updated` push. A request/reply snapshot
  // (queue.list / cancel / promote) is applied only if no push landed while it was in flight,
  // so an older reply can never overwrite a newer pushed state.
  const queueVersions = new Map<string, number>();
  const queueVersion = (tid: string): number => queueVersions.get(tid) ?? 0;
  const cancelled = new Set<string>();
  const [taken, setTaken] = createSyncedSignal<readonly TakenSteer[]>([]);
  const threadOf = (tid: string): HydratedThread | null => {
    const active = activeThread();
    if (active?.threadId === tid) return active;
    return deps.state.hotThreads.get(tid) ?? null;
  };
  const openTurnId = (tid: string): string | null =>
    threadOf(tid)?.turns.find((turn) => turn.status === 'open')?.turnId ?? null;
  /** Drop a taken steer once its bubble is in history, or its turn is no longer running. */
  const settle = (list: readonly TakenSteer[]): readonly TakenSteer[] =>
    list.filter(({ item, turnId }) => {
      const active = activeThread();
      const thread = active?.turns.some((turn) => turn.turnId === turnId)
        ? active
        : [...deps.state.hotThreads.values()].find((cached) =>
            cached.turns.some((turn) => turn.turnId === turnId),
          );
      if (!thread) return true;
      const turn = thread.turns.find((entry) => entry.turnId === turnId);
      if (!turn || turn.status !== 'open') return false;
      return !turn.activity.some((entry) => entry.kind === 'steer' && entry.itemId === item.id);
    });
  const applyQueuePush = (tid: string, items: readonly QueuedFollowUpItem[]): void => {
    const turnId = openTurnId(tid);
    const left = new Set(items.map((item) => item.id));
    const gone = (queuedByThread().get(tid) ?? []).filter(
      (item) => item.mode === 'steer' && !left.has(item.id) && !cancelled.has(item.id),
    );
    setTaken((prev) => {
      const next = settle(
        turnId && gone.length > 0 ? [...prev, ...gone.map((item) => ({ item, turnId }))] : prev,
      );
      return next.length === prev.length && next.every((item, index) => item === prev[index])
        ? prev
        : next;
    });
    queueVersions.set(tid, queueVersion(tid) + 1);
    setQueuedByThread((prev) => new Map(prev).set(tid, items));
  };
  const applyQueueReply = (
    tid: string,
    items: readonly QueuedFollowUpItem[],
    versionAtRequest: number,
  ): void => {
    if (queueVersion(tid) !== versionAtRequest) return;
    setQueuedByThread((prev) => new Map(prev).set(tid, items));
  };
  const queuedItems = (): readonly QueuedFollowUpItem[] => {
    const tid = activeThreadId();
    if (!tid) return [];
    const items = queuedByThread().get(tid) ?? [];
    const arriving = stillArriving(taken(), items, activeThread());
    return arriving.length > 0 ? [...arriving, ...items] : items;
  };

  const listQueue: ChatSession['listQueue'] = async (threadIdOverride) => {
    const tid = threadIdOverride ?? activeThreadId();
    if (!tid || !ipc.listQueue) return [];
    const since = queueVersion(tid);
    try {
      const res = await ipc.listQueue(tid);
      applyQueueReply(tid, res.items, since);
      return queuedByThread().get(tid) ?? res.items;
    } catch {
      return queuedByThread().get(tid) ?? [];
    }
  };

  const cancelQueued: ChatSession['cancelQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.cancelQueued) return false;
    const since = queueVersion(tid);
    const prior = (queuedByThread().get(tid) ?? []).find((item) => item.id === itemId);
    try {
      setErrorCode(null);
      cancelled.add(itemId);
      const res = await ipc.cancelQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      // Consumed while the cancel was in flight: the marker hid it, and a no-change reply must put it back.
      if (
        res.changed === false &&
        prior?.mode === 'steer' &&
        !res.items.some((item) => item.id === itemId)
      ) {
        const turnId = openTurnId(tid);
        if (turnId) setTaken((prev) => settle([...prev, { item: prior, turnId }]));
      }
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    } finally {
      cancelled.delete(itemId);
    }
  };

  const promoteQueued: ChatSession['promoteQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.promoteQueued) return false;
    const since = queueVersion(tid);
    try {
      setErrorCode(null);
      const res = await ipc.promoteQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  return { queuedItems, applyQueuePush, listQueue, cancelQueued, promoteQueued };
}

export type FollowUpQueue = ReturnType<typeof createFollowUpQueue>;
