import type { QueuedFollowUpItem } from '@usagii/shared';
import type { ChatSessionIpc } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { ChatSession } from './api';
import type { ChatState } from './state';

/**
 * @primitive createFollowUpQueue
 * @invariants
 * - Follow-ups waiting behind a running turn, per thread. A pushed list always wins over a reply that was asked
 *   for before it.
 * @consumers `createChatSession`, `threads.ts`, `sending.ts`
 */
export function createFollowUpQueue(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
}) {
  const { ipc } = deps;
  const { activeThreadId, setErrorCode, captureError } = deps.state;

  const [queuedByThread, setQueuedByThread] = createSyncedSignal<
    ReadonlyMap<string, readonly QueuedFollowUpItem[]>
  >(new Map());
  // Per-thread queue version, bumped by every `queue.updated` push. A request/reply snapshot
  // (queue.list / cancel / promote) is applied only if no push landed while it was in flight,
  // so an older reply can never overwrite a newer pushed state.
  const queueVersions = new Map<string, number>();
  const queueVersion = (tid: string): number => queueVersions.get(tid) ?? 0;
  const applyQueuePush = (tid: string, items: readonly QueuedFollowUpItem[]): void => {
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
    return tid ? (queuedByThread().get(tid) ?? []) : [];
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
    try {
      setErrorCode(null);
      const res = await ipc.cancelQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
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
