import type { JsonPatchOp } from '@usagii/shared';
import { createSyncedSignal } from '../sync-signal';
import type { ChatState } from './state';

export const localBlockKey = (threadId: string, turnId: string, blockId: string): string =>
  `${threadId} ${turnId} ${blockId}`;
export const isSameOrBelow = (path: string, ancestor: string): boolean =>
  path === ancestor || path.startsWith(`${ancestor}/`);
export const opPaths = (ops: readonly JsonPatchOp[]): string[] =>
  ops.flatMap((op) => (op.op === 'move' || op.op === 'copy' ? [op.path, op.from] : [op.path]));

// An `add` at an array index or `-` inserts (and shifts items) rather than setting one value,
// so it gets a slot of its own; a numeric object key is treated the same, which only sends more.
const setsOneValue = (op: JsonPatchOp): boolean =>
  op.op === 'replace' || (op.op === 'add' && !/\/(-|\d+)$/.test(op.path));

// The path whose whole value Retry sends for a path an op changed: cut at the first array index
// or append (`-`), so a list is always sent whole and an insert or append is never repeated. A
// numeric object key is cut there too, which only sends a larger value.
const wholeValuePath = (path: string): string => {
  const segments = path.split('/');
  const cut = segments.findIndex((seg, i) => i > 0 && (seg === '-' || /^\d+$/.test(seg)));
  return cut < 0 ? path : segments.slice(0, cut).join('/');
};
export const changedPaths = (op: JsonPatchOp): string[] => {
  if (op.op === 'test') return [];
  const paths = [wholeValuePath(op.path)];
  if (op.op === 'move') paths.push(wholeValuePath(op.from));
  return paths;
};
// A saved op that set the whole value at its path (not a list item or append).
export const setsWholeValue = (op: JsonPatchOp): boolean =>
  (op.op === 'add' || op.op === 'replace' || op.op === 'remove') &&
  wholeValuePath(op.path) === op.path;

export type LocalReservation = { readonly seq: number; readonly slot: string };
// `tests` are the test ops of the op's list (its value counts only where they hold), and
// `applied` is false when the list's tests failed on the block it was shown on.
export type LocalOpEntry = {
  readonly seq: number;
  readonly op: JsonPatchOp;
  readonly tests: readonly JsonPatchOp[];
  readonly applied: boolean;
};

/**
 * @primitive createLocalOpLedger
 * @invariants
 * - The order of every block's local `/state` edits, and which of them the engine has not saved. It sends nothing.
 * - A path counts as failed until a newer save at or above it lands; an older failure never replaces a newer save.
 * @consumers `genui-live.ts`, `genui-local-save.ts`, `genui-local-retry.ts`
 */
