import type { JsonPatchOp } from '@usagii/shared';
import type { ChatSessionIpc } from '../engine-ipc';
import { applyLocalPatchesToBlock, type GenUiBlockState, readBlockStateAt } from '../genui-store';
import {
  jsonByteLength,
  MAX_OPS_PER_BATCH,
  OPENUI_VAR_SAVE_BUDGET_BYTES,
  packPatchBatches,
} from '../openui-var-saver';
import type { GenUiLive } from './genui-live';
import {
  changedPaths,
  isSameOrBelow,
  type LocalOpEntry,
  type LocalOpLedger,
  type LocalReservation,
  localBlockKey,
  opPaths,
  setsWholeValue,
} from './genui-local-ops';
import type { ChatState } from './state';

/**
 * @primitive createLocalSaves
 * @invariants
 * - Shows a local `/state` edit at once, then saves it. Saves that touch one value reach the engine in the order
 *   they were made.
 * - A list with a `test` op is never split; one the engine refused is shown under later edits, not over them.
 * @consumers `createChatSession`, `genui-local-retry.ts`
 */
export function createLocalSaves(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly ledger: LocalOpLedger;
  readonly live: GenUiLive;
}) {
  const { ipc } = deps;
  const { activeThreadId, deferredLiveOps } = deps.state;
  const {
    failedLocalGuards,
    guardCheckpoints,
    localInFlight,
    overlappingFlights,
    slotsFor,
    reserveLocalOps,
    isCurrentLocalOp,
    newerLocalOps,
    markLocalSaved,
    clearLocalFailures,
    pruneLocalGuards,
    markLocalFailed,
    repeatsOwnWrite,
  } = deps.ledger;
  const {
    genUiBlocksForTurn,
    liveGenUiByTurn,
    nextActionSeq,
    setLiveGenUiByTurn,
    updateLiveGenUiBlock,
  } = deps.live;
  // Sends ops in batches that fit one interaction, in order. Each batch first waits for saves in
  // flight that touch the same values, then drops ops a later edit has replaced. A list with a `test`
  // op is never split, since a failed test only guards the ops sent with it. A batch over the
  // interaction budget (one value too large to save) fails here without a send. The paths of a
  // failed batch's ops are kept in `failedLocalOps`, and a failed list with tests in
  // `failedLocalGuards`. `refresh` (Retry) reads each op's value again just before its batch is
  // sent, so an edit accepted while it waited is carried, not overwritten. `onNotSaved` gets a batch
  // the engine refused or that was never sent, so it is known not to be in history.
  const sendLocalOps = async (
    threadId: string,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
    reserved: Map<JsonPatchOp, LocalReservation>,
    refresh?: (op: JsonPatchOp) => JsonPatchOp,
    onNotSaved?: (batch: readonly JsonPatchOp[], newer: readonly LocalOpEntry[]) => void,
    clears?: ReadonlyMap<string, number>,
  ): Promise<boolean> => {
    if (ops.length === 0 || !ipc.submitUiInteraction) return true;
    const submit = ipc.submitUiInteraction;
    const key = localBlockKey(threadId, turnId, blockId);
    const batches = ops.some((op) => op.op === 'test') ? [ops] : packPatchBatches(ops);
    let allSaved = true;
    for (const packed of batches) {
      // Checked again after each wait, with no await in between, so the first save to wake sends
      // before the next one looks.
      for (
        let busy = overlappingFlights(key, packed);
        busy.length > 0;
        busy = overlappingFlights(key, packed)
      ) {
        await Promise.all(busy);
      }
      const pairs = packed
        .filter((op) => isCurrentLocalOp(key, reserved.get(op)))
        .map((op) => [op, refresh ? refresh(op) : op] as const)
        .filter(
          ([, op], i, all) =>
            !repeatsOwnWrite(
              op,
              all.slice(0, i).map(([, prev]) => prev),
            ),
        );
      if (pairs.length === 0) continue;
      const current = pairs.map(([op]) => op);
      const batch = pairs.map(([, op]) => op);
      let saved: boolean;
      let refused = false;
      if (
        jsonByteLength(batch) > OPENUI_VAR_SAVE_BUDGET_BYTES ||
        batch.length > MAX_OPS_PER_BATCH
      ) {
        saved = false;
        refused = true;
      } else {
        const done = Promise.withResolvers<void>();
        const flight = { paths: opPaths(batch), settled: done.promise };
        localInFlight.set(key, [...(localInFlight.get(key) ?? []), flight]);
        const actionId = `loc-${Date.now().toString(36)}-${nextActionSeq()}`;
        try {
          const res = await submit({
            threadId,
            turnId,
            blockId,
            actionId,
            interaction: { kind: 'local', patches: batch },
          });
          saved = res.status !== 'rejected';
          refused = !saved;
        } catch {
          saved = false;
        } finally {
          const left = (localInFlight.get(key) ?? []).filter((f) => f !== flight);
          if (left.length > 0) localInFlight.set(key, left);
          else localInFlight.delete(key);
          done.resolve();
        }
      }
      if (!saved) allSaved = false;
      const owned = new Map<string, number>();
      // A guarded list's values count only where its tests hold when history loads, so its save
      // clears only the failures it was sent to retry, never an older edit's.
      const guarded = batch.some((op) => op.op === 'test');
      if (saved && guarded) clearLocalFailures(key, clears);
      batch.forEach((op, i) => {
        const seq = reserved.get(current[i] ?? op)?.seq ?? 0;
        if (saved) {
          if (!guarded) markLocalSaved(key, op, seq);
          return;
        }
        for (const path of markLocalFailed(key, op, seq)) {
          owned.set(path, Math.max(owned.get(path) ?? 0, seq));
        }
      });
      if (!saved) {
        if (owned.size > 0 && batch.some((op) => op.op === 'test')) {
          failedLocalGuards.set(key, [
            ...(failedLocalGuards.get(key) ?? []),
            { ops: batch, owned },
          ]);
        }
        // A newer failure takes its paths over from older guarded lists.
        pruneLocalGuards(key);
        // Shown as it was sent (so its tests see what they checked), then the later edits it
        // touched, so they stay on top.
        if (refused && onNotSaved) {
          onNotSaved(
            batch,
            newerLocalOps(
              key,
              batch,
              batch.map((op, i) => reserved.get(current[i] ?? op)?.seq ?? 0),
            ),
          );
        }
      }
    }
    return allSaved;
  };

  // The block as it shows now (with its unsaved local edits), in its own thread.
  const currentLocalBlock = (
    threadId: string,
    turnId: string,
    blockId: string,
  ): GenUiBlockState | undefined =>
    threadId === activeThreadId()
      ? genUiBlocksForTurn(turnId).find((b) => b.blockId === blockId)
      : liveGenUiByTurn()
          .get(turnId)
          ?.find((b) => b.blockId === blockId && b.threadId === threadId);

  // Shows local ops on the block where it is now: the open thread's block, or a closed thread's
  // cached live block (which would win over its hydrated state on return). With neither, ops kept
  // for that thread's next hydration when `keep` is set. False when they could not be shown.
  const showLocalOps = (
    threadId: string | null | undefined,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
    keep: boolean,
  ): boolean => {
    if (!threadId || threadId === activeThreadId()) {
      updateLiveGenUiBlock(turnId, blockId, (existing) => applyLocalPatchesToBlock(existing, ops));
      return true;
    }
    const isBlock = (b: GenUiBlockState): boolean =>
      b.blockId === blockId && b.threadId === threadId;
    if (liveGenUiByTurn().get(turnId)?.some(isBlock)) {
      setLiveGenUiByTurn((prev) =>
        new Map(prev).set(
          turnId,
          (prev.get(turnId) ?? []).map((b) => (isBlock(b) ? applyLocalPatchesToBlock(b, ops) : b)),
        ),
      );
      return true;
    }
    if (!keep) return false;
    const pending = deferredLiveOps.get(threadId) ?? [];
    pending.push({ turnId, blockId, ops });
    deferredLiveOps.set(threadId, pending);
    return true;
  };
  // Every path of `ops` lies at or below a whole value already kept (outside a guarded list) for
  // the block's next hydration, so replaying them after it gives the same result whether or not
  // history has them.
  const coveredByDeferred = (
    threadId: string,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
  ): boolean => {
    const kept = (deferredLiveOps.get(threadId) ?? [])
      .filter(
        (e) =>
          e.turnId === turnId && e.blockId === blockId && !e.ops.some((op) => op.op === 'test'),
      )
      .flatMap((e) => e.ops)
      .filter((op) => op.op !== 'remove' && setsWholeValue(op))
      .map((op) => op.path);
    return opPaths(ops).every((path) => kept.some((whole) => isSameOrBelow(path, whole)));
  };

  const dispatchUiLocalPatch = async (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }): Promise<boolean> => {
    const safePatches = input.patches.filter(
      (op) =>
        (op.path === '/state' || op.path.startsWith('/state/')) &&
        ((op.op !== 'move' && op.op !== 'copy') ||
          op.from === '/state' ||
          op.from.startsWith('/state/')),
    );
    if (safePatches.length === 0) return true;
    const threadId = input.threadId ?? activeThreadId();
    // History loaded later may already hold a closed thread's ops, so they are kept for it only
    // when applying them again gives the same result: a list of whole values, or a list whose every
    // path lies under a whole value kept before it. Others (a guarded list, an append, an insert,
    // `move`, `copy`) wait for history, or are shown once the engine refuses them, since history
    // then cannot hold them.
    const repeatable =
      safePatches.every(setsWholeValue) ||
      (threadId != null && coveredByDeferred(threadId, input.turnId, input.blockId, safePatches));
    // A list whose tests fail on the block it is shown on changes nothing there.
    const shownOn = threadId ? currentLocalBlock(threadId, input.turnId, input.blockId) : undefined;
    const applied =
      !shownOn ||
      !safePatches.some((op) => op.op === 'test') ||
      applyLocalPatchesToBlock(shownOn, safePatches).state !== shownOn.state;
    if (shownOn && safePatches.some((op) => op.op === 'test')) {
      const checkpoint = new Map<string, { readonly found: boolean; readonly value: unknown }>();
      for (const path of safePatches.flatMap(changedPaths)) {
        if (!checkpoint.has(path)) checkpoint.set(path, readBlockStateAt(shownOn, path));
      }
      for (const op of safePatches) guardCheckpoints.set(op, checkpoint);
    }
    const onNotSaved = showLocalOps(threadId, input.turnId, input.blockId, safePatches, repeatable)
      ? undefined
      : (batch: readonly JsonPatchOp[], newer: readonly LocalOpEntry[]): void => {
          const shown = threadId
            ? currentLocalBlock(threadId, input.turnId, input.blockId)
            : undefined;
          if (shown) {
            // Each later edit's value as it shows now, set again over the refused list.
            const keep = newer.map(({ op }): JsonPatchOp => {
              const found = readBlockStateAt(shown, op.path);
              return found.found
                ? { op: 'add', path: op.path, value: found.value }
                : { op: 'remove', path: op.path };
            });
            showLocalOps(threadId, input.turnId, input.blockId, batch, true);
            if (keep.length > 0) showLocalOps(threadId, input.turnId, input.blockId, keep, true);
            return;
          }
          showLocalOps(threadId, input.turnId, input.blockId, batch, true);
          // Each with its own tests, so a later edit that history skips is skipped here too.
          for (const { op, tests } of newer) {
            showLocalOps(threadId, input.turnId, input.blockId, [...tests, op], true);
          }
        };
    if (!threadId || !ipc.submitUiInteraction) return true;
    const key = localBlockKey(threadId, input.turnId, input.blockId);
    const reserved = reserveLocalOps(key, slotsFor(safePatches), applied);
    return sendLocalOps(
      threadId,
      input.turnId,
      input.blockId,
      safePatches,
      reserved,
      undefined,
      onNotSaved,
    );
  };

  return { sendLocalOps, currentLocalBlock, dispatchUiLocalPatch };
}

export type LocalSaves = ReturnType<typeof createLocalSaves>;
