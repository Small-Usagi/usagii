import type { JsonPatchOp } from '@usagii/shared';
import { readBlockStateAt } from '../genui-store';
import { changedPaths, isSameOrBelow, type LocalOpLedger, localBlockKey } from './genui-local-ops';
import type { LocalSaves } from './genui-local-save';
import type { ChatState } from './state';

/**
 * @primitive createLocalRetry
 * @invariants
 * - Sends a block's current values at the paths that failed, never the old ops; a list with a `test` op goes again
 *   as it was, followed by the current values it changed.
 * - One retry per block at a time; a failed path keeps its warning until it is saved.
 * @consumers `createChatSession`
 */
export function createLocalRetry(deps: {
  readonly state: ChatState;
  readonly ledger: LocalOpLedger;
  readonly saves: LocalSaves;
}) {
  const { activeThreadId } = deps.state;
  const {
    failedLocalOps,
    failedLocalGuards,
    retryValueOps,
    guardCheckpoints,
    savedLocalSeq,
    slotsFor,
    reserveLocalOps,
    savedAtOrAbove,
    guardOwns,
  } = deps.ledger;
  const { currentLocalBlock, sendLocalOps } = deps.saves;
  const retryingLocal = new Set<string>();

  const retryUiLocalSave = async (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
  }): Promise<boolean> => {
    const threadId = input.threadId ?? activeThreadId();
    if (!threadId) return true;
    const key = localBlockKey(threadId, input.turnId, input.blockId);
    const failed = failedLocalOps.get(key);
    if (!failed || failed.size === 0) return true;
    // The failed paths stay (and so does the warning) until each one saves; a second Retry while
    // this one is in flight does nothing.
    if (retryingLocal.has(key)) return false;
    const block = currentLocalBlock(threadId, input.turnId, input.blockId);
    if (!block) return false;
    retryingLocal.add(key);
    try {
      // Values at, above or below the read path that it leaves out (a later guarded list's, sent
      // behind that list's own tests), nearest list last. Each is set back to what it held just
      // before that list, so the parent's save keeps what that list's tests check; one whose
      // earlier value is not known is removed below the path, and leaves the path itself unsent.
      // `seq` is the list's failure there: a save newer than it (at, above or below that value)
      // has replaced that list's write, so the saved value is kept. This is checked again each
      // time the value is read, so a save that lands while Retry waits is kept too.
      type Checkpoint = { readonly found: boolean; readonly value: unknown };
      type LeftOut = {
        readonly path: string;
        readonly before: Checkpoint | undefined;
        readonly seq: number | undefined;
      };
      const leftOut = new WeakMap<JsonPatchOp, readonly LeftOut[]>();
      const keysBelow = (path: string, below: string): string[] =>
        below === path
          ? []
          : below
              .slice(path.length + 1)
              .split('/')
              .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
      // Only a value's own keys are followed, never one it inherits.
      const ownChild = (parent: unknown, k: string): Checkpoint =>
        parent !== null && typeof parent === 'object' && Object.hasOwn(parent, k)
          ? { found: true, value: (parent as Record<string, unknown>)[k] }
          : { found: false, value: undefined };
      const descend = (from: Checkpoint | undefined, keys: readonly string[]) => {
        let found = from;
        for (const k of keys) if (found?.found) found = ownChild(found.value, k);
        return found;
      };
      // Sets (or removes, where `to` is missing or not known) the value at `keys` inside `root`.
      const place = (root: unknown, keys: readonly string[], to: Checkpoint | undefined): void => {
        const parentKeys = keys.slice(0, -1);
        const last = keys.at(-1);
        let parent: unknown = root;
        for (const k of parentKeys) parent = ownChild(parent, k).value;
        if (last === undefined || parent === null || typeof parent !== 'object') return;
        const own = Object.hasOwn(parent, last);
        if (Array.isArray(parent)) {
          // An index only, and only one the array holds.
          if (!own || !/^(0|[1-9]\d*)$/.test(last)) return;
          if (to?.found) parent[Number(last)] = structuredClone(to.value);
          else parent.splice(Number(last), 1);
        } else if (to?.found) {
          // Set as an own key (even where the later list removed it), never through a setter.
          Object.defineProperty(parent, last, {
            value: structuredClone(to.value),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else if (own) {
          delete (parent as Record<string, unknown>)[last];
        }
      };
      // Saves (with their seq) of values strictly below `path`.
      const savedBelow = (path: string): [string, number][] => {
        const prefix = `${key} ${path}/`;
        return [...savedLocalSeq]
          .filter(([saved]) => saved.startsWith(prefix))
          .map(([saved, seq]) => [saved.slice(key.length + 1), seq]);
      };
      const replaced = (o: LeftOut): boolean =>
        o.seq === undefined || savedAtOrAbove(key, o.path) > o.seq;
      // The value at `path` as the parent's save should leave it (undefined: not known).
      const resolve = (path: string, omit: readonly LeftOut[]): Checkpoint | undefined => {
        const latest = currentLocalBlock(threadId, input.turnId, input.blockId) ?? block;
        const read = readBlockStateAt(latest, path);
        let found: Checkpoint | undefined = read.found
          ? { found: true, value: omit.length > 0 ? structuredClone(read.value) : read.value }
          : read;
        for (const o of omit) {
          if (replaced(o)) continue;
          if (isSameOrBelow(path, o.path)) {
            // Left out at or above the path: the path holds what it held before that list.
            const before = descend(o.before, keysBelow(o.path, path));
            found = before?.found ? { found: true, value: structuredClone(before.value) } : before;
          } else if (found?.found) {
            place(found.value, keysBelow(path, o.path), o.before);
          } else {
            continue;
          }
          // A value below it saved after that list keeps what it was saved as (with what lists
          // newer than that save changed there left out in turn).
          const seq = o.seq ?? 0;
          for (const [saved, savedSeq] of savedBelow(o.path)) {
            if (savedSeq <= seq) continue;
            const newer = omit.filter((n) => n.seq !== undefined && n.seq > savedSeq);
            if (isSameOrBelow(path, saved)) {
              found = resolve(path, newer);
            } else if (isSameOrBelow(saved, path) && found?.found) {
              place(found.value, keysBelow(path, saved), resolve(saved, newer));
            }
          }
        }
        return found;
      };
      const valueAt = (path: string, omit: readonly LeftOut[] = []): JsonPatchOp | undefined => {
        const found = resolve(path, omit);
        // A later list's value with no known checkpoint is left to that list alone.
        if (!found) return undefined;
        const op: JsonPatchOp = found.found
          ? { op: 'add', path, value: found.value }
          : { op: 'remove', path };
        retryValueOps.add(op);
        if (omit.length > 0) leftOut.set(op, omit);
        return op;
      };
      // Only the current values are read again before each batch; a guarded list's own ops go as
      // they were.
      const refresh = (op: JsonPatchOp): JsonPatchOp =>
        retryValueOps.has(op) ? (valueAt(op.path, leftOut.get(op)) ?? op) : op;
      const outermost = (all: readonly string[]): string[] => {
        const unique = [...new Set(all)];
        return unique.filter(
          (path) => !unique.some((other) => other !== path && isSameOrBelow(path, other)),
        );
      };
      // Each guarded list that still owns a failed path goes as one save: its own ops in their
      // order, then the current value of each value they changed.
      const guards = failedLocalGuards.get(key) ?? [];
      failedLocalGuards.delete(key);
      const guardedPaths = new Set<string>();
      const replays: JsonPatchOp[][] = [];
      const ownedBy: string[][] = [];
      const carriedBy: string[][] = [];
      // Each list's own checkpoints: what each value it changes held just before it.
      const checkpointsBy: Map<string, Checkpoint>[] = [];
      // Each list's failure at each value it changed.
      const seqsBy: ReadonlyMap<string, number>[] = [];
      for (const guard of guards) {
        const own = [...guard.owned.keys()].filter(
          (path) => guardOwns(key, guard, path) && !guardedPaths.has(path),
        );
        if (own.length === 0) continue;
        for (const path of own) guardedPaths.add(path);
        const replay = guard.ops.filter((op) => !retryValueOps.has(op));
        replays.push(replay);
        // Values an earlier Retry carried in this list are carried again, read afresh.
        carriedBy.push(guard.ops.filter((op) => retryValueOps.has(op)).map((op) => op.path));
        ownedBy.push(own);
        const checkpoints = new Map<string, Checkpoint>();
        for (const op of replay) {
          for (const [path, before] of guardCheckpoints.get(op) ?? []) {
            if (!checkpoints.has(path)) checkpoints.set(path, before);
          }
        }
        checkpointsBy.push(checkpoints);
        seqsBy.push(guard.owned);
      }
      // The other failed paths, outermost only: each carries the current value of everything below.
      // One at or above a value a guarded list changed would carry that list's value past its test,
      // so it goes in that list's save instead, after the test.
      let rest = outermost([...failed.keys()].filter((path) => !guardedPaths.has(path)));
      const changedBy = replays.map((replay) => replay.flatMap(changedPaths));
      // Each list goes with the failures (path and seq) its save stands for, cleared once it saves.
      const lists: { ops: JsonPatchOp[]; clears?: Map<string, number> }[] = replays.map(
        (replay, i) => {
          const changed = changedBy[i] ?? [];
          const above = rest.filter((path) => changed.some((c) => isSameOrBelow(c, path)));
          rest = rest.filter((path) => !above.includes(path));
          // A value this list carries leaves out what later guarded lists changed at, above or
          // below it, each set back to that list's own checkpoint (the nearest later list's wins,
          // so it is applied last), so each of those values is saved only where its own list's
          // tests hold. Lists sent before this one have already saved theirs, so only later lists'
          // values are left out.
          const tail = outermost([...changed, ...(carriedBy[i] ?? []), ...above]).flatMap(
            (path) => {
              const omit: LeftOut[] = [];
              for (let j = changedBy.length - 1; j > i; j--) {
                for (const at of new Set(changedBy[j] ?? [])) {
                  if (!isSameOrBelow(at, path) && !isSameOrBelow(path, at)) continue;
                  omit.push({
                    path: at,
                    before: checkpointsBy[j]?.get(at),
                    seq: seqsBy[j]?.get(at),
                  });
                }
              }
              const op = valueAt(path, omit);
              return op ? [op] : [];
            },
          );
          const clears = new Map<string, number>();
          for (const [path, seq] of failed) {
            if (above.includes(path) || ownedBy[i]?.includes(path)) clears.set(path, seq);
          }
          // Read again just before the save, so it carries any edit saved while this list waited;
          // dropped there if the list's own last write sets that same value.
          return { ops: [...replay, ...tail], clears };
        },
      );
      if (rest.length > 0) lists.push({ ops: rest.flatMap((path) => valueAt(path) ?? []) });
      let allSaved = true;
      for (const { ops, clears } of lists) {
        const reserved = reserveLocalOps(key, slotsFor(ops));
        if (
          !(await sendLocalOps(
            threadId,
            input.turnId,
            input.blockId,
            ops,
            reserved,
            refresh,
            undefined,
            clears,
          ))
        ) {
          allSaved = false;
        }
      }
      return allSaved;
    } finally {
      retryingLocal.delete(key);
    }
  };

  return { retryUiLocalSave };
}
