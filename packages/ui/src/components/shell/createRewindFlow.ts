import { createEffect, createSignal } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import type { ChatSessionIpc, PayloadOf } from '../../lib/engine-ipc';
import { draftHasContent } from '../../lib/restored-prompt';
import type { RewindChoice, RewindQuestion } from '../chat/rewind/rewind-actions';

type PendingRewind = (RewindQuestion | { readonly filePath: string }) & {
  readonly resolve: (choice: RewindChoice | null) => void;
};

/**
 * @feature createRewindFlow
 * @invariants
 * - Every rewind asks first, because there is a choice to make. A newer request or a thread change
 *   answers an open question with "no", so nothing is rewound in a thread the person left.
 * - `checkpointTurnIds` is `undefined` when the engine can't say which turns have a snapshot; then
 *   Rewind is offered on every settled turn.
 * - `rewindUndo` is the engine's own word on what can be taken back, read again after each rewind,
 *   undo, settled turn and thread change. Replies overtaken by a newer read are dropped.
 * @consumers `createShellSessions`
 */
export function createRewindFlow(deps: {
  readonly chatSession: ChatSession;
  readonly chatIpc: Pick<ChatSessionIpc, 'listCheckpoints'>;
}) {
  const { chatSession, chatIpc } = deps;
  const [pendingRewind, setPendingRewind] = createSignal<PendingRewind | null>(null);
  // The open question itself: a signal written in this tick still reads as it was before.
  let open: PendingRewind | null = null;
  const settleRewindConfirm = (choice: RewindChoice | null): void => {
    const asked = open;
    open = null;
    setPendingRewind(null);
    asked?.resolve(choice);
  };
  const ask = (question: RewindQuestion | { readonly filePath: string }) => {
    settleRewindConfirm(null);
    return new Promise<RewindChoice | null>((resolve) => {
      open = { ...question, resolve };
      setPendingRewind(open);
    });
  };
  const confirmRevertFile = async (filePath: string): Promise<boolean> =>
    (await ask({ filePath })) !== null;
  const confirmRewind = (turnId: string): Promise<RewindChoice | null> => {
    const turns = chatSession.activeThread()?.turns ?? [];
    const index = turns.findIndex((turn) => turn.turnId === turnId);
    return ask({
      turnId,
      prompt: turns[index]?.prompt ?? '',
      messages: index < 0 ? 1 : turns.length - index,
      hasDraft: draftHasContent(chatSession.currentDraft()),
    });
  };

  const [checkpoints, setCheckpoints] = createSignal<PayloadOf<'checkpoint.list.result'> | null>(
    null,
  );
  let request = 0;
  const refresh = async (threadId: string | null): Promise<void> => {
    const mine = ++request;
    const next = threadId
      ? await chatIpc.listCheckpoints?.(threadId).catch(() => undefined)
      : undefined;
    if (mine === request) setCheckpoints(next ?? null);
  };
  let openThread: string | null | undefined;
  createEffect(
    () =>
      [
        chatSession.activeThreadId(),
        chatSession.activeThread()?.turns.filter((turn) => turn.status !== 'open').length ?? 0,
      ] as const,
    ([threadId]) => {
      if (openThread !== undefined && openThread !== threadId) settleRewindConfirm(null);
      openThread = threadId;
      void refresh(threadId);
    },
  );

  return {
    pendingRewind,
    settleRewindConfirm,
    confirmRevertFile,
    confirmRewind,
    checkpointTurnIds: (): ReadonlySet<string> | undefined => {
      const list = checkpoints();
      return list?.threadId === chatSession.activeThreadId() ? new Set(list.turnIds) : undefined;
    },
    rewindUndo: () => {
      const list = checkpoints();
      return (list?.threadId === chatSession.activeThreadId() ? list?.undo : null) ?? null;
    },
    rewindTurn: async (turnId: string, choice: RewindChoice, threadId?: string) => {
      const { scope, restorePrompt } = choice;
      const result = await chatSession.rewindTurn(
        turnId,
        { scope, ...(scope === 'both' ? { restorePromptToComposer: restorePrompt } : {}) },
        threadId,
      );
      await refresh(chatSession.activeThreadId());
      return result;
    },
    undoRewind: async (threadId: string) => {
      const result = (await chatSession.undoRewind?.(threadId)) ?? null;
      await refresh(chatSession.activeThreadId());
      return result;
    },
  };
}
