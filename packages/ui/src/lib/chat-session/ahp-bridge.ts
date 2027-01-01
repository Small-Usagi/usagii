/** How chat commands and pushes map onto AHP. v1 stays the source of truth. */
import type { AhpEnvelope, AhpErrorCode, ApprovalDecision } from '@usagii/shared';
import type { AhpClient, AhpDispatchResult } from '../ahp-client';
import type { ChatSessionIpc } from '../engine-ipc';
import type { TurnSelection } from './composer-selection';
import { type ChatState, replacePendingQuestions, updatePendingQuestion, withoutKey } from './state';

export const AHP_GATE_DECISION: Readonly<
  Record<ApprovalDecision, 'allow' | 'deny' | 'allow_for_session'>
> = {
  allow_once: 'allow',
  reject_once: 'deny',
  allow_tool_in_thread: 'allow_for_session',
};

/** AHP rejection codes in the chat's existing error-code vocabulary. */
export const AHP_ERROR_CODE: Readonly<Record<AhpErrorCode, string>> = {
  CONFLICT_STALE_ACTION: 'approval_stale',
  MUTEX_LOCKED: 'thread_busy',
  THREAD_NOT_FOUND: 'not_found',
  INVALID_PERMISSIONS: 'invalid_permissions',
  INTERNAL_ERROR: 'worker_failed',
};

/**
 * True when AHP settled the action (ok, or rejected with its code shown). False means "use
 * v1": not live, invalid input, failed send, or no ACK in time for an idempotent action.
 */
export const ahpSettled = (
  result: AhpDispatchResult,
  setErrorCode: ChatState['setErrorCode'],
): boolean => {
  if (result.status === 'rejected') {
    setErrorCode(AHP_ERROR_CODE[result.errorCode]);
    return true;
  }
  return result.status === 'ok';
};

/** AHP `send_turn` carries only prompt, harness and model; anything more goes over v1. */
export const ahpSendable = (
  selection: TurnSelection,
  parts: readonly { readonly kind: string }[],
): { readonly harnessId: string; readonly modelId: string } | null => {
  if (selection.presetId !== 'builder') return null;
  if (selection.providerId !== undefined || selection.permission !== undefined) return null;
  if (selection.effort !== undefined && selection.effort !== 'default') return null;
  if (parts.some((part) => part.kind !== 'text')) return null;
  if (selection.route === 'fake') return { harnessId: 'fake', modelId: 'fake' };
  if (!selection.modelId) return null;
  return selection.harnessId
    ? { harnessId: selection.harnessId, modelId: selection.modelId }
    : null;
};

/** Refreshes from v1 when AHP says something changed. Returns the unsubscribe. */
export function subscribeAhp(deps: {
  readonly ahp: AhpClient;
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly hydrateThread: (threadId: string) => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly refreshChecklist: () => Promise<void>;
}): () => void {
  const { ahp, ipc, hydrateThread, refreshThreads, refreshChecklist } = deps;
  const {
    activeThreadId,
    captureError,
    life,
    pendingApprovals,
    setPendingApprovals,
    setPendingQuestionsByThread,
  } = deps.state;
  /** One v1 refresh per AHP tick: frames say *what* changed; v1 stays the source of truth. */
  const onAhpEnvelopes = async (envelopes: readonly AhpEnvelope[]): Promise<void> => {
    if (life.disposed) return;
    const active = activeThreadId();
    let turnChanged = false;
    let gatesChanged = false;
    let checklistChanged = false;
    let otherThreadChanged = false;
    for (const envelope of envelopes) {
      const payload = envelope.payload;
      const kind = payload.kind;
      if (kind === 'gate.status' && payload.gateId.startsWith('question:')) {
        const pending = payload.status === 'pending';
        setPendingQuestionsByThread((prev) =>
          updatePendingQuestion(prev, envelope.threadId, payload.gateId, pending),
        );
      } else if (kind === 'turn.status' && payload.status !== 'started') {
        setPendingQuestionsByThread((prev) =>
          prev.has(envelope.threadId) ? withoutKey(prev, envelope.threadId) : prev,
        );
      }
      if (envelope.threadId !== active) {
        if (kind === 'turn.status' || kind === 'gate.status') otherThreadChanged = true;
        continue;
      }
      if (kind === 'turn.status') turnChanged = true;
      else if (kind === 'gate.status') gatesChanged = true;
      else if (kind === 'checklist.status') checklistChanged = true;
    }
    try {
      if (active && turnChanged) {
        await hydrateThread(active);
      } else if (active) {
        if (gatesChanged) {
          const pending = await ipc.listApprovals(active).catch(() => pendingApprovals());
          if (!life.disposed && activeThreadId() === active) setPendingApprovals(pending);
        }
        if (checklistChanged) await refreshChecklist();
      }
      if (turnChanged || gatesChanged || otherThreadChanged) await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  return ahp.subscribe({
    envelopes: (envelopes) => {
      void onAhpEnvelopes(envelopes);
    },
    fullReload: () => {
      const active = activeThreadId();
      const targets = new Set<string>(deps.state.pendingQuestionsByThread().keys());
      if (active) targets.add(active);
      if (ipc.listPendingQuestions && targets.size > 0) {
        const fetchPending = ipc.listPendingQuestions;
        void Promise.all(
          [...targets].map(async (tid) => {
            const ids = await fetchPending(tid).catch(() => null);
            if (!life.disposed && ids !== null) {
              setPendingQuestionsByThread((prev) => replacePendingQuestions(prev, tid, ids));
            }
          }),
        );
      }
      if (active) void hydrateThread(active);
      void refreshThreads();
    },
  });
}
