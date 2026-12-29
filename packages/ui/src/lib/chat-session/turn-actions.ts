import type { ApprovalDecision, SwitchReplayMode, ToolOutputRef } from '@usagii/shared';
import type { AhpClient } from '../ahp-client';
import type { ComposerRoute } from '../composer-preferences';
import type { ChatSessionIpc } from '../engine-ipc';
import { AHP_GATE_DECISION, ahpSettled } from './ahp-bridge';
import type { ChatSession } from './api';
import type { ComposerSelection } from './composer-selection';
import type { ChatState } from './state';
import type { Streaming } from './streaming';
import type { ThreadHydration } from './thread-hydration';
import type { ThreadList } from './threads';

/**
 * @primitive createTurnActions
 * @invariants
 * - Commands on the open thread and its turns: harness switch, approvals, stop, retry, rewind, split, checklist
 *   and attachment grants. Each reads the thread again afterwards instead of guessing the result.
 * - With AHP live, approvals, stop and checklist ticks go there first and fall back to v1.
 * @consumers `createChatSession`, `sending.ts` (harness switch)
 */
export function createTurnActions(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly ahp: AhpClient | undefined;
  readonly composer: ComposerSelection;
  readonly streaming: Streaming;
  readonly hydration: ThreadHydration;
  readonly threads: ThreadList;
}) {
  const { ahp, ipc } = deps;
  const {
    activeThreadId,
    activeThread,
    pendingApprovals,
    setPendingApprovals,
    setLastHandoff,
    switchReplayOverride,
    setSwitchReplayOverride,
    checklistTurnId,
    checklistItems,
    setChecklistItems,
    setChecklistStale,
    setErrorCode,
    captureError,
    life,
  } = deps.state;
  const { turnSelection } = deps.composer;
  const { beginTurn } = deps.streaming;
  const { hydrateAttachmentsForThread, hydrateThread } = deps.hydration;
  const { refreshThreads } = deps.threads;
  const switchThreadHarness = async (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      const replayMode = options?.replayMode ?? switchReplayOverride() ?? undefined;
      const switched = await ipc.switchHarness({
        threadId,
        targetRoute,
        targetHarnessId: targetHarnessId ?? null,
        ...(replayMode ? { replayMode } : {}),
        ...(options?.targetModelId ? { targetModelId: options.targetModelId } : {}),
        ...(options?.targetProviderId ? { targetProviderId: options.targetProviderId } : {}),
      });
      if (life.disposed || activeThreadId() !== threadId) return false;
      setLastHandoff(switched);
      setSwitchReplayOverride(null);
      await hydrateThread(threadId);
      return !life.disposed;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const respondToApproval = async (
    requestId: string,
    decision: ApprovalDecision,
  ): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const before = pendingApprovals();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              {
                type: 'approve_gate',
                threadId,
                gateId: requestId,
                decision: AHP_GATE_DECISION[decision],
              },
              {
                apply: () => setPendingApprovals(before.filter((p) => p.requestId !== requestId)),
                rollback: () => {
                  if (activeThreadId() === threadId) setPendingApprovals(before);
                },
              },
            ),
            setErrorCode,
          )
        : false;
      if (!viaAhp) {
        await ipc.respondApproval({ threadId, requestId, decision });
      }
      const pending = await ipc.listApprovals(threadId).catch(() => []);
      // Another chat was opened meanwhile: leave its approvals alone and don't go back to this one.
      if (life.disposed || activeThreadId() !== threadId) return;
      setPendingApprovals(pending);
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const setThreadWorktree = async (rootPath: string): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      await ipc.setThreadWorktree(threadId, rootPath);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const rewindTurn: ChatSession['rewindTurn'] = async (turnId, options, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.rewindTurn) return null;
    try {
      setErrorCode(null);
      const result = await ipc.rewindTurn({ threadId: tid, turnId, ...options });
      if (result.rewound && result.scope === 'both') await hydrateThread(tid, true);
      return result;
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const undoRewind = async (threadId: string) => {
    if (!ipc.undoRewind) return null;
    try {
      setErrorCode(null);
      const result = await ipc.undoRewind(threadId);
      if (result.undone && result.scope === 'both') await hydrateThread(threadId, true);
      return result;
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const stopActiveTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const viaAhp = ahp
        ? ahpSettled(await ahp.dispatch({ type: 'abort_turn', threadId }), setErrorCode)
        : false;
      if (!viaAhp) {
        await ipc.stopTurn(threadId, turnId);
      }
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const retryTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      // A retry runs with what the composer shows now, unless that is for another harness.
      const turn = activeThread()?.turns.find((entry) => entry.turnId === turnId);
      const {
        harnessId,
        modelId: model,
        providerId: provider,
        effort: level,
        permission: access,
      } = turnSelection();
      const res = await ipc.retryTurn(
        threadId,
        turnId,
        turn?.route === 'acp' && turn.harnessId === harnessId
          ? {
              ...(model ? { modelId: model } : {}),
              ...(provider ? { providerId: provider } : {}),
              ...(level ? { effort: level } : {}),
              ...(access ? { permission: access } : {}),
            }
          : undefined,
      );
      if (res.turnId) beginTurn(res.turnId);
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const splitFromTurn = async (turnId: string, caretByte: number): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const split = await ipc.splitTurn(threadId, turnId, caretByte);
      await refreshThreads();
      await hydrateThread(split.threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const toggleChecklistItem = async (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      setErrorCode(null);
      const before = checklistItems();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              { type: 'toggle_checklist', threadId, checklistItemId: itemId, completed: checked },
              {
                apply: () =>
                  setChecklistItems(
                    before.map((item) => (item.itemId === itemId ? { ...item, checked } : item)),
                  ),
                rollback: () => setChecklistItems(before),
              },
            ),
            setErrorCode,
          )
        : false;
      if (viaAhp) {
        // Last-write-wins on the engine; v1 stays authoritative for the new revision.
        setChecklistStale(false);
        await refreshChecklist();
        return;
      }
      const res = await ipc.toggleChecklist({
        threadId,
        turnId,
        itemId,
        expectedRevision,
        checked,
      });
      if (res.kind === 'stale') {
        setChecklistStale(true);
        setChecklistItems((prev) =>
          prev.map((item) =>
            item.itemId === itemId
              ? {
                  ...item,
                  revision: res.payload.currentRevision,
                  checked: res.payload.checked,
                }
              : item,
          ),
        );
        return;
      }
      setChecklistStale(false);
      await refreshChecklist();
    } catch (err) {
      captureError(err);
    }
  };

  const refreshChecklist = async (): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      const items = await ipc.getChecklist(threadId, turnId);
      if (!life.disposed) {
        setChecklistItems(items);
        setChecklistStale(false);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const refreshAttachments = async (explicitThreadId?: string): Promise<void> => {
    const threadId = explicitThreadId ?? activeThreadId();
    if (!threadId) return;
    await hydrateAttachmentsForThread(threadId);
  };

  const grantAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.issueGrant(refId, 'read');
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const revokeAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.revokeGrant(refId);
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const refreshApprovals: ChatSession['refreshApprovals'] = async (threadId) => {
    const target = threadId ?? activeThreadId();
    if (!target || life.disposed) return;
    const pending = await ipc.listApprovals(target).catch(() => null);
    if (pending && !life.disposed && activeThreadId() === target) setPendingApprovals(pending);
  };
  const fetchToolOutput = async (ref: ToolOutputRef): Promise<string | undefined> => {
    try {
      const loaded = await ipc.getTextBlob?.(ref.digest);
      return loaded?.contentText;
    } catch {
      return undefined;
    }
  };
  const readImage = async (digest: string): Promise<string | undefined> => {
    try {
      const image = await ipc.getBlob(digest);
      return `data:${image.mediaType};base64,${image.contentBase64}`;
    } catch {
      return undefined;
    }
  };

  return {
    switchThreadHarness,
    respondToApproval,
    refreshApprovals,
    setThreadWorktree,
    rewindTurn,
    undoRewind,
    stopActiveTurn,
    retryTurn,
    splitFromTurn,
    toggleChecklistItem,
    refreshChecklist,
    refreshAttachments,
    grantAttachment,
    revokeAttachment,
    fetchToolOutput,
    readImage,
  };
}

export type TurnActions = ReturnType<typeof createTurnActions>;
