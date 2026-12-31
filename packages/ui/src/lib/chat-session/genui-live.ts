import { SafeJsonSchema } from '@usagii/shared';
import type { ChatSessionIpc, PayloadOf } from '../engine-ipc';
import {
  applyUiActionResultToBlock,
  applyUiSpecPatchToBlock,
  applyUiTransportErrorToBlock,
  extractSubmittedComponentKey,
  type GenUiBlockState,
  mergeGenUiBlocks,
} from '../genui-store';
import { createSyncedSignal } from '../sync-signal';
import { type LocalOpLedger, localBlockKey } from './genui-local-ops';
import { type ChatState, updatePendingQuestion } from './state';

/**
 * Drops copies of one block stored under turn keys other than `keepTurnId`. A block edited while
 * its thread was not open is first stored under the editing turn; once its owner is known, every
 * writer keeps exactly one live entry, so no update lands on a copy that is not displayed.
 */
function withoutLiveAliases(
  byTurn: ReadonlyMap<string, readonly GenUiBlockState[]>,
  keepTurnId: string,
  threadId: string,
  blockId: string,
): ReadonlyMap<string, readonly GenUiBlockState[]> {
  let next: Map<string, readonly GenUiBlockState[]> | undefined;
  for (const [turnKey, list] of byTurn) {
    if (turnKey === keepTurnId) continue;
    if (!list.some((b) => b.blockId === blockId && b.threadId === threadId)) continue;
    next ??= new Map(byTurn);
    next.set(
      turnKey,
      list.filter((b) => !(b.blockId === blockId && b.threadId === threadId)),
    );
  }
  return next ?? byTurn;
}

/** The block with its pending-revision lock released. */
function withoutRevision(block: GenUiBlockState): GenUiBlockState {
  if (block.revisingTurnId === undefined) return block;
  const { revisingTurnId: _released, ...rest } = block;
  return rest;
}

/**
 * @primitive createGenUiLive
 * @invariants
 * - Live copies of UI blocks on top of loaded history: one copy per block, kept under the turn that owns it.
 * - A block's `localSaveError` comes from the ledger alone.
 * - Only the newest submit of a block or component settles it; an uncertain send stays retryable.
 * @consumers `createChatSession`, `thread-hydration.ts`, `genui-local-save.ts`, `genui-local-retry.ts`
 */
