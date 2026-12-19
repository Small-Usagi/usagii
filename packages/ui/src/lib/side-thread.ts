import type {
  ApprovalDecision,
  CommittedRow,
  PendingApprovalItem,
  PermissionLevel,
  ReasoningEffort,
  SendQueueMode,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { type HydratedTurn, parseRowsIntoTurns } from './chat-session';
import type { ChatSessionIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** The send-side fields the side pane inherits from the main composer's current selection. */
export interface SideThreadSendSelection {
  readonly presetId?: 'builder' | 'reviewer';
  readonly route?: 'fake' | 'openrouter' | 'acp';
  readonly harnessId?: string | null;
  readonly modelId?: string;
  readonly providerId?: string;
  readonly effort?: ReasoningEffort;
  readonly permission?: PermissionLevel;
}

export interface SideThreadStoreOptions {
  /** Streaming poll interval; the main session polls at 50ms, a side thread does not need that. */
  readonly pollIntervalMs?: number;
  /** Throttle for the persisted-completion recheck while no deltas arrive; the main session uses 1s. */
  readonly completionRecheckMs?: number;
}

/**
 * One durable side conversation: its own thread in the same engine session, streamed independently
 * of the main chat. The engine admits turns per thread (`admitTurnLaunch` refuses only while *this*
 * thread is occupied), so a side thread streams while the main turn is still running — the same
 * concurrency subagent runs already rely on.
 */
export interface SideThreadStore {
  readonly threadId: Accessor<string | null>;
  readonly title: Accessor<string>;
  readonly turns: Accessor<readonly HydratedTurn[]>;
  /** Live streamed assistant text per turn id (seeded from committed rows on hydrate). */
  readonly streamingText: Accessor<Readonly<Record<string, string>>>;
  /** Live streamed reasoning/thought text per turn id. */
  readonly streamingReasoning: Accessor<Readonly<Record<string, string>>>;
  readonly pendingApprovals: Accessor<readonly PendingApprovalItem[]>;
  /** True while a send is in flight or an open turn is streaming. */
  readonly busy: Accessor<boolean>;
  /** Engine refusal code (`thread_busy`, `not_found`, …) or null. */
  readonly errorCode: Accessor<string | null>;
  /** Creates (or adopts) the side thread and hydrates its rows. */
  open(defaultTitle?: string): Promise<string | null>;
  /**
   * Sends `prompt` on the side thread. While a turn is open the send carries `queueMode: 'queue'`,
   * so the engine buffers it as a follow-up exactly like the main chat's mid-stream queue.
   */
  send(prompt: string, selection?: SideThreadSendSelection): Promise<boolean>;
  /** Stops the open turn, if any. */
  stop(): Promise<void>;
  /** Retries a stopped/failed turn on the side thread (`turn.retry`), then re-hydrates. */
  retry(turnId: string): Promise<void>;
  respondApproval(requestId: string, decision: ApprovalDecision): Promise<void>;
  /**
   * Clears the pane's conversation so the next mount opens a fresh thread: stops polling, stops any
   * open turn, deletes the old thread when it never got a turn, and resets every signal to empty.
   */
  reset(): void;
  dispose(): void;
}

const ENCODER = new TextEncoder();
const ROW_PAGE_LIMIT = 16;
const MAX_PAGES = 64;

const codeOf = (err: unknown): string =>
  typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { readonly code: unknown }).code)
    : 'unknown';

/** Reads every committed row of the side thread, paginating `thread.open` like the main session. */
async function fetchAllRows(
  ipc: ChatSessionIpc,
  threadId: string,
): Promise<{ title: string; rows: readonly CommittedRow[] }> {
  let afterSeq: string | null = null;
  const rows: CommittedRow[] = [];
  let title = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const snap = await ipc.openThread(threadId, afterSeq, ROW_PAGE_LIMIT);
    title = snap.title;
    rows.push(...snap.rows);
    if (!snap.nextAfterSeq) break;
    afterSeq = snap.nextAfterSeq;
  }
  return { title, rows };
}

