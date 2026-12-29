import type { JSX } from '@solidjs/web';
import type { ContextItem } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { formatXRayTokens } from '../../components/chat/composer/ContextXRay';
import type { HydratedTurn } from '../../lib/chat-session';
import { latestContextUsage } from '../../lib/context-rows';
import type { ContextSession } from '../../lib/context-session';
import { Button, EmptyState, ProgressBar } from '../../primitives';
import { RotateCcw } from '../../primitives/icon';
import { spawnToast, usePrimitiveTranslate } from '../../primitives/shared';
import { ContextItemRow } from './ContextItemRow';
import { createContextItemsStore, itemKey } from './context-items-store';

/**
 * @feature ContextInspectorPane
 * @invariants
 * - Lists the open chat's context by message, with `[×]` and Undo on each item. Pruning changes only
 *   what the agent is sent, never the chat itself.
 * - The total is what the next message sends: the last turn's system prompt and tools plus the items
 *   that are left. The window and its bar show once a turn has reported the window's size.
 * - While a running agent still remembers something pruned, the footer says so and offers to start its
 *   session again. That is never done without the button, and not while a turn runs.
 * @consumers the shell's `context-inspector` pane, the component kit
 */
export function ContextInspectorPane(props: {
  readonly chat: {
    readonly threadId: () => string | null;
    readonly turns: () => readonly Pick<HydratedTurn, 'turnId' | 'status' | 'contextUsage'>[];
  };
  readonly contextSession: Pick<ContextSession, 'items' | 'lastCompaction'>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [asking, setAsking] = createSignal<string | null>(null);
  const turns = () => props.chat.turns();
  const running = () => turns().some((turn) => turn.status === 'open');
  const store = createContextItemsStore({
    ipc: () => props.contextSession.items,
    threadId: () => props.chat.threadId(),
    revision: () =>
      [
        turns()
          .map((turn) => `${turn.turnId}:${turn.status}`)
          .join(),
        props.contextSession.lastCompaction(),
      ] as const,
    onRefused: (reason) => spawnToast('error', t('context.inspector.refused', { reason })),
  });

  const items = () => store.list()?.items ?? [];
  const groups = createMemo(() => {
    const byTurn = new Map<string, ContextItem[]>();
    for (const item of items()) {
      const group = byTurn.get(item.turnId ?? '');
      if (group) group.push(item);
      else byTurn.set(item.turnId ?? '', [item]);
    }
    return [...byTurn].map(([turnId, list]) => ({ turnId, list }));
  });
  /** Where the message is in the whole chat, so a cut-off list still counts right. */
  const heading = (turnId: string, index: number): string => {
    const at = turns().findIndex((turn) => turn.turnId === turnId);
    const number = (at < 0 ? index : at) + 1;
    return number === 1
      ? t('context.inspector.firstMessage')
      : t('context.inspector.message', { number });
  };
  const withMessage = (item: ContextItem, list: readonly ContextItem[]): boolean =>
    item.partKey !== '' &&
    item.exclusion !== null &&
    list.some((other) => other.partKey === '' && other.exclusion?.id === item.exclusion?.id);

  const usage = () => latestContextUsage(turns());
  /** The model's window, 0 until a turn has reported it. */
  const limit = () => usage()?.contextWindow ?? 0;
  const pruned = () => store.list()?.prunedTokens ?? 0;
  const used = () => {
    const fixed = (usage()?.system ?? 0) + (usage()?.tools ?? 0);
    return fixed + Math.max(0, (store.list()?.totalTokens ?? 0) - pruned());
  };
  const staged = () =>
    items().filter((item) => item.exclusion?.state === 'staged' && item.exclusion.tokensSaved > 0)
      .length;
  const stale = () => store.list()?.appliedMode === 'pending_reseed';
  const note = (): string | null => {
    if (stale()) return null;
    if (store.applied()) return t('context.inspector.applied');
    const waiting = staged();
    if (waiting === 0) return null;
    return waiting === 1
      ? t('context.inspector.waiting.one')
      : t('context.inspector.waiting.many', { count: waiting });
  };

  return (
    <div class="ura-prune">
      <Show
        when={items().length > 0}
        fallback={
          <Show
            when={store.failed()}
            fallback={
              <Show when={store.list() || !props.chat.threadId()}>
                <EmptyState description={t('context.inspector.empty')} />
              </Show>
            }
          >
            <EmptyState
              description={t('context.inspector.failed')}
              action={
                <Button size="sm" variant="secondary" onClick={() => void store.retry()}>
                  {t('context.inspector.retry')}
                </Button>
              }
            />
          </Show>
        }
      >
        <div class="ura-prune-head">
          <div class="ura-prune-head-line">
            <span>
              <span class="ura-prune-total">{formatXRayTokens(used())}</span>{' '}
              <span class="ura-prune-note">
                {limit()
                  ? t('context.inspector.ofLimit', { limit: formatXRayTokens(limit()) })
                  : t('context.inspector.tokens')}
              </span>
            </span>
            <Show when={pruned() > 0}>
              <span class="ura-prune-note">
                {t('context.inspector.pruned', { tokens: formatXRayTokens(pruned()) })}
              </span>
            </Show>
          </div>
          <Show when={limit() > 0}>
            <ProgressBar
              ariaLabel={t('context.inspector.used')}
              value={Math.min(100, (used() / limit()) * 100)}
            />
          </Show>
        </div>
        <div class="ura-prune-scroll scrollbar-ura">
          <Show when={store.list()?.truncated}>
            <p class="ura-prune-older">{t('context.inspector.older')}</p>
          </Show>
          <For each={groups()} keyed={(group) => group.turnId}>
            {(group, index) => (
              <section>
                <h3 class="ura-prune-turn">{heading(group().turnId, index())}</h3>
                <ul class="ura-prune-list">
                  <For each={group().list} keyed={itemKey}>
                    {(item) => (
                      <ContextItemRow
                        item={item()}
                        withMessage={withMessage(item(), group().list)}
                        bust={store.bust(item())}
                        asking={asking() === itemKey(item())}
                        disabled={store.busy()}
                        onAsk={(on) => setAsking(on ? itemKey(item()) : null)}
                        onPrune={(options) => void store.prune(item(), options)}
                        onRestore={() => void store.restore(item())}
                      />
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
        <Show when={stale()}>
          <div class="ura-prune-foot" role="status">
            <span class="ura-prune-note">
              {t('context.inspector.stale', {
                tokens: formatXRayTokens(store.list()?.reseedTokens ?? 0),
              })}
            </span>
            <Button
              size="sm"
              variant="primary"
              disabled={running()}
              loading={store.busy()}
              leadingIcon={<RotateCcw class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => void store.reseed()}
            >
              {t('context.inspector.reseed')}
            </Button>
          </div>
        </Show>
        <Show when={note()}>
          {(text) => (
            <div class="ura-prune-foot" role="status">
              <span class="ura-prune-note">{text()}</span>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}
