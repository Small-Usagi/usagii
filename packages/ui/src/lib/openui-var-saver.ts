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
const MAX_OPS_PER_BATCH = 128;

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
   * Sends one batch of `/state` patches. Return (or resolve) `false` when it was not saved; any
   * other result, including none, counts as saved. Failed per-field saves are the sender's to keep
   * and retry (the chat session does, so they outlive this saver); the saver itself only resends
   * the batch that creates the `openuiVars` object.
   */
  readonly send: (patches: readonly JsonPatchOp[]) => unknown;
  /** Called whenever the set of variables too large to save changes. */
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
 *   packed into batches under the byte budget. A variable whose op alone is over budget is not sent
 *   and is reported through `onOversizeChange` until it shrinks.
 * - Text edits wait {@link OPENUI_TEXT_SAVE_DEBOUNCE_MS} for the next keystroke; any other change
 *   saves at once (and takes waiting text with it).
 * - While the block has no saved `openuiVars` object, the first batch creates it with one `add` of
 *   the parent object, and nothing else is sent until that batch settles.
 */
export function createOpenUiVarSaver(options: OpenUiVarSaverOptions): OpenUiVarSaver {
  const budget = options.budgetBytes ?? OPENUI_VAR_SAVE_BUDGET_BYTES;
  const debounceMs = options.textDebounceMs ?? OPENUI_TEXT_SAVE_DEBOUNCE_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let latest: Record<string, unknown> = { ...(options.initial ?? {}) };
  let parentSaved = options.initial !== undefined;
  let parentInFlight = false;
  let timer: unknown;
  const waiting = new Set<string>();
  let oversize: readonly string[] = [];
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
    if (parentInFlight || waiting.size === 0) return;
    const names = [...waiting];
    waiting.clear();

    const tooLarge = new Set(oversize);
    type Entry = { readonly name: string; readonly op: JsonPatchOp };
    const entries: Entry[] = [];
    for (const name of names) {
      const op = opFor(name);
      // Each op is joined to the array with one comma.
      const bytes = jsonByteLength(op) + 1;
      if (bytes + 2 > budget) {
        tooLarge.add(name);
        continue;
      }
      tooLarge.delete(name);
      entries.push({ name, op });
    }
    setOversize([...tooLarge]);
    if (entries.length === 0) return;

    if (!parentSaved) {
      // Create the parent object with as many present variables as fit in one op.
      const value: Record<string, unknown> = {};
      const sent: string[] = [];
      let bytes = jsonByteLength({ op: 'add', path: OPENUI_VARS_PATH, value: {} }) + 2;
      for (const entry of entries) {
        if (entry.op.op !== 'add') continue;
        const extra = jsonByteLength(entry.name) + jsonByteLength(entry.op.value) + 2;
        if (bytes + extra > budget) {
          waiting.add(entry.name);
          continue;
        }
        bytes += extra;
        value[entry.name] = entry.op.value;
        sent.push(entry.name);
      }
      parentInFlight = true;
      const result = run([{ op: 'add', path: OPENUI_VARS_PATH, value }]);
      const done = (ok: unknown): void => {
        parentInFlight = false;
        if (ok === false || ok === 'error') {
          for (const name of sent) waiting.add(name);
          return;
        }
        parentSaved = true;
        if (waiting.size > 0) flushNow();
      };
      void result.then(done, () => done('error'));
      return;
    }

    for (const batch of packPatchBatches(
      entries.map((entry) => entry.op),
      budget,
    )) {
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
