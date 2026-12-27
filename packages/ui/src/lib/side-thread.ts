import {
  type ApprovalDecision,
  type CommittedRow,
  type HydratedMessagePart,
  type MessagePartDescriptor,
  type PendingApprovalItem,
  type PermissionLevel,
  type ReasoningEffort,
  type SendQueueMode,
  THREAD_OPEN_MAX_LIMIT,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import {
  fitSessionContext,
  type HydratedTurn,
  parseRowsIntoTurns,
  sessionContextHeader,
} from './chat-session';
import type { ChatSessionIpc, PayloadOf } from './engine-ipc';
import { createSyncedSignal, syncFlush, withoutSyncFlush } from './sync-signal';

/** Session reference whose transcript should be expanded into the prompt before `thread.send`. */
export interface SideThreadAttachedSession {
  readonly threadId: string;
  readonly refId: string;
  readonly label: string;
}

/** The send-side fields a side pane passes to `thread.send`. */
export interface SideThreadSendSelection {
  readonly presetId?: string;
  readonly route?: 'fake' | 'openrouter' | 'acp';
  readonly harnessId?: string | null;
  readonly modelId?: string;
  readonly providerId?: string;
  readonly effort?: ReasoningEffort;
  readonly permission?: PermissionLevel;
  readonly parts?: readonly MessagePartDescriptor[];
  readonly attachedSessions?: readonly SideThreadAttachedSession[];
}

/** Per-pane sandboxed model, effort, and permission selection (never mutates Main's `ChatSession`). */
export interface SideModelSelection {
  readonly route: Accessor<'fake' | 'openrouter' | 'acp'>;
  readonly harnessId: Accessor<string | null>;
  readonly modelId: Accessor<string | null>;
  readonly providerId: Accessor<string | null>;
  readonly effort: Accessor<ReasoningEffort>;
  readonly permission: Accessor<PermissionLevel>;
  readonly setSelection: (next: {
    readonly route: 'fake' | 'openrouter' | 'acp';
    readonly harnessId: string | null;
    readonly modelId: string | null;
    readonly providerId: string | null;
  }) => void;
  readonly setEffort: (effort: ReasoningEffort) => void;
  readonly setPermission: (permission: PermissionLevel) => void;
  readonly toSendSelection: (defaults?: {
    readonly presetId?: string;
    readonly permission?: PermissionLevel | null;
    readonly parts?: readonly MessagePartDescriptor[];
    readonly attachedSessions?: readonly SideThreadAttachedSession[];
  }) => SideThreadSendSelection;
}

export interface SideModelSelectionInit {
  readonly route?: 'fake' | 'openrouter' | 'acp';
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
  readonly providerId?: string | null;
  readonly effort?: ReasoningEffort;
  readonly permission?: PermissionLevel | null;
}

/** Creates an isolated model/effort/permission selection store seeded once from an initial snapshot. */
export function createSideModelSelection(initial?: SideModelSelectionInit): SideModelSelection {
  const [route, setRoute] = createSyncedSignal<'fake' | 'openrouter' | 'acp'>(
    initial?.route ?? 'acp',
  );
  const [harnessId, setHarnessId] = createSyncedSignal<string | null>(initial?.harnessId ?? null);
  const [modelId, setModelId] = createSyncedSignal<string | null>(initial?.modelId ?? null);
  const [providerId, setProviderId] = createSyncedSignal<string | null>(
    initial?.providerId ?? null,
  );
  const [effort, setEffort] = createSyncedSignal<ReasoningEffort>(initial?.effort ?? 'medium');
  const [permission, setPermission] = createSyncedSignal<PermissionLevel>(
    initial?.permission ?? 'ask',
  );

  const setSelection: SideModelSelection['setSelection'] = (next) => {
    withoutSyncFlush(() => {
      setRoute(next.route);
      setHarnessId(next.route === 'acp' ? next.harnessId : null);
      setModelId(next.modelId);
      setProviderId(next.route !== 'fake' ? next.providerId : null);
    });
    syncFlush();
  };

  const toSendSelection: SideModelSelection['toSendSelection'] = (defaults) => {
    const activeRoute = route();
    const chosenModel = modelId();
    const chosenProvider = providerId();
    const chosenPermission = permission();
    const parts = defaults?.parts;
    const attachedSessions = defaults?.attachedSessions;
    return {
      presetId: defaults?.presetId ?? 'builder',
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? harnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      effort: effort(),
      permission: chosenPermission,
      ...(parts && parts.length > 0 ? { parts } : {}),
      ...(attachedSessions && attachedSessions.length > 0 ? { attachedSessions } : {}),
    };
  };

  return {
    route,
    harnessId,
    modelId,
    providerId,
    effort,
    permission,
    setSelection,
    setEffort,
    setPermission,
    toSendSelection,
  };
}

const storeModelSelections = new WeakMap<SideThreadStore, SideModelSelection>();

/**
 * Returns the sandboxed `SideModelSelection` bound to `store`, creating it once from `seed()` on
 * first access so each side pane maintains independent model/effort/permission state from Main and other tabs.
 */
export function getOrCreateSideModelSelection(
  store: SideThreadStore,
  seed: () => SideModelSelectionInit,
): SideModelSelection {
  let selection = storeModelSelections.get(store);
  if (!selection) {
    selection = createSideModelSelection(seed());
    storeModelSelections.set(store, selection);
  }
  return selection;
}

export interface SideThreadStoreOptions {
  /** Streaming poll interval; the main session polls at 50ms, a side thread does not need that. */
  readonly pollIntervalMs?: number;
  /** Throttle for the persisted-completion recheck while no deltas arrive; the main session uses 1s. */
  readonly completionRecheckMs?: number;
  /**
   * Optional hook invoked right after `thread.create` and before `threadId` is published, e.g. to
   * bind the new side thread to Main's active workspace checkout. If it throws, the empty thread is
   * deleted and `open()` fails safely.
   */
  readonly onThreadCreated?: (threadId: string) => Promise<void>;
  /** The session the side chat opens beside, recorded as the side thread's parent. */
  readonly parentThreadId?: () => string | null;
  /** Waits between delete attempts while a stopped turn winds down (tests shorten it). */
  readonly discardRetryMs?: number;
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
  dismissError(): void;
  /**
   * True after an intentional discard/promote close while the host pane may still be retained for
   * its exit animation; suppresses the mount effect's automatic `open()` until resumed or reopened.
   */
  readonly autoOpenSuspended?: Accessor<boolean>;
  /** Re-enables automatic `open()` when a pane is opened again after a discard/promote close. */
  resumeAutoOpen?(): void;
  /** Creates (or adopts) the side thread and hydrates its rows. */
  open(defaultTitle?: string): Promise<string | null>;
  /** Adopts an existing engine thread id (e.g. one started by an AI tool) and hydrates/polls it. */
  adoptThread?(existingThreadId: string): Promise<string | null>;
  /**
   * Sends `prompt` (and optional structured attachment `parts`) on the side thread. While a turn is
   * open the send carries `queueMode: 'queue'`, so the engine buffers it as a follow-up.
   */
  send(prompt: string, selection?: SideThreadSendSelection): Promise<boolean>;
  /** Uploads an image attachment blob via `blob.put` for inclusion in `parts`. */
  uploadImage(input: PayloadOf<'blob.put'>): Promise<PayloadOf<'blob.put.result'> | null>;
  /** Stops the open turn, if any. */
  stop(): Promise<void>;
  /** Retries a stopped/failed turn on the side thread (`turn.retry`), then re-hydrates. */
  retry(turnId: string): Promise<void>;
  respondApproval(requestId: string, decision: ApprovalDecision): Promise<void>;
  /**
   * Clears the pane's conversation so the next mount opens a fresh thread: stops polling, stops any
   * open turn, deletes the side thread this store created (an adopted thread is kept), and resets
   * every signal to empty.
   * Pass `{ suspendAutoOpen: true }` when closing/discarding a pane so a retained exit-animating
   * view does not leak a fresh empty thread.
   */
  reset(options?: { readonly suspendAutoOpen?: boolean }): void;
  dispose(): void;
}

const ENCODER = new TextEncoder();
/** `thread.open` page size: the wire caps `limit` at `THREAD_OPEN_MAX_LIMIT`, anything larger is `malformed`. */
export const ROW_PAGE_LIMIT = THREAD_OPEN_MAX_LIMIT;
const ATTACHED_SESSION_MAX_PAGES = 4_096;

const codeOf = (err: unknown): string =>
  typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { readonly code: unknown }).code)
    : 'unknown';

