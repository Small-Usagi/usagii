import type { ContextItem } from '@usagii/shared';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { ContextItemsIpc, PayloadOf } from '../../lib/engine-ipc';

type ItemsList = PayloadOf<'context.items.list.result'>;
export type PruneOptions = Partial<
  Pick<
    PayloadOf<'context.item.exclude'>,
    'forceUnpin' | 'confirmRootGoal' | 'applyNow' | 'recallPolicy'
  >
>;

export const itemKey = (item: Pick<ContextItem, 'eventId' | 'partKey'>): string =>
  `${item.eventId}:${item.partKey}`;

/**
 * @feature createContextItemsStore
 * @invariants
 * - The list is always the engine's: every change is sent first and the list read again after it.
 * - Changes go out one after another in the order they were made, and several in a row share one
 *   read at the end, of the open chat if any of them was in it. A second change to an item still on its way is dropped; other items are free.
 * - Only the newest read of the open chat is shown; replies for a chat the person left are dropped.
 * - Nothing is read while `hidden`, nor again for a conversation that did not change. Being shown again reads once:
 *   an open turn can have added items without changing `revision`.
 * - `bust` is what the engine said a staged item avoids reading again. It isn't part of the list, so
 *   it is known only for items staged since the pane opened.
 * - `applied` stays until the next change or message, and only shows in the chat it happened in.
 * @consumers `ContextInspectorPane`
 */
export function createContextItemsStore(deps: {
  readonly ipc: () => ContextItemsIpc | undefined;
  readonly threadId: () => string | null;
  readonly hidden: () => boolean;
  /** Changes whenever the conversation did, such as a settled turn. */
  readonly revision: () => readonly string[];
  /** The last compaction; a new one is a new object. */
  readonly compaction: () => unknown;
  readonly onRefused: (reason: string) => void;
}) {
  const [list, setList] = createSignal<ItemsList | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [working, setWorking] = createSignal<ReadonlySet<string>>(new Set());
  const [reseeding, setReseeding] = createSignal(false);
  const [applied, setApplied] = createSignal(false);
  const [busts, setBusts] = createSignal<ReadonlyMap<string, number>>(new Map());
  let request = 0;
  let queued = 0;
  onCleanup(() => {
    request += 1;
  });

  const read = async (threadId: string | null): Promise<void> => {
    const mine = ++request;
    const ipc = untrack(deps.ipc);
    if (!threadId || !ipc) {
      setList(null);
      return;
    }
    try {
      const next = await ipc.listItems(threadId);
      if (mine !== request) return;
      // With the list, so a row never shows its old state with its button free again.
      if (queued === 0) setWorking(new Set<string>());
      setList(next);
      setFailed(false);
    } catch {
      if (mine === request) setFailed(true);
    }
  };

  // One string, so the many updates of a streaming reply that change nothing here stop at the memo.
  const revision = createMemo(() => (deps.hidden() ? null : deps.revision().join()));
  let shown: string | null | undefined;
  let seen: readonly unknown[] = [];
  let wasHidden = false;
  createEffect(
    () => [deps.threadId(), deps.ipc(), revision(), deps.compaction()] as const,
    (now) => {
      const [threadId, , conversation] = now;
      if (conversation === null) {
        wasHidden = true;
        return;
      }
      const same = now.every((part, index) => part === seen[index]);
      if (same && !wasHidden) return;
      wasHidden = false;
      seen = now;
      if (shown !== threadId) {
        shown = threadId;
        setList(null);
        setFailed(false);
        setBusts(new Map());
      }
      if (!same) setApplied(false);
      void read(threadId);
    },
  );

  const isOpen = (threadId: string): boolean => untrack(deps.threadId) === threadId;
  let queue: Promise<void> = Promise.resolve();
  /** The chats changed since the queue was last empty. */
  const changed = new Set<string>();
  type Change = (ipc: ContextItemsIpc, threadId: string) => Promise<void>;
  const change = (run: Change, key?: string): Promise<void> => {
    const ipc = untrack(deps.ipc);
    const threadId = untrack(list)?.threadId;
    if (!ipc || !threadId) return Promise.resolve();
    queued += 1;
    changed.add(threadId);
    if (key !== undefined) setWorking((known) => new Set(known).add(key));
    queue = queue.then(async () => {
      try {
        await run(ipc, threadId);
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        deps.onRefused(typeof code === 'string' ? code : 'context_failed');
      }
      queued -= 1;
      if (queued > 0) return;
      const stale = [...changed].find(isOpen);
      changed.clear();
      if (stale !== undefined) await read(stale);
      if (queued === 0) setWorking(new Set<string>());
    });
    return queue;
  };
  const changeItem = async (item: ContextItem, run: Change): Promise<void> => {
    const key = itemKey(item);
    if (!untrack(working).has(key)) await change(run, key);
  };

  return {
    list,
    failed,
    /** A change to this item is on its way. */
    working: (key: string): boolean => working().has(key),
    reseeding,
    applied,
    bust: (key: string): number | undefined => busts().get(key),
    retry: () => read(untrack(deps.threadId)),
    /** Prunes an item, or changes how a pruned one is pruned: what `options` leaves out stays. */
    prune: (item: ContextItem, options: PruneOptions = {}) =>
      changeItem(item, async (ipc, threadId) => {
        const { eventId, partKey, exclusion } = item;
        const result = await ipc.excludeItem({
          threadId,
          eventId,
          partKey,
          recallPolicy: exclusion?.recallPolicy ?? 'allow_recall',
          forceUnpin: false,
          confirmRootGoal: false,
          applyNow: false,
          ...options,
        });
        if (result.outcome === 'refused') {
          deps.onRefused(result.refusalReason ?? 'unknown');
          return;
        }
        if (isOpen(threadId)) setApplied(false);
        const bust = result.impact?.cacheBustSuffixTokens;
        if (result.state === 'staged' && bust !== undefined) {
          setBusts((known) => new Map(known).set(itemKey(item), bust));
        }
      }),
    restore: (item: ContextItem) =>
      changeItem(item, async (ipc, threadId) => {
        const { eventId, partKey } = item;
        const result = await ipc.restoreItem({ threadId, eventId, partKey });
        if (result.outcome === 'refused') deps.onRefused(result.refusalReason ?? 'unknown');
        else if (isOpen(threadId)) setApplied(false);
      }),
    reseed: async (): Promise<void> => {
      if (untrack(reseeding)) return;
      setReseeding(true);
      await change(async (ipc, threadId) => {
        const result = await ipc.reseed(threadId);
        if (result.reseeded && isOpen(threadId)) setApplied(true);
      });
      setReseeding(false);
    },
  };
}
