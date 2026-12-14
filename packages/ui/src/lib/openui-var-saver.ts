import { GENUI_MAX_JSON_BYTES, type JsonPatchOp } from '@usagii/shared';

/** Block state path that holds a live OpenUI block's `$variables`. */
export const OPENUI_VARS_PATH = '/state/openuiVars';

/**
 * Room left for the rest of a `local` UI interaction (thread, turn, block and action ids, keys and
 * brackets) under {@link GENUI_MAX_JSON_BYTES}. The ids are bounded, so 1 KiB is generous.
 */
const INTERACTION_ENVELOPE_BYTES = 1024;

/** Most UTF-8 bytes one saved batch of patches may take. */
export const OPENUI_VAR_SAVE_BUDGET_BYTES = GENUI_MAX_JSON_BYTES - INTERACTION_ENVELOPE_BYTES;

/** Most ops one GenUI patch list may hold (`UiInteractionSubmitSchema`). */
export const MAX_OPS_PER_BATCH = 128;

/** How long a text edit waits for the next keystroke before it is saved. */
export const OPENUI_TEXT_SAVE_DEBOUNCE_MS = 400;

const encoder = new TextEncoder();

/** UTF-8 byte length of a value's JSON form. */
export function jsonByteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? 'null').length;
}

/** Escapes one RFC 6901 JSON Pointer segment (`~` → `~0`, `/` → `~1`). */
export function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** The `$variables` among `vars` whose save op alone would be over `budgetBytes`, sorted. */
export function oversizeVarNames(
  vars: Readonly<Record<string, unknown>> | undefined,
  budgetBytes: number = OPENUI_VAR_SAVE_BUDGET_BYTES,
): string[] {
  if (!vars) return [];
  return Object.keys(vars)
    .filter((name) => varOpBytes(name, vars[name]) + 2 > budgetBytes)
    .sort();
}

