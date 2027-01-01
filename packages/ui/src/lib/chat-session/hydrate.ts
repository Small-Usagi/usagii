import {
  type CommittedRow,
  type HydratedMessagePart,
  type JsonPatchOp,
  UiCapabilityTierSchema,
  UiSpecPatchWirePayloadSchema,
} from '@usagii/shared';
import {
  applyLocalPatchesToBlock,
  applyUiActionResultToBlock,
  applyUiSpecPatchToBlock,
  type GenUiBlockState,
} from '../genui-store';
import { applyTurnRow, type MutableTurn, startTurn } from './turn-reducers';
import type { HydratedApprovalEvent, HydratedToolCall, HydratedTurn } from './types';

/** Local `/state` ops kept for a block until its thread is hydrated next. */
export interface DeferredLiveOps {
  readonly turnId: string;
  readonly blockId: string;
  readonly ops: readonly JsonPatchOp[];
}

/** Applies local `/state` ops saved while a thread was closed to its hydrated GenUI blocks. */
export function applyDeferredLiveOps(
  turns: readonly HydratedTurn[],
  deferred: readonly DeferredLiveOps[],
): HydratedTurn[] {
  return turns.map((turn) => {
    const entries = deferred.filter((entry) => entry.turnId === turn.turnId);
    if (entries.length === 0 || !turn.genUiBlocks) return turn;
    let blocks = turn.genUiBlocks;
    for (const entry of entries) {
      blocks = blocks.map((block) =>
        block.blockId === entry.blockId ? applyLocalPatchesToBlock(block, entry.ops) : block,
      );
    }
    return { ...turn, genUiBlocks: blocks };
  });
}

/** The finished turn: text in byte order, tools and approvals in the order they first appeared. */
function finishTurn(
  t: MutableTurn,
  parts: readonly HydratedMessagePart[],
  encoder: TextEncoder,
): HydratedTurn {
  const sortedText = [...t.textChunks].sort((a, b) => a.startByte - b.startByte);
  const assistantText = sortedText.map((c) => c.text).join('');
  const sortedThought = [...t.thoughtChunks].sort((a, b) => a.startByte - b.startByte);
  const thoughtText = sortedThought.map((c) => c.text).join('');
  const tools = t.toolOrder
    .map((id) => t.tools.get(id))
    .filter((item): item is HydratedToolCall => item !== undefined);
  const approvals = t.approvalOrder
    .map((id) => t.approvals.get(id))
    .filter((item): item is HydratedApprovalEvent => item !== undefined);
  let reasoningDuration: number | undefined;
  if (t.firstThoughtAt !== undefined) {
    if (t.lastThoughtAt !== undefined && t.lastThoughtAt > t.firstThoughtAt) {
      reasoningDuration = t.lastThoughtAt - t.firstThoughtAt;
    } else if (
      t.firstTextAt !== undefined &&
      t.startedAt !== undefined &&
      t.firstTextAt > t.startedAt
    ) {
      reasoningDuration = t.firstTextAt - t.startedAt;
    } else if (
      t.lastThoughtAt !== undefined &&
      t.startedAt !== undefined &&
      t.lastThoughtAt > t.startedAt
    ) {
      reasoningDuration = t.lastThoughtAt - t.startedAt;
    } else if (t.endedAt !== undefined && t.startedAt !== undefined && t.endedAt > t.startedAt) {
      reasoningDuration = t.endedAt - t.startedAt;
    }
  }
  return {
    turnId: t.turnId,
    presetId: t.presetId,
    presetVersion: t.presetVersion,
    route: t.route,
    harnessId: t.harnessId,
    providerId: t.providerId,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    reasoningDuration,
    model: t.model,
    effort: t.effort,
    permission: t.permission,
    prompt: t.prompt,
    ...(t.profile === undefined ? {} : { profile: t.profile }),
    parts: parts,
    assistantText,
    thoughtText,
    tools,
    activity: [...t.activity.values()],
    plan: t.plan,
    approvals,
    ...(t.autoVerify.size > 0
      ? { autoVerify: [...t.autoVerify.values()].sort((a, b) => a.attempt - b.attempt) }
      : {}),
    handoffs: t.handoffs,
    ...(t.contextHandoff ? { contextHandoff: t.contextHandoff } : {}),
    ...(t.compaction ? { compaction: t.compaction } : {}),
    ...(t.contextUsage ? { contextUsage: t.contextUsage } : {}),
    genUiBlocks: t.genUiOrder
      .map((id) => t.genUiBlocks.get(id))
      .filter((item): item is GenUiBlockState => item !== undefined),
    unknownVariants: t.unknownVariants,
    status: t.status,
    needsReview: t.needsReview,
    reason: t.reason,
    errorCode: t.errorCode,
    errorMessage: t.errorMessage,
    lastSeq: t.lastSeq,
    byteEnd: encoder.encode(assistantText).length,
  };
}

interface TurnFold {
  order: string[];
  map: Map<string, MutableTurn>;
  owners: Map<string, string>;
  applied: number;
  anchor: string;
  turns: HydratedTurn[];
  parts: Map<string, readonly HydratedMessagePart[] | undefined>;
  encoder: TextEncoder;
}

