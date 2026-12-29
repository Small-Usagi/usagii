import type { ContextItem } from '@usagii/shared';
import { createEffect, createSignal, onCleanup, untrack } from 'solid-js';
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
 * - Only the newest read of the open chat is shown; replies for a chat the person left are dropped.
 * - `bust` is what the engine said a staged item avoids reading again. It isn't part of the list, so
 *   it is known only for items staged since the pane opened.
 * - `applied` stays until the next change or message.
 * @consumers `ContextInspectorPane`
 */
export function createContextItemsStore(deps: {
  readonly ipc: () => ContextItemsIpc | undefined;
  readonly threadId: () => string | null;
  /** Changes whenever the conversation did: a settled turn, a compaction. */
  readonly revision: () => unknown;
  readonly onRefused: (reason: string) => void;
}) {
  const [list, setList] = createSignal<ItemsList | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [applied, setApplied] = createSignal(false);
  const [busts, setBusts] = createSignal<ReadonlyMap<string, number>>(new Map());
  let request = 0;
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
      setList(next);
      setFailed(false);
    } catch {
      if (mine === request) setFailed(true);
    }
  };

  let shown: string | null | undefined;
  createEffect(
    () => [deps.threadId(), deps.ipc(), deps.revision()] as const,
    ([threadId]) => {
      if (shown !== threadId) {
        shown = threadId;
        setList(null);
        setFailed(false);
        setBusts(new Map());
      }
      setApplied(false);
      void read(threadId);
    },
  );

  const change = async (run: (ipc: ContextItemsIpc, threadId: string) => Promise<void>) => {
    const ipc = untrack(deps.ipc);
    const threadId = untrack(list)?.threadId;
    if (!ipc || !threadId || untrack(busy)) return;
    setBusy(true);
    try {
      await run(ipc, threadId);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      deps.onRefused(typeof code === 'string' ? code : 'context_failed');
    } finally {
      setBusy(false);
    }
    if (untrack(deps.threadId) === threadId) await read(threadId);
  };

  return {
    list,
    failed,
    busy,
    applied,
    bust: (item: ContextItem): number | undefined => busts().get(itemKey(item)),
    retry: () => read(untrack(deps.threadId)),
    /** Prunes an item, or changes how a pruned one is pruned: what `options` leaves out stays. */
    prune: ({ eventId, partKey, exclusion }: ContextItem, options: PruneOptions = {}) =>
      change(async (ipc, threadId) => {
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
        setApplied(false);
        const bust = result.impact?.cacheBustSuffixTokens;
        if (result.state === 'staged' && bust !== undefined) {
          setBusts((known) => new Map(known).set(itemKey({ eventId, partKey }), bust));
        }
      }),
    restore: ({ eventId, partKey }: ContextItem) =>
      change(async (ipc, threadId) => {
        const result = await ipc.restoreItem({ threadId, eventId, partKey });
        if (result.outcome === 'refused') deps.onRefused(result.refusalReason ?? 'unknown');
        else setApplied(false);
      }),
    reseed: () =>
      change(async (ipc, threadId) => {
        const result = await ipc.reseed(threadId);
        if (result.reseeded) setApplied(true);
      }),
  };
}
