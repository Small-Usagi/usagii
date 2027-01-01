import type { ChatSessionIpc } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { ChatState } from './state';
import type { HydratedThread, HydratedTurn } from './types';
import { utf8ByteLength } from './utf8-length';

/** The live text of a turn; own keys only, so an ID such as `constructor` finds nothing. */
const liveTextOf = (
  byTurn: Readonly<Record<string, string>>,
  turnId: string,
): string | undefined => (Object.hasOwn(byTurn, turnId) ? byTurn[turnId] : undefined);

/**
 * @primitive createStreaming
 * @invariants
 * - Live reply and thinking text of open turns, read by polling; one poll at a time, for the open thread only.
 * - Reloads and list refreshes go through the callbacks, so this module knows neither hydration nor the list.
 * @consumers `createChatSession`, `thread-hydration.ts`, `sending.ts`, `turn-actions.ts`
 */
export function createStreaming(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly pollIntervalMs: number;
  readonly hydrateThread: (threadId: string) => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
}) {
  const { ipc, pollIntervalMs, hydrateThread, refreshThreads } = deps;
  const { activeThreadId, activeThread, pendingApprovals, setPendingApprovals, setThreads, life } =
    deps.state;

  const [streamingTextByTurn, setStreamingTextByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [streamingReasoningByTurn, setStreamingReasoningByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  // Bytes of each open turn already shown, so a poll asks only for what comes after.
  const displayBytes = new Map<string, number>();
  const thoughtDisplayBytes = new Map<string, number>();
  let pollHandle: ReturnType<typeof setInterval> | undefined;
  let pollingBusy = false;
  let lastCompletionCheckAt = 0;
  let lastDelta: 'text' | 'thought' | undefined;

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  const pruneEvictedTurnState = (evicted: HydratedThread): void => {
    const evictedTurnIds = new Set(evicted.turns.map((t) => t.turnId));
    if (evictedTurnIds.size === 0) return;
    for (const turnId of evictedTurnIds) {
      displayBytes.delete(turnId);
      thoughtDisplayBytes.delete(turnId);
    }
    setStreamingTextByTurn((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (evictedTurnIds.has(k)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
    setStreamingReasoningByTurn((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (evictedTurnIds.has(k)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
  };

  /** A turn that was just accepted: its text starts at the first byte. */
  const beginTurn = (turnId: string): void => {
    displayBytes.set(turnId, 0);
    thoughtDisplayBytes.set(turnId, 0);
  };
  /** Catches live text up with loaded history, and drops the live thinking of turns that ended. */
  const syncWithHistory = (turns: readonly HydratedTurn[]): void => {
    for (const turn of turns) {
      if (turn.status === 'open') {
        const currentLive = liveTextOf(streamingTextByTurn(), turn.turnId) ?? turn.assistantText;
        const shown = displayBytes.get(turn.turnId) ?? utf8ByteLength(currentLive);
        if (shown < turn.byteEnd) {
          setStreamingTextByTurn((prev) => ({ ...prev, [turn.turnId]: turn.assistantText }));
          displayBytes.set(turn.turnId, turn.byteEnd);
        }
        const thoughtByteEnd = turn.thoughtByteEnd ?? utf8ByteLength(turn.thoughtText);
        const currentLiveThought =
          liveTextOf(streamingReasoningByTurn(), turn.turnId) ?? turn.thoughtText;
        const shownThought =
          thoughtDisplayBytes.get(turn.turnId) ?? utf8ByteLength(currentLiveThought);
        if (shownThought < thoughtByteEnd) {
          setStreamingReasoningByTurn((prev) => ({ ...prev, [turn.turnId]: turn.thoughtText }));
          thoughtDisplayBytes.set(turn.turnId, thoughtByteEnd);
        }
      } else {
        const live = liveTextOf(streamingTextByTurn(), turn.turnId);
        if (live !== undefined && utf8ByteLength(live) <= turn.byteEnd) {
          setStreamingTextByTurn((prev) => {
            if (!Object.hasOwn(prev, turn.turnId)) return prev;
            const next = { ...prev };
            delete next[turn.turnId];
            return next;
          });
          displayBytes.delete(turn.turnId);
        }
        if (Object.hasOwn(streamingReasoningByTurn(), turn.turnId)) {
          setStreamingReasoningByTurn((prev) => {
            const next = { ...prev };
            delete next[turn.turnId];
            return next;
          });
        }
        thoughtDisplayBytes.delete(turn.turnId);
      }
    }
  };

  const pollActiveTurn = async (threadId: string): Promise<void> => {
    if (life.disposed || pollingBusy || activeThreadId() !== threadId) {
      return;
    }
    const thread = activeThread();
    const openTurn = thread?.turns.find((t) => t.status === 'open');
    if (!openTurn) {
      stopPolling();
      return;
    }
    pollingBusy = true;
    try {
      const afterByte = displayBytes.get(openTurn.turnId) ?? openTurn.byteEnd;
      const afterThoughtByte =
        thoughtDisplayBytes.get(openTurn.turnId) ??
        openTurn.thoughtByteEnd ??
        utf8ByteLength(openTurn.thoughtText);
      const [disp, approvals] = await Promise.all([
        ipc.getTurnDisplay(threadId, openTurn.turnId, afterByte, afterThoughtByte),
        ipc.listApprovals(threadId).catch(() => []),
      ]);
      if (life.disposed || activeThreadId() !== threadId) return;
      const latestOpenTurn = activeThread()?.turns.find(
        (t) => t.turnId === openTurn.turnId && t.status === 'open',
      );
      if (!latestOpenTurn) return;
      const prevApprovals = pendingApprovals();
      const approvalsChanged =
        prevApprovals.length !== approvals.length ||
        approvals.some((a, i) => {
          const prev = prevApprovals[i];
          return (
            !prev ||
            prev.requestId !== a.requestId ||
            prev.turnId !== a.turnId ||
            prev.toolCallId !== a.toolCallId ||
            prev.toolKey !== a.toolKey ||
            prev.title !== a.title ||
            prev.toolKind !== a.toolKind ||
            Boolean(prev.change) !== Boolean(a.change)
          );
        });
      if (approvalsChanged) {
        setPendingApprovals(approvals);
      }

      let needsHydrate = false;
      let anyDelta = false;

      if (disp.delivery.kind === 'delta') {
        anyDelta = true;
        const deltaText = disp.delivery.text;
        const deltaBytes = utf8ByteLength(deltaText);
        const nextEnd = disp.delivery.startByte + deltaBytes;
        displayBytes.set(latestOpenTurn.turnId, nextEnd);
        const base =
          liveTextOf(streamingTextByTurn(), latestOpenTurn.turnId) ?? latestOpenTurn.assistantText;
        setStreamingTextByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${liveTextOf(prev, latestOpenTurn.turnId) ?? latestOpenTurn.assistantText}${deltaText}`,
        }));
        // The thread list shows the start of the reply. Once that is full, a tick must not copy the rest.
        const head = base.trimStart();
        const preview =
          head.length >= 140
            ? ''
            : `${head.slice(0, 140)}${deltaText.slice(0, 160)}`
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 140);
        if (preview) {
          setThreads((rows) => {
            const row = rows.find((item) => item.threadId === threadId);
            if (!row || row.lastReply === preview) return rows;
            return rows.map((item) =>
              item.threadId === threadId ? { ...item, lastReply: preview } : item,
            );
          });
        }
      } else if (disp.delivery.kind === 'reset') {
        displayBytes.delete(latestOpenTurn.turnId);
        setStreamingTextByTurn((prev) => {
          if (!Object.hasOwn(prev, latestOpenTurn.turnId)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      if (disp.thoughtDelivery?.kind === 'delta') {
        anyDelta = true;
        const deltaThought = disp.thoughtDelivery.text;
        const deltaBytes = utf8ByteLength(deltaThought);
        const nextEnd = disp.thoughtDelivery.startByte + deltaBytes;
        thoughtDisplayBytes.set(latestOpenTurn.turnId, nextEnd);
        setStreamingReasoningByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${liveTextOf(prev, latestOpenTurn.turnId) ?? latestOpenTurn.thoughtText}${deltaThought}`,
        }));
      } else if (disp.thoughtDelivery?.kind === 'reset') {
        thoughtDisplayBytes.delete(latestOpenTurn.turnId);
        setStreamingReasoningByTurn((prev) => {
          if (!Object.hasOwn(prev, latestOpenTurn.turnId)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      // Text of one kind is saved before the other starts, so a change is when the saved order tells which came first.
      const hasThoughtDelta = disp.thoughtDelivery?.kind === 'delta';
      const hasTextDelta = disp.delivery.kind === 'delta';
      if (hasThoughtDelta && hasTextDelta) {
        needsHydrate = true;
        lastDelta = undefined;
      } else {
        const delta = hasThoughtDelta ? 'thought' : hasTextDelta ? 'text' : undefined;
        if (delta && lastDelta && delta !== lastDelta) needsHydrate = true;
        lastDelta = delta ?? lastDelta;
      }

      if (needsHydrate) {
        await hydrateThread(threadId);
      } else if (anyDelta) {
        lastCompletionCheckAt = 0;
      } else if (Date.now() - lastCompletionCheckAt >= 1000) {
        // Recheck completion without rebuilding the sidebar every second: that recreates its rows
        // and restarts the Running pill. The list only needs a refresh when the turn ends or the
        // title changes.
        lastCompletionCheckAt = Date.now();
        const before = activeThread();
        await hydrateThread(threadId);
        const after = activeThread();
        const ended =
          Boolean(before?.turns.some((turn) => turn.status === 'open')) &&
          !after?.turns.some((turn) => turn.status === 'open');
        if (ended || (before && after && before.title !== after.title)) await refreshThreads();
      }
    } catch {
      // Ignore transient poll error; next tick or manual action recovers.
    } finally {
      pollingBusy = false;
    }
  };

  const ensurePolling = (threadId: string): void => {
    stopPolling();
    pollHandle = setInterval(() => {
      void pollActiveTurn(threadId);
    }, pollIntervalMs);
  };

  return {
    streamingTextByTurn,
    streamingReasoningByTurn,
    pruneEvictedTurnState,
    beginTurn,
    syncWithHistory,
    ensurePolling,
    stopPolling,
  };
}

export type Streaming = ReturnType<typeof createStreaming>;