export function createLocalOpLedger(life: ChatState['life']) {
  // `/state` paths whose save failed, per block (`threadId turnId blockId`), each with the sequence
  // number of the newest op that failed there. Retry does not resend those ops: it sends the block's
  // current value at each path, so it can never undo, repeat or reorder an edit. Session-owned so a
  // remounted, scrolled-away or other-thread block can still retry; each block's `localSaveError` is
  // derived from it in `genUiBlocksForTurn`.
  const failedLocalOps = new Map<string, Map<string, number>>();
  // Failed lists that held a `test` op, per block: the list as sent, and each failed path it owns
  // with the sequence number it failed at. A path belongs to the newest edit that failed there, so a
  // newer failure (guarded or not) takes it over. Retry sends each list that still owns a path as a
  // single save: its own ops as they were, so every test sees what it saw the first time, then the
  // current value of each value it changed, so the save ends on what the block shows.
  const failedLocalGuards = new Map<
    string,
    { readonly ops: readonly JsonPatchOp[]; readonly owned: ReadonlyMap<string, number> }[]
  >();
  const [failedLocalVersion, setFailedLocalVersion] = createSyncedSignal(0);
  const bumpFailedLocal = (): void => {
    if (!life.disposed) setFailedLocalVersion((v) => v + 1);
  };

  // Newest accepted op for each block slot. A slot is the op's path when the op sets one value
  // (`add` / `replace`, not an array append, no other op of its list at, above or below that path);
  // any other op gets a slot of its own, so it is always sent and kept in order. Reserved when a
  // dispatch or retry accepts its ops, so an op that waits behind an earlier batch is dropped (not
  // sent, not marked failed) once a later edit of the same path has been accepted.
  const localOpSeq = new Map<string, LocalOpEntry>();
  let localOpCounter = 0;
  // Ops Retry made from a block's current value (and not from an edit), so a guarded list that
  // fails again is replayed from its own ops, without them.
  const retryValueOps = new WeakSet<JsonPatchOp>();
  // For each op of a guarded list, what each value the list changes held on the block just before
  // the list was shown, so Retry can save a parent around that list without its newer value.
  const guardCheckpoints = new WeakMap<
    JsonPatchOp,
    ReadonlyMap<string, { readonly found: boolean; readonly value: unknown }>
  >();
  // Saves in flight, per block, with the paths their ops touch. A save waits for every one in flight
  // that touches the same value, at, above or below it, so saves of one value (an edit, a Retry)
  // reach the engine in the order they were made and the newest is recorded last.
  const localInFlight = new Map<
    string,
    { readonly paths: readonly string[]; readonly settled: Promise<void> }[]
  >();
  const overlappingFlights = (key: string, ops: readonly JsonPatchOp[]): Promise<void>[] => {
    const mine = opPaths(ops);
    return (localInFlight.get(key) ?? [])
      .filter((flight) =>
        flight.paths.some((a) => mine.some((b) => isSameOrBelow(a, b) || isSameOrBelow(b, a))),
      )
      .map((flight) => flight.settled);
  };
  // Newest saved op that set the whole value at a path, per `key path`; a failure of an older op at
  // or below that path is not recorded, since that save already carried the newer value.
  const savedLocalSeq = new Map<string, number>();

  const slotsFor = (
    ops: readonly JsonPatchOp[],
  ): { readonly op: JsonPatchOp; readonly slot: string }[] =>
    ops.map((op) => {
      const alone =
        setsOneValue(op) &&
        ops.every(
          (other) =>
            other === op ||
            (!isSameOrBelow(other.path, op.path) && !isSameOrBelow(op.path, other.path)),
        );
      return { op, slot: alone ? op.path : `${op.path}#${++localOpCounter}` };
    });

  const reserveLocalOps = (
    key: string,
    entries: readonly { readonly op: JsonPatchOp; readonly slot: string }[],
    applied = true,
  ): Map<JsonPatchOp, LocalReservation> => {
    const reserved = new Map<JsonPatchOp, LocalReservation>();
    const tests = entries.map((e) => e.op).filter((op) => op.op === 'test');
    for (const { op, slot } of entries) {
      const seq = ++localOpCounter;
      localOpSeq.set(`${key} ${slot}`, { seq, op, tests, applied });
      reserved.set(op, { seq, slot });
    }
    return reserved;
  };
  const isCurrentLocalOp = (key: string, reservation: LocalReservation | undefined): boolean =>
    reservation !== undefined &&
    localOpSeq.get(`${key} ${reservation.slot}`)?.seq === reservation.seq;
  // Whole values the block's later edits set at, above or below what `ops` changed, oldest first,
  // each with its list's tests: kept on top of a refused list once it is shown. An edit whose tests
  // failed where it was shown changed nothing, so it is left out.
  const newerLocalOps = (
    key: string,
    ops: readonly JsonPatchOp[],
    seqs: readonly number[],
  ): LocalOpEntry[] =>
    [...localOpSeq]
      .filter(
        ([slotKey, entry]) =>
          slotKey.startsWith(`${key} `) &&
          entry.applied &&
          setsWholeValue(entry.op) &&
          ops.some(
            (op, i) =>
              op.op !== 'test' &&
              entry.seq > (seqs[i] ?? 0) &&
              opPaths([op]).some(
                (path) => isSameOrBelow(path, entry.op.path) || isSameOrBelow(entry.op.path, path),
              ),
          ),
      )
      .map(([, entry]) => entry)
      .sort((a, b) => a.seq - b.seq);

  const savedAtOrAbove = (key: string, path: string): number => {
    let newest = 0;
    const segments = path.split('/');
    for (let i = 2; i <= segments.length; i += 1) {
      newest = Math.max(newest, savedLocalSeq.get(`${key} ${segments.slice(0, i).join('/')}`) ?? 0);
    }
    return newest;
  };

  const markLocalSaved = (key: string, op: JsonPatchOp, seq: number): void => {
    if (!setsWholeValue(op)) return;
    const savedKey = `${key} ${op.path}`;
    savedLocalSeq.set(savedKey, Math.max(savedLocalSeq.get(savedKey) ?? 0, seq));
    const failed = failedLocalOps.get(key);
    if (!failed) return;
    let changed = false;
    for (const [path, failedSeq] of [...failed]) {
      if (failedSeq < seq && isSameOrBelow(path, op.path)) {
        failed.delete(path);
        changed = true;
      }
    }
    if (!changed) return;
    if (failed.size === 0) failedLocalOps.delete(key);
    pruneLocalGuards(key);
    bumpFailedLocal();
  };
  // Clears the failures named in `clears` (path to the failure's seq) that no newer one replaced.
  const clearLocalFailures = (
    key: string,
    clears: ReadonlyMap<string, number> | undefined,
  ): void => {
    const failed = failedLocalOps.get(key);
    if (!failed || !clears) return;
    let changed = false;
    for (const [path, seq] of clears) {
      if (failed.get(path) === seq) {
        failed.delete(path);
        changed = true;
      }
    }
    if (!changed) return;
    if (failed.size === 0) failedLocalOps.delete(key);
    pruneLocalGuards(key);
    bumpFailedLocal();
  };
  // A guarded list owns a failed path while that path's newest failure is its own.
  const guardOwns = (
    key: string,
    guard: { readonly owned: ReadonlyMap<string, number> },
    path: string,
  ): boolean => {
    const seq = failedLocalOps.get(key)?.get(path);
    return seq !== undefined && seq === guard.owned.get(path);
  };
  // Drops guarded lists that no longer own a failed path.
  const pruneLocalGuards = (key: string): void => {
    const guards = failedLocalGuards.get(key);
    if (!guards) return;
    const left = guards.filter((g) => [...g.owned.keys()].some((path) => guardOwns(key, g, path)));
    if (left.length > 0) failedLocalGuards.set(key, left);
    else failedLocalGuards.delete(key);
  };
  const markLocalFailed = (key: string, op: JsonPatchOp, seq: number): string[] => {
    const recorded: string[] = [];
    for (const path of changedPaths(op)) {
      if (savedAtOrAbove(key, path) > seq) continue;
      let failed = failedLocalOps.get(key);
      if (!failed) {
        failed = new Map();
        failedLocalOps.set(key, failed);
      }
      failed.set(path, Math.max(failed.get(path) ?? 0, seq));
      recorded.push(path);
    }
    if (recorded.length > 0) bumpFailedLocal();
    return recorded;
  };
  // A value Retry read from the block (read again just before its save) that the list's own last
  // write there already sets, so sending it again would only add bytes and ops.
  const repeatsOwnWrite = (op: JsonPatchOp, before: readonly JsonPatchOp[]): boolean => {
    if (!retryValueOps.has(op)) return false;
    const last = before.findLast(
      (prev) =>
        prev.op !== 'test' &&
        opPaths([prev]).some((p) => isSameOrBelow(p, op.path) || isSameOrBelow(op.path, p)),
    );
    if (!last || last.path !== op.path || !setsWholeValue(last)) return false;
    if (op.op === 'remove' || last.op === 'remove') return op.op === last.op;
    // A `replace` does nothing where the value is missing (as in history that lacks it), unless an
    // earlier `add` of the list set that value and nothing removed it since.
    if (last.op === 'replace') {
      const i = before.lastIndexOf(last);
      const setter = before
        .slice(0, i)
        .findLast(
          (prev) =>
            prev.op !== 'test' &&
            opPaths([prev]).some((p) => isSameOrBelow(p, op.path) || isSameOrBelow(op.path, p)),
        );
      if (setter?.op !== 'add' || setter.path !== op.path) return false;
    } else if (last.op !== 'add') return false;
    return (
      'value' in last && 'value' in op && JSON.stringify(last.value) === JSON.stringify(op.value)
    );
  };

  return {
    failedLocalOps,
    failedLocalGuards,
    failedLocalVersion,
    retryValueOps,
    guardCheckpoints,
    localInFlight,
    savedLocalSeq,
    overlappingFlights,
    slotsFor,
    reserveLocalOps,
    isCurrentLocalOp,
    newerLocalOps,
    savedAtOrAbove,
    markLocalSaved,
    clearLocalFailures,
    guardOwns,
    pruneLocalGuards,
    markLocalFailed,
    repeatsOwnWrite,
  };
}

export type LocalOpLedger = ReturnType<typeof createLocalOpLedger>;