/** Applies rows from `from` on, and names every turn those rows changed. */
function applyNewRows(
  fold: TurnFold,
  rows: readonly CommittedRow[],
  from: number,
  threadId: string,
): Set<string> {
  const dirty = new Set<string>();
  for (let index = from; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row) continue;
    const turnId = row.turnId;
    if (!turnId || !row.kind) continue;
    dirty.add(turnId);

    let payload: Record<string, unknown> = {};
    if (row.payloadJson) {
      try {
        payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      } catch {
        payload = {};
      }
    }

    if (row.kind === 'turn.started') {
      const existing = fold.map.get(turnId);
      if (!existing) fold.order.push(turnId);
      fold.map.set(turnId, startTurn(turnId, row, payload, existing));
      continue;
    }

    const turn = fold.map.get(turnId);
    if (!turn) continue;
    turn.lastSeq = row.seq;

    if (row.kind === 'ui.spec_patch') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const tierCheck = UiCapabilityTierSchema.safeParse(payload.sourceTier);
      const parsedWire = UiSpecPatchWirePayloadSchema.safeParse({
        threadId: threadId || '00000000-0000-4000-8000-000000000000',
        turnId,
        blockId,
        sourceTier: tierCheck.success ? tierCheck.data : 'frontier-spec',
        patches: Array.isArray(payload.patches) ? payload.patches : [],
        isComplete: payload.isComplete !== false,
      });
      if (parsedWire.success) {
        const ownerTurnId = fold.owners.get(blockId) ?? turnId;
        const ownerTurn = fold.map.get(ownerTurnId) ?? turn;
        dirty.add(ownerTurn.turnId);
        if (!ownerTurn.genUiBlocks.has(blockId)) {
          ownerTurn.genUiOrder.push(blockId);
          fold.owners.set(blockId, ownerTurn.turnId);
        }
        ownerTurn.genUiBlocks.set(
          blockId,
          applyUiSpecPatchToBlock(ownerTurn.genUiBlocks.get(blockId), {
            ...parsedWire.data,
            turnId: ownerTurn.turnId,
            threadId,
          }),
        );
      }
    } else if (row.kind === 'ui.action_result') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const existing = blockId ? turn.genUiBlocks.get(blockId) : undefined;
      if (existing && payload.status === 'ok') {
        turn.genUiBlocks.set(
          blockId,
          applyUiActionResultToBlock(
            existing,
            {
              threadId,
              turnId,
              blockId,
              actionId: typeof payload.actionId === 'string' ? payload.actionId : 'hydrated',
              status: 'ok',
            },
            payload.submittedValue,
          ),
        );
      }
    } else {
      applyTurnRow(turn, row, payload);
    }
  }

  return dirty;
}

function publish(
  fold: TurnFold,
  parts: ReadonlyMap<string, readonly HydratedMessagePart[]>,
  dirty: Set<string>,
): HydratedTurn[] {
  for (const id of fold.order) {
    const next = parts.get(id);
    if (next !== fold.parts.get(id)) dirty.add(id);
    fold.parts.set(id, next);
  }
  if (dirty.size === 0 && fold.turns.length === fold.order.length) return fold.turns;
  fold.turns = fold.order.map((turnId, index) => {
    const kept = fold.turns[index];
    if (!dirty.has(turnId) && kept?.turnId === turnId) return kept;
    const turn = fold.map.get(turnId);
    if (!turn) throw new Error('unreachable');
    return finishTurn(turn, parts.get(turnId) ?? [], fold.encoder);
  });
  return fold.turns;
}

/**
 * Folds a thread's rows, and keeps the work when later rows are only added at the end.
 * A rewind, or older rows arriving in front, starts over.
 */
export function createTurnFold(
  threadId: string,
): (
  rows: readonly CommittedRow[],
  parts: ReadonlyMap<string, readonly HydratedMessagePart[]>,
) => HydratedTurn[] {
  const fold: TurnFold = {
    order: [],
    map: new Map(),
    owners: new Map(),
    applied: 0,
    anchor: '',
    turns: [],
    parts: new Map(),
    encoder: new TextEncoder(),
  };
  return (rows, parts) => {
    const extended =
      fold.applied > 0 &&
      rows.length >= fold.applied &&
      rows[fold.applied - 1]?.seq === fold.anchor;
    if (!extended) {
      fold.order = [];
      fold.map = new Map();
      fold.owners = new Map();
      fold.applied = 0;
      fold.turns = [];
      fold.parts = new Map();
    }
    const dirty = applyNewRows(fold, rows, fold.applied, threadId);
    fold.applied = rows.length;
    fold.anchor = rows.at(-1)?.seq ?? '';
    return publish(fold, parts, dirty);
  };
}

/** Folds committed journal rows into hydrated turns (exported for tests). */
export function parseRowsIntoTurns(
  rows: readonly CommittedRow[],
  partsByTurn: ReadonlyMap<string, readonly HydratedMessagePart[]>,
  threadId = '',
): HydratedTurn[] {
  return createTurnFold(threadId)(rows, partsByTurn);
}