/** Reads every committed row of the side thread, paginating `thread.open` without silent truncation. */
async function fetchAllRows(
  ipc: ChatSessionIpc,
  threadId: string,
  peek = false,
  maxPages = Number.POSITIVE_INFINITY,
): Promise<{ title: string; rows: readonly CommittedRow[] }> {
  let afterSeq: string | null = null;
  const rows: CommittedRow[] = [];
  const seenCursors = new Set<string>();
  let title = '';
  let pages = 0;
  while (pages < maxPages) {
    pages += 1;
    const snap = await ipc.openThread(threadId, afterSeq, ROW_PAGE_LIMIT, peek);
    title = snap.title;
    rows.push(...snap.rows);
    if (!snap.nextAfterSeq || seenCursors.has(snap.nextAfterSeq)) break;
    seenCursors.add(snap.nextAfterSeq);
    afterSeq = snap.nextAfterSeq;
  }
  return { title, rows };
}

/** Expands attached session references into bounded transcripts using Main's `fitSessionContext`. */
async function expandAttachedSessions(
  ipc: ChatSessionIpc,
  prompt: string,
  attachedSessions: readonly SideThreadAttachedSession[] | undefined,
): Promise<string> {
  if (!attachedSessions || attachedSessions.length === 0) return prompt;
  const seen = new Set<string>();
  const found: { header: string; transcript: string }[] = [];
  for (const ref of attachedSessions) {
    if (!ref.threadId || seen.has(ref.threadId)) continue;
    seen.add(ref.threadId);
    try {
      const { title, rows } = await fetchAllRows(
        ipc,
        ref.threadId,
        true,
        ATTACHED_SESSION_MAX_PAGES,
      );
      const transcript = parseRowsIntoTurns(rows, new Map(), ref.threadId)
        .map((turn) =>
          [
            `User: ${turn.prompt.trim()}`,
            turn.assistantText.trim() && `Assistant: ${turn.assistantText.trim()}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        )
        .join('\n\n');
      if (!transcript) continue;
      found.push({
        header: sessionContextHeader(title || ref.label, ref.refId),
        transcript,
      });
    } catch {
      // Unreadable session: the bracketed reference in the prompt still names it.
    }
  }
  return fitSessionContext(prompt, found);
}

export function createSideThreadStore(
  ipc: ChatSessionIpc,
  options: SideThreadStoreOptions = {},
): SideThreadStore {
  const pollIntervalMs = options.pollIntervalMs ?? 150;
  const completionRecheckMs = options.completionRecheckMs ?? 1000;
  let disposed = false;
  let lifecycleGen = 0;
  // The side thread this store created. Side chats are ephemeral until promoted: the store deletes
  // the thread it owns when it resets (Clear chat, Promote) or is disposed (its tab closed). An
  // adopted thread belongs to someone else and is never deleted here.
  let ownedThreadId: string | null = null;
  /** What each sent message was made of (its pictures); it never changes, so it is read once. */
  const partsByTurn = new Map<string, readonly HydratedMessagePart[]>();
  const messageParts = async (
    tid: string,
    rows: readonly { readonly turnId?: string | null }[],
  ): Promise<ReadonlyMap<string, readonly HydratedMessagePart[]>> => {
    const missing = [...new Set(rows.map((row) => row.turnId))].filter(
      (turnId): turnId is string => Boolean(turnId) && !partsByTurn.has(turnId ?? ''),
    );
    await Promise.all(
      missing.map(async (turnId) => {
        try {
          partsByTurn.set(turnId, await ipc.getMessageParts(tid, turnId, 0));
        } catch {
          // The words still show; the next read tries again.
        }
      }),
    );
    return partsByTurn;
  };
  const discardRetryMs = options.discardRetryMs ?? 400;
  const discardThread = async (tid: string, openTurnId: string | null): Promise<void> => {
    if (openTurnId) await ipc.stopTurn(tid, openTurnId).catch(() => undefined);
    // A just-stopped turn can keep the thread busy for a moment (thread_busy): retry a few times.
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await ipc.deleteThread?.(tid);
        return;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, discardRetryMs));
      }
    }
    // Left behind, hidden: the engine's start-up sweep (`sweepSideThreads`) deletes it later.
    console.debug('[side-thread] could not delete the side thread', { threadId: tid, lastError });
  };
  let pollHandle: ReturnType<typeof setInterval> | undefined;
  let pollingBusy = false;
  let lastCompletionCheckAt = 0;
  let queuedFollowUps = 0;
  let lastTurnCount = 0;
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
  const [autoOpenSuspended, setAutoOpenSuspended] = createSyncedSignal(false);

  const isCurrent = (gen?: number): boolean =>
    !disposed && (gen === undefined || gen === lifecycleGen);

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  // Reconcile queuedFollowUps against engine queue updates (including prompt_blocked / cancelled).
  const unsubscribeQueue = ipc.subscribeQueue?.((payload) => {
    if (disposed) return;
    const tid = threadId();
    if (!tid || payload.threadId !== tid) return;
    queuedFollowUps = payload.items.length;
    const hasOpen = turns().some((t) => t.status === 'open');
    if (queuedFollowUps === 0 && !hasOpen) {
      // One hydrate confirms whether the dequeued item launched a turn or was rejected/cancelled.
      void hydrate(lifecycleGen).catch(() => undefined);
    } else {
      setOpenTurnRunning(hasOpen || queuedFollowUps > 0);
    }
  });

  /** Re-reads the thread rows and republishes turns; seeds live streaming for open turns. */
  const hydrate = async (gen: number = lifecycleGen): Promise<void> => {
    const tid = threadId();
    if (!tid || !isCurrent(gen)) return;
    const { title: nextTitle, rows } = await fetchAllRows(ipc, tid);
    if (!isCurrent(gen) || threadId() !== tid) return;
    setTitle(nextTitle);
    const parts = await messageParts(tid, rows);
    if (!isCurrent(gen) || threadId() !== tid) return;
    const parsed = parseRowsIntoTurns(rows, parts, tid);
    if (parsed.length > lastTurnCount && queuedFollowUps > 0) {
      queuedFollowUps = Math.max(0, queuedFollowUps - (parsed.length - lastTurnCount));
    }
    lastTurnCount = parsed.length;
    for (const turn of parsed) {
      if (turn.status !== 'open') continue;
      const existingLive = streamingText()[turn.turnId];
      const existingBytes = existingLive !== undefined ? ENCODER.encode(existingLive).length : -1;
      if (existingBytes < turn.byteEnd) {
        setStreamingText((prev) => ({ ...prev, [turn.turnId]: turn.assistantText }));
        displayBytes.set(turn.turnId, turn.byteEnd);
      } else if (
        !displayBytes.has(turn.turnId) ||
        (displayBytes.get(turn.turnId) ?? 0) < existingBytes
      ) {
        displayBytes.set(turn.turnId, existingBytes);
      }
      const thoughtByteEnd = ENCODER.encode(turn.thoughtText).length;
      const existingThought = streamingReasoning()[turn.turnId];
      const existingThoughtBytes =
        existingThought !== undefined ? ENCODER.encode(existingThought).length : -1;
      if (existingThoughtBytes < thoughtByteEnd) {
        setStreamingReasoning((prev) => ({ ...prev, [turn.turnId]: turn.thoughtText }));
        thoughtDisplayBytes.set(turn.turnId, thoughtByteEnd);
      } else if (
        !thoughtDisplayBytes.has(turn.turnId) ||
        (thoughtDisplayBytes.get(turn.turnId) ?? 0) < existingThoughtBytes
      ) {
        thoughtDisplayBytes.set(turn.turnId, existingThoughtBytes);
      }
    }
    setTurns(parsed);
    const hasOpen = parsed.some((t) => t.status === 'open');
    // When no turn is open but we still expect queued follow-ups, reconcile against engine queue state
    // so a rejected (`prompt_blocked`) or cancelled queue item never leaves busy() stuck true.
    if (!hasOpen && queuedFollowUps > 0 && ipc.listQueue) {
      try {
        const queueSnap = await ipc.listQueue(tid);
        if (!isCurrent(gen) || threadId() !== tid) return;
        queuedFollowUps = queueSnap.items.length;
      } catch {
        // Transient queue query failure; retry on next poll tick.
      }
    }
    setOpenTurnRunning(hasOpen || queuedFollowUps > 0);
    const approvals = await ipc
      .listApprovals(tid)
      .catch(() => [] as readonly PendingApprovalItem[]);
    if (!isCurrent(gen) || threadId() !== tid) return;
    setPendingApprovals(approvals);
    if (hasOpen || queuedFollowUps > 0) ensurePolling(tid, gen);
    else stopPolling();
  };

  /** Streams the open turn's display deltas, mirroring the main session's `pollActiveTurn`. */
  const poll = async (tid: string, gen: number): Promise<void> => {
    if (!isCurrent(gen) || pollingBusy || threadId() !== tid) return;
    const openTurn = turns().find((t) => t.status === 'open');
    if (!openTurn) {
      if (queuedFollowUps > 0 || openTurnRunning()) {
        pollingBusy = true;
        try {
          await hydrate(gen);
        } catch {
          // Transient poll error; retry on next tick.
        } finally {
          pollingBusy = false;
        }
        return;
      }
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
      if (!isCurrent(gen) || threadId() !== tid) return;
      const latest = turns().find((t) => t.turnId === openTurn.turnId && t.status === 'open');
      if (!latest) {
        await hydrate(gen);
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
        await hydrate(gen);
      } else if (anyDelta) {
        lastCompletionCheckAt = Date.now();
      } else if (Date.now() - lastCompletionCheckAt >= completionRecheckMs) {
        lastCompletionCheckAt = Date.now();
        await hydrate(gen);
      }
    } catch {
      // Transient poll error; the next tick or a manual action recovers.
    } finally {
      pollingBusy = false;
    }
  };

  const ensurePolling = (tid: string, gen: number): void => {
    stopPolling();
    pollHandle = setInterval(() => {
      void poll(tid, gen);
    }, pollIntervalMs);
  };

  const resumeAutoOpen = (): void => {
    setAutoOpenSuspended(false);
  };

  const open = async (defaultTitle?: string): Promise<string | null> => {
    const gen = lifecycleGen;
    setAutoOpenSuspended(false);
    try {
      setErrorCode(null);
      const accepted = await ipc.createThread(defaultTitle?.trim() || 'Side chat', {
        side: { parentThreadId: options.parentThreadId?.() ?? null },
      });
      if (!isCurrent(gen)) {
        void ipc.deleteThread?.(accepted.threadId).catch(() => undefined);
        return null;
      }
      if (options.onThreadCreated) {
        try {
          await options.onThreadCreated(accepted.threadId);
        } catch (err) {
          void ipc.deleteThread?.(accepted.threadId).catch(() => undefined);
          if (isCurrent(gen)) setErrorCode(codeOf(err));
          return null;
        }
      }
      if (!isCurrent(gen)) {
        void ipc.deleteThread?.(accepted.threadId).catch(() => undefined);
        return null;
      }
      ownedThreadId = accepted.threadId;
      setThreadId(accepted.threadId);
      await hydrate(gen);
      return isCurrent(gen) ? accepted.threadId : null;
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
      return null;
    }
  };

  const adoptThread = async (existingThreadId: string): Promise<string | null> => {
    if (!existingThreadId.trim()) return null;
    reset();
    const gen = lifecycleGen;
    setAutoOpenSuspended(false);
    try {
      setErrorCode(null);
      ownedThreadId = null;
      setThreadId(existingThreadId);
      await hydrate(gen);
      return isCurrent(gen) ? existingThreadId : null;
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
      return null;
    }
  };

  const send = async (prompt: string, selection?: SideThreadSendSelection): Promise<boolean> => {
    const gen = lifecycleGen;
    const tid = threadId();
    const clean = prompt.trim();
    const parts = selection?.parts;
    const hasParts = Boolean(parts && parts.length > 0);
    if (!tid || (!clean && !hasParts)) return false;
    setSending(true);
    setErrorCode(null);
    let acceptedTurnId: string | null = null;
    let wasQueued = false;
    try {
      const basePrompt = clean || '[attachment]';
      const expandedPrompt =
        selection?.attachedSessions && selection.attachedSessions.length > 0
          ? await expandAttachedSessions(ipc, basePrompt, selection.attachedSessions)
          : basePrompt;
      if (!isCurrent(gen)) return false;
      const hasOpenTurn = turns().some((t) => t.status === 'open');
      wasQueued = hasOpenTurn;
      const accepted = await ipc.sendTurn({
        threadId: tid,
        prompt: expandedPrompt,
        presetId: selection?.presetId ?? 'builder',
        route: selection?.route ?? 'acp',
        harnessId: selection?.harnessId ?? null,
        ...(selection?.modelId !== undefined ? { modelId: selection.modelId } : {}),
        ...(selection?.providerId !== undefined ? { providerId: selection.providerId } : {}),
        ...(selection?.effort !== undefined ? { effort: selection.effort } : {}),
        ...(selection?.permission !== undefined ? { permission: selection.permission } : {}),
        ...(hasParts && parts ? { parts } : {}),
        ...(hasOpenTurn ? { queueMode: 'queue' satisfies SendQueueMode } : {}),
      });
      if (!isCurrent(gen)) {
        if (accepted.turnId) {
          void ipc.stopTurn(tid, accepted.turnId).catch(() => undefined);
        }
        return false;
      }
      acceptedTurnId = accepted.turnId ?? '';
      if (wasQueued) {
        queuedFollowUps += 1;
      } else if (accepted.turnId) {
        displayBytes.set(accepted.turnId, 0);
        thoughtDisplayBytes.set(accepted.turnId, 0);
      }
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
      return false;
    } finally {
      if (isCurrent(gen)) setSending(false);
    }

    // Separate refresh errors from send acceptance: the engine already accepted the turn, so retry
    // hydration via polling without reporting the send as rejected (which would duplicate-send).
    try {
      await hydrate(gen);
    } catch {
      if (isCurrent(gen) && threadId() === tid) {
        setOpenTurnRunning(true);
        ensurePolling(tid, gen);
      }
    }
    return isCurrent(gen) && acceptedTurnId !== null;
  };

  const uploadImage = async (
    input: PayloadOf<'blob.put'>,
  ): Promise<PayloadOf<'blob.put.result'> | null> => {
    const gen = lifecycleGen;
    try {
      const result = await ipc.putBlob(input);
      return isCurrent(gen) ? result : null;
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
      return null;
    }
  };

  const stop = async (): Promise<void> => {
    const gen = lifecycleGen;
    const tid = threadId();
    if (!tid) return;
    const openTurn = turns().find((t) => t.status === 'open');
    if (!openTurn) return;
    try {
      setErrorCode(null);
      queuedFollowUps = 0;
      await ipc.stopTurn(tid, openTurn.turnId);
      await hydrate(gen);
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
    }
  };

  const retry = async (turnId: string): Promise<void> => {
    const gen = lifecycleGen;
    const tid = threadId();
    if (!tid) return;
    try {
      setErrorCode(null);
      const accepted = await ipc.retryTurn(tid, turnId);
      if (!isCurrent(gen)) {
        if (accepted.turnId) {
          void ipc.stopTurn(tid, accepted.turnId).catch(() => undefined);
        }
        return;
      }
      if (accepted.turnId) {
        displayBytes.delete(accepted.turnId);
        thoughtDisplayBytes.delete(accepted.turnId);
      }
      await hydrate(gen);
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
    }
  };

  const respondApproval = async (requestId: string, decision: ApprovalDecision): Promise<void> => {
    const gen = lifecycleGen;
    const tid = threadId();
    if (!tid) return;
    try {
      setErrorCode(null);
      await ipc.respondApproval({ threadId: tid, requestId, decision });
      await hydrate(gen);
    } catch (err) {
      if (isCurrent(gen)) setErrorCode(codeOf(err));
    }
  };

  const reset = (resetOptions?: { readonly suspendAutoOpen?: boolean }): void => {
    lifecycleGen += 1;
    const tid = threadId();
    const openTurn = turns().find((t) => t.status === 'open');
    const owned = tid !== null && tid === ownedThreadId;
    ownedThreadId = null;
    stopPolling();
    queuedFollowUps = 0;
    lastTurnCount = 0;
    if (tid && owned) {
      void discardThread(tid, openTurn?.turnId ?? null);
    } else if (tid && openTurn) {
      void ipc.stopTurn(tid, openTurn.turnId).catch(() => undefined);
    }
    setAutoOpenSuspended(resetOptions?.suspendAutoOpen === true);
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
  };

  const dispose = (): void => {
    const tid = threadId();
    if (tid && tid === ownedThreadId) {
      ownedThreadId = null;
      void discardThread(tid, turns().find((t) => t.status === 'open')?.turnId ?? null);
    }
    disposed = true;
    lifecycleGen += 1;
    stopPolling();
    unsubscribeQueue?.();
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
    dismissError: () => {
      setErrorCode(null);
    },
    autoOpenSuspended,
    resumeAutoOpen,
    open,
    adoptThread,
    send,
    uploadImage,
    stop,
    retry,
    respondApproval,
    reset,
    dispose,
  };
}