export function createGenUiLive(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly ledger: LocalOpLedger;
  readonly rehydrate: (threadId: string) => Promise<void>;
  readonly refreshThreads?: () => Promise<void>;
}) {
  const { ipc, rehydrate, refreshThreads } = deps;
  const { activeThreadId, activeThread, setPendingQuestionsByThread, life } = deps.state;
  const { failedLocalOps, failedLocalVersion } = deps.ledger;
  const [liveGenUiByTurn, setLiveGenUiByTurn] = createSyncedSignal<
    ReadonlyMap<string, readonly GenUiBlockState[]>
  >(new Map());
  let genUiActionSeq = 0;
  /** Numbers the actions sent to the engine; a submit and a local save never share an id. */
  const nextActionSeq = (): number => ++genUiActionSeq;

  const genUiBlocksForTurn = (turnId: string): readonly GenUiBlockState[] => {
    const thread = activeThread();
    const currentThreadId = activeThreadId();
    const hydrated = thread?.turns.find((t) => t.turnId === turnId)?.genUiBlocks ?? [];
    // A live block belongs to the turn that owns it in hydrated history. An edit that arrived before
    // that history loaded (another thread was active) is stored under the edit turn; without this it
    // would render under both turns once the thread hydrates.
    const hydratedOwner = new Map<string, string>();
    for (const t of thread?.turns ?? []) {
      for (const b of t.genUiBlocks ?? []) hydratedOwner.set(b.blockId, t.turnId);
    }
    // One live copy per block; the copy stored under this turn wins over one stored elsewhere.
    const liveById = new Map<string, GenUiBlockState>();
    const ownLive: GenUiBlockState[] = [];
    for (const [storedTurnId, list] of liveGenUiByTurn()) {
      for (const b of list) {
        if (currentThreadId && b.threadId !== currentThreadId) continue;
        if ((hydratedOwner.get(b.blockId) ?? storedTurnId) !== turnId) continue;
        if (storedTurnId === turnId) ownLive.push(b);
        else if (!liveById.has(b.blockId)) liveById.set(b.blockId, b);
      }
    }
    for (const b of ownLive) liveById.set(b.blockId, b);
    const live = [...liveById.values()];
    const merged = mergeGenUiBlocks(hydrated, live);
    failedLocalVersion();
    if (failedLocalOps.size === 0 && !merged.some((b) => b.localSaveError)) return merged;
    return merged.map((b) => {
      const failing =
        (failedLocalOps.get(localBlockKey(b.threadId || currentThreadId || '', turnId, b.blockId))
          ?.size ?? 0) > 0;
      return Boolean(b.localSaveError) === failing
        ? b
        : { ...b, localSaveError: failing || undefined };
    });
  };

  const updateLiveGenUiBlock = (
    turnId: string,
    blockId: string,
    updater: (existing: GenUiBlockState) => GenUiBlockState,
  ): void => {
    const currentList = genUiBlocksForTurn(turnId);
    const existing = currentList.find((b) => b.blockId === blockId);
    if (!existing) return;
    const nextBlock = updater(existing);
    setLiveGenUiByTurn((prev) => {
      const turnList = prev.get(turnId) ?? currentList;
      const idx = turnList.findIndex((b) => b.blockId === blockId);
      const updated =
        idx >= 0 ? turnList.map((b, i) => (i === idx ? nextBlock : b)) : [...turnList, nextBlock];
      // `existing` is the displayed copy; once it is stored under the owning turn, drop the rest.
      const rest = withoutLiveAliases(prev, turnId, existing.threadId, blockId);
      return new Map(rest).set(turnId, updated);
    });
  };

  const latestUiActionByBlock = new Map<string, string>();

  const submitUiInteraction = async (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }): Promise<PayloadOf<'ui_action_result'> | null> => {
    const threadId = activeThreadId();
    if (!threadId || !SafeJsonSchema.safeParse(input.value).success) return null;
    const actionId = `act-${Date.now().toString(36)}-${nextActionSeq()}`;
    const componentKey = extractSubmittedComponentKey(input.value);
    updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => {
      if (componentKey) {
        return {
          ...existing,
          childSubmissions: {
            ...(existing.childSubmissions ?? {}),
            [componentKey]: {
              status: 'submitting',
              rejectionCode: undefined,
              transportError: undefined,
            },
          },
        };
      }
      return {
        ...existing,
        status: 'submitting',
        rejectionCode: undefined,
        transportError: undefined,
      };
    });

    const blockKey = componentKey
      ? `${input.turnId}:${input.blockId}:${componentKey}`
      : `${input.turnId}:${input.blockId}`;
    latestUiActionByBlock.set(blockKey, actionId);

    let transportFailed = false;
    const result: PayloadOf<'ui_action_result'> = ipc.submitUiInteraction
      ? await ipc
          .submitUiInteraction({
            threadId,
            turnId: input.turnId,
            blockId: input.blockId,
            actionId,
            interaction: { kind: 'submit', value: input.value },
          })
          .catch(() => {
            transportFailed = true;
            return {
              threadId,
              turnId: input.turnId,
              blockId: input.blockId,
              actionId,
              status: 'rejected' as const,
              code: 'invalid_value' as const,
            };
          })
      : {
          threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId,
          status: 'ok',
        };

    if (!life.disposed && latestUiActionByBlock.get(blockKey) === actionId) {
      if (transportFailed) {
        // Distinguish uncertain IPC transport failure from a confirmed `stale_action`:
        // keep the card retryable and reconcile with the engine via hydrateThread.
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiTransportErrorToBlock(existing, componentKey),
        );
        void rehydrate(threadId).catch(() => undefined);
      } else {
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiActionResultToBlock(existing, result, input.value, componentKey),
        );
        if (result.status === 'ok') {
          setPendingQuestionsByThread((prev) =>
            updatePendingQuestion(prev, threadId, `question:${input.blockId}`, false),
          );
          void rehydrate(threadId).catch(() => undefined);
          void refreshThreads?.().catch(() => undefined);
        }
      }
    }
    return result;
  };

  const subscribeGenUi = () =>
    ipc.subscribeGenUi?.((payload, frameId) => {
      if (life.disposed) return;
      let openedQuestion = false;
      setLiveGenUiByTurn((prev) => {
        // If this patch targets an existing blockId from an earlier turn (editMode), update it in-place
        // on its owning turn so the mounted OpenUiRenderer preserves live $variables and local state.
        let targetTurnId = payload.turnId;
        let existingBlock: GenUiBlockState | undefined;
        const isPayloadBlock = (b: GenUiBlockState): boolean =>
          b.blockId === payload.blockId && b.threadId === payload.threadId;
        // The owner in loaded history wins: that is the turn the block is displayed under.
        const currentThread = activeThread();
        let hydratedOwner: { turnId: string; block: GenUiBlockState } | undefined;
        if (currentThread && currentThread.threadId === payload.threadId) {
          for (const t of currentThread.turns) {
            const match = t.genUiBlocks?.find((b) => b.blockId === payload.blockId);
            if (match) {
              hydratedOwner = { turnId: t.turnId, block: match };
              break;
            }
          }
        }
        if (hydratedOwner) {
          targetTurnId = hydratedOwner.turnId;
          // Keep the live copy (and its $variables) if there is one, wherever it was stored.
          existingBlock =
            prev.get(targetTurnId)?.find(isPayloadBlock) ??
            [...prev.values()].flat().find(isPayloadBlock) ??
            hydratedOwner.block;
        } else {
          for (const [turnKey, list] of prev) {
            const match = list.find(isPayloadBlock);
            if (match) {
              targetTurnId = turnKey;
              existingBlock = match;
              break;
            }
          }
        }
        const base = withoutLiveAliases(prev, targetTurnId, payload.threadId, payload.blockId);
        const existingList = base.get(targetTurnId) ?? [];
        const idx = existingList.findIndex(
          (b) => b.blockId === payload.blockId && b.threadId === payload.threadId,
        );
        const patchedBlock = applyUiSpecPatchToBlock(
          idx >= 0 ? existingList[idx] : existingBlock,
          { ...payload, turnId: targetTurnId },
          frameId,
        );
        // An edit from a later turn: hold the block's actions until that revision completes.
        const nextBlock: GenUiBlockState =
          targetTurnId === payload.turnId
            ? patchedBlock
            : payload.isComplete
              ? withoutRevision(patchedBlock)
              : { ...patchedBlock, revisingTurnId: payload.turnId };
        if (
          targetTurnId === payload.turnId &&
          nextBlock.sourceTier === 'guided-tools' &&
          nextBlock.isComplete &&
          nextBlock.status === 'ready' &&
          nextBlock.root &&
          nextBlock.elements[nextBlock.root]?.type !== 'Diagram'
        ) {
          openedQuestion = true;
        }
        const nextList =
          idx >= 0
            ? existingList.map((b, i) => (i === idx ? nextBlock : b))
            : [...existingList, nextBlock];
        return new Map(base).set(targetTurnId, nextList);
      });
      if (openedQuestion) {
        setPendingQuestionsByThread((prev) =>
          updatePendingQuestion(prev, payload.threadId, `question:${payload.blockId}`, true),
        );
      }
    });

  return {
    liveGenUiByTurn,
    setLiveGenUiByTurn,
    nextActionSeq,
    genUiBlocksForTurn,
    updateLiveGenUiBlock,
    submitUiInteraction,
    subscribeGenUi,
  };
}

export type GenUiLive = ReturnType<typeof createGenUiLive>;