/** UTF-8 bytes of one variable's save op, plus the comma that joins it to a patch list. */
function varOpBytes(name: string, value: unknown): number {
  return (
    jsonByteLength({
      op: 'add',
      path: `${OPENUI_VARS_PATH}/${escapePointerSegment(name)}`,
      value,
    }) + 1
  );
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Splits `/state` patches into batches that each fit one `local` UI interaction: at most
 * {@link MAX_OPS_PER_BATCH} ops and `budgetBytes` UTF-8 bytes of JSON. Order is kept. An op that is
 * over budget on its own still gets a batch of its own, so the caller sees the rejection.
 */
export function packPatchBatches(
  ops: readonly JsonPatchOp[],
  budgetBytes: number = OPENUI_VAR_SAVE_BUDGET_BYTES,
): JsonPatchOp[][] {
  const batches: JsonPatchOp[][] = [];
  let batch: JsonPatchOp[] = [];
  // `[]` plus one comma per op.
  let batchBytes = 2;
  for (const op of ops) {
    const bytes = jsonByteLength(op) + 1;
    if (
      batch.length > 0 &&
      (batchBytes + bytes > budgetBytes || batch.length >= MAX_OPS_PER_BATCH)
    ) {
      batches.push(batch);
      batch = [];
      batchBytes = 2;
    }
    batch.push(op);
    batchBytes += bytes;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Options for {@link createOpenUiVarSaver}. */
export interface OpenUiVarSaverOptions {
  /** `$variables` already saved for the block, or `undefined` when the block has none yet. */
  readonly initial: Readonly<Record<string, unknown>> | undefined;
  /**
   * Sends one batch of `/state` patches. Failed saves are the sender's to keep and retry (the chat
   * session does, so they outlive this saver); the result is ignored.
   */
  readonly send: (patches: readonly JsonPatchOp[]) => unknown;
  /**
   * Called whenever the set of variables too large to save changes. It starts as the initial
   * variables that are too large ({@link oversizeVarNames}), without a call.
   */
  readonly onOversizeChange?: (names: readonly string[]) => void;
  /** Byte budget for one batch; defaults to {@link OPENUI_VAR_SAVE_BUDGET_BYTES}. */
  readonly budgetBytes?: number;
  /** Debounce for text edits; defaults to {@link OPENUI_TEXT_SAVE_DEBOUNCE_MS}. */
  readonly textDebounceMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

/** Handle returned by {@link createOpenUiVarSaver}. */
export interface OpenUiVarSaver {
  /** Records the renderer's latest full `$variables` snapshot and schedules saves for what changed. */
  update(next: Readonly<Record<string, unknown>>): void;
  /** Saves every variable that is waiting, now. */
  flush(): void;
  /**
   * Stops the debounce timer and saves what is waiting on the next microtask (so a component
   * cleanup never writes state synchronously). No further `onOversizeChange` calls are made.
   */
  dispose(): void;
}

/**
 * Saves a live OpenUI block's `$variables` one variable at a time, so one large value can never
 * push the others over the GenUI interaction limit.
 *
 * - Each changed variable becomes its own `add` op at `/state/openuiVars/<name>`; ops are
 *   packed into batches under the byte budget. A variable whose op alone is over budget is sent in
 *   a batch of its own (so the sender records that save as failed and never resends an older value)
 *   and is reported through `onOversizeChange` until it shrinks.
 * - Text edits wait {@link OPENUI_TEXT_SAVE_DEBOUNCE_MS} for the next keystroke; any other change
 *   saves at once (and takes waiting text with it).
 * - A field `add` creates a missing `openuiVars` object (JSON Patch `add` here creates parents), so
 *   no op ever carries the whole snapshot.
 */
export function createOpenUiVarSaver(options: OpenUiVarSaverOptions): OpenUiVarSaver {
  const budget = options.budgetBytes ?? OPENUI_VAR_SAVE_BUDGET_BYTES;
  const debounceMs = options.textDebounceMs ?? OPENUI_TEXT_SAVE_DEBOUNCE_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let latest: Record<string, unknown> = { ...(options.initial ?? {}) };
  let timer: unknown;
  const waiting = new Set<string>();
  let oversize: readonly string[] = oversizeVarNames(options.initial, budget);
  let disposed = false;

  const setOversize = (names: readonly string[]): void => {
    const sorted = [...names].sort();
    if (sorted.length === oversize.length && sorted.every((name, i) => name === oversize[i])) {
      return;
    }
    oversize = sorted;
    if (!disposed) options.onOversizeChange?.(sorted);
  };

  const cancelTimer = (): void => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const opFor = (name: string): JsonPatchOp => ({
    op: 'add',
    path: `${OPENUI_VARS_PATH}/${escapePointerSegment(name)}`,
    value: latest[name],
  });

  const run = (patches: readonly JsonPatchOp[]): Promise<unknown> => {
    try {
      return Promise.resolve(options.send(patches));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const flushNow = (): void => {
    cancelTimer();
    if (waiting.size === 0) return;
    const names = [...waiting];
    waiting.clear();

    const tooLarge = new Set(oversize);
    const ops: JsonPatchOp[] = [];
    for (const name of names) {
      const op = opFor(name);
      if (varOpBytes(name, latest[name]) + 2 > budget) tooLarge.add(name);
      else tooLarge.delete(name);
      // A value too large to save still goes out, in a batch of its own: the sender keeps it as
      // the field's failed save (replacing any older one), and the other fields are not held up.
      ops.push(op);
    }
    setOversize([...tooLarge]);
    for (const batch of packPatchBatches(ops, budget)) {
      void run(batch).catch(() => undefined);
    }
  };

  return {
    update(next) {
      let textOnly = true;
      let changed = false;
      // Variables that leave the snapshot are not removed from saved state: the renderer always
      // reports every declared variable, so a missing one only means the program is still streaming.
      for (const [name, value] of Object.entries(next)) {
        if (Object.hasOwn(latest, name) && sameJson(latest[name], value)) continue;
        changed = true;
        waiting.add(name);
        if (typeof value !== 'string') textOnly = false;
      }
      latest = { ...latest, ...next };
      if (!changed) return;
      if (textOnly) {
        cancelTimer();
        timer = setTimer(() => {
          timer = undefined;
          flushNow();
        }, debounceMs);
        return;
      }
      flushNow();
    },
    flush: flushNow,
    dispose() {
      disposed = true;
      cancelTimer();
      if (waiting.size > 0) queueMicrotask(flushNow);
    },
  };
}