export function createSideThreadStore(
  ipc: ChatSessionIpc,
  options: SideThreadStoreOptions = {},
): SideThreadStore {
  const pollIntervalMs = options.pollIntervalMs ?? 150;
  const completionRecheckMs = options.completionRecheckMs ?? 1000;
  let disposed = false;
  let pollHandle: ReturnType<typeof setInterval> | undefined;
  let pollingBusy = false;
  let lastCompletionCheckAt = 0;
  const displayBytes = new Map<string, number>();
  const thoughtDisplayBytes = new Map<string, number>();

  const [threadId, setThreadId] = createSyncedSignal<string | null>(null);
  const [title, setTitle] = createSyncedSignal('');
  const [turns, setTurns] = createSyncedSignal<readonly HydratedTurn[]>([]);
  const [streamingText, setStreamingText] = createSyncedSignal<Readonly<Record<string, string>>>(
    {},
  );
  const [streamingReasoning, setStreamingReasoning] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [pendingApprovals, setPendingApprovals] = createSyncedSignal<
    readonly PendingApprovalItem[]
  >([]);
  const [sending, setSending] = createSyncedSignal(false);
  const [openTurnRunning, setOpenTurnRunning] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);

  const isCurrent = (): boolean => !disposed;

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  /** Re-reads the thread rows and republishes turns; seeds live streaming for open turns. */
  const hydrate = async (): Promise<void> => {
    const tid = threadId();
    if (!tid) return;
    const { title: nextTitle, rows } = await fetchAllRows(ipc, tid);
    if (!isCurrent() || threadId() !== tid) return;
    setTitle(nextTitle);
    const parsed = parseRowsIntoTurns(rows, new Map(), tid);
    for (const turn of parsed) {
      if (turn.status !== 'open') continue;
      const currentLive = streamingText()[turn.turnId] ?? turn.assistantText;
      if (ENCODER.encode(currentLive).length < turn.byteEnd) {
        setStreamingText((prev) => ({ ...prev, [turn.turnId]: turn.assistantText }));
        displayBytes.set(turn.turnId, turn.byteEnd);
      }
      const thoughtByteEnd = ENCODER.encode(turn.thoughtText).length;
      const currentThought = streamingReasoning()[turn.turnId] ?? turn.thoughtText;
      if (ENCODER.encode(currentThought).length < thoughtByteEnd) {
        setStreamingReasoning((prev) => ({ ...prev, [turn.turnId]: turn.thoughtText }));
        thoughtDisplayBytes.set(turn.turnId, thoughtByteEnd);
      }
    }
    setTurns(parsed);
    setOpenTurnRunning(parsed.some((t) => t.status === 'open'));
    const approvals = await ipc
      .listApprovals(tid)
      .catch(() => [] as readonly PendingApprovalItem[]);
    if (!isCurrent() || threadId() !== tid) return;
    setPendingApprovals(approvals);
    if (parsed.some((t) => t.status === 'open')) ensurePolling(tid);
    else stopPolling();
  };

  /** Streams the open turn's display deltas, mirroring the main session's `pollActiveTurn`. */
  const poll = async (tid: string): Promise<void> => {
    if (disposed || pollingBusy || threadId() !== tid) return;
    const openTurn = turns().find((t) => t.status === 'open');
    if (!openTurn) {
      stopPolling();
      return;
    }
    pollingBusy = true;
    try {
      const afterByte = displayBytes.get(openTurn.turnId) ?? openTurn.byteEnd;
      const afterThoughtByte =
        thoughtDisplayBytes.get(openTurn.turnId) ?? ENCODER.encode(openTurn.thoughtText).length;
      const [disp, approvals] = await Promise.all([
        ipc.getTurnDisplay(tid, openTurn.turnId, afterByte, afterThoughtByte),
        ipc.listApprovals(tid).catch(() => [] as readonly PendingApprovalItem[]),
      ]);
      if (disposed || threadId() !== tid) return;
      const latest = turns().find((t) => t.turnId === openTurn.turnId && t.status === 'open');
      if (!latest) {
        // The turn settled between reads: republish the final rows and stop.
        await hydrate();
        return;
      }
      setPendingApprovals(approvals);
      let needsHydrate = false;
      let anyDelta = false;
      const delivery = disp.delivery;
      if (delivery.kind === 'delta') {
        anyDelta = true;
        const nextEnd = delivery.startByte + ENCODER.encode(delivery.text).length;
        displayBytes.set(latest.turnId, nextEnd);
        setStreamingText((prev) => ({
          ...prev,
          [latest.turnId]: `${prev[latest.turnId] ?? latest.assistantText}${delivery.text}`,
        }));
      } else if (delivery.kind === 'reset') {
        displayBytes.delete(latest.turnId);
        setStreamingText((prev) => {
          if (!(latest.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latest.turnId];
          return next;
        });
        needsHydrate = true;
      }
      const thought = disp.thoughtDelivery;
      if (thought?.kind === 'delta') {
        anyDelta = true;
        const nextEnd = thought.startByte + ENCODER.encode(thought.text).length;
        thoughtDisplayBytes.set(latest.turnId, nextEnd);
        setStreamingReasoning((prev) => ({
          ...prev,
          [latest.turnId]: `${prev[latest.turnId] ?? latest.thoughtText}${thought.text}`,
        }));
      } else if (thought?.kind === 'reset') {
        thoughtDisplayBytes.delete(latest.turnId);
        setStreamingReasoning((prev) => {
          if (!(latest.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latest.turnId];
          return next;
        });
        needsHydrate = true;
      }
      if (needsHydrate) {
        await hydrate();
      } else if (anyDelta) {
        lastCompletionCheckAt = Date.now();
      } else if (Date.now() - lastCompletionCheckAt >= completionRecheckMs) {
        // Throttled persisted-completion recheck: deltas stopped, so the turn likely ended.
        lastCompletionCheckAt = Date.now();
        await hydrate();
      }
    } catch {
      // Transient poll error; the next tick or a manual action recovers.
    } finally {
      pollingBusy = false;
    }
  };

  const ensurePolling = (tid: string): void => {
    stopPolling();
    pollHandle = setInterval(() => {
      void poll(tid);
    }, pollIntervalMs);
  };

  const open = async (defaultTitle?: string): Promise<string | null> => {
    try {
      setErrorCode(null);
      const accepted = await ipc.createThread(defaultTitle?.trim() || 'Side chat');
      if (!isCurrent()) return null;
      setThreadId(accepted.threadId);
      await hydrate();
      return isCurrent() ? accepted.threadId : null;
    } catch (err) {
      setErrorCode(codeOf(err));
      return null;
    }
  };

  const send = async (prompt: string, selection?: SideThreadSendSelection): Promise<boolean> => {
    const tid = threadId();
    const clean = prompt.trim();
    if (!tid || !clean) return false;
    setSending(true);
    setErrorCode(null);
    try {
      const hasOpenTurn = turns().some((t) => t.status === 'open');
      const accepted = await ipc.sendTurn({
        threadId: tid,
        prompt: clean,
        presetId: selection?.presetId ?? 'builder',
        route: selection?.route ?? 'acp',
        harnessId: selection?.harnessId ?? null,
        ...(selection?.modelId !== undefined ? { modelId: selection.modelId } : {}),
        ...(selection?.providerId !== undefined ? { providerId: selection.providerId } : {}),
        ...(selection?.effort !== undefined ? { effort: selection.effort } : {}),
        ...(selection?.permission !== undefined ? { permission: selection.permission } : {}),
        ...(hasOpenTurn ? { queueMode: 'queue' satisfies SendQueueMode } : {}),
      });
      if (accepted.turnId) {
        displayBytes.set(accepted.turnId, 0);
        thoughtDisplayBytes.set(accepted.turnId, 0);
      }
      await hydrate();
      return isCurrent();
    } catch (err) {
      setErrorCode(codeOf(err));
      return false;
    } finally {
      if (isCurrent()) setSending(false);
    }
  };

  const stop = async (): Promise<void> => {
    const tid = threadId();
    if (!tid) return;
    const openTurn = turns().find((t) => t.status === 'open');
    if (!openTurn) return;
    try {
      setErrorCode(null);
      await ipc.stopTurn(tid, openTurn.turnId);
      await hydrate();
    } catch (err) {
      setErrorCode(codeOf(err));
    }
  };

  const retry = async (turnId: string): Promise<void> => {
    const tid = threadId();
    if (!tid) return;
    try {
      setErrorCode(null);
      const accepted = await ipc.retryTurn(tid, turnId);
      if (accepted.turnId) {
        displayBytes.set(accepted.turnId, 0);
        thoughtDisplayBytes.set(accepted.turnId, 0);
      }
      await hydrate();
    } catch (err) {
      setErrorCode(codeOf(err));
    }
  };

  const respondApproval = async (requestId: string, decision: ApprovalDecision): Promise<void> => {
    const tid = threadId();
    if (!tid) return;
    try {
      setErrorCode(null);
      await ipc.respondApproval({ threadId: tid, requestId, decision });
      await hydrate();
    } catch (err) {
      setErrorCode(codeOf(err));
    }
  };

  const reset = (): void => {
    const tid = threadId();
    const hadTurns = turns().length > 0;
    const openTurn = turns().find((t) => t.status === 'open');
    stopPolling();
    if (tid && openTurn) {
      void ipc.stopTurn(tid, openTurn.turnId).catch(() => undefined);
    }
    setThreadId(null);
    setTitle('');
    setTurns([]);
    setStreamingText({});
    setStreamingReasoning({});
    setPendingApprovals([]);
    setErrorCode(null);
    setSending(false);
    setOpenTurnRunning(false);
    displayBytes.clear();
    thoughtDisplayBytes.clear();
    if (tid && !hadTurns) {
      void ipc.deleteThread?.(tid).catch(() => undefined);
    }
  };

  const dispose = (): void => {
    disposed = true;
    stopPolling();
  };

  return {
    threadId,
    title,
    turns,
    streamingText,
    streamingReasoning,
    pendingApprovals,
    busy: () => sending() || openTurnRunning(),
    errorCode,
    open,
    send,
    stop,
    retry,
    respondApproval,
    reset,
    dispose,
  };
}
