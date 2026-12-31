import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { formatXRayTokens, XRAY_CATEGORIES } from '../../components/chat/composer/ContextXRay';
import type { HydratedTurn } from '../../lib/chat-session';
import { latestContextUsage } from '../../lib/context-rows';
import type { ContextSession } from '../../lib/context-session';
import { DEFAULT_CONTEXT_WINDOW } from '../../lib/context-window';
import { Button, EmptyState, SegmentedControl, StackedProgressBar } from '../../primitives';
import { spawnToast, usePrimitiveTranslate } from '../../primitives/shared';
import { ContextItemList } from './ContextItemList';
import { createContextItemsStore } from './context-items-store';
import {
  buildListRows,
  type ContextOrder,
  GROUP_ROWS,
  itemTotals,
  MORE_ROWS,
} from './context-list';
import { createItemPreviews } from './item-preview';

/**
 * @feature ContextInspectorPane
 * @invariants
 * - Lists the open chat's context, largest first by type or by prompt, with `[×]` and Undo on each.
 *   Removing changes only what the agent is sent, never the chat itself.
 * - A row opens to the start of its text, read only then, and from there to its message in the chat.
 * - The total and its bar are what the next message sends: the last turn's system prompt and tools
 *   plus the items that are left. The bar is always there: until a turn reports the
 *   window, it is measured against the picked model's, as the ring in the composer is.
 * - While a running agent still remembers something removed, the footer says so and offers to start
 *   its session again. That is never done without the button, and not while a turn runs.
 * - A hidden pane reads nothing; it catches up when it is shown.
 * @consumers the shell's `context-inspector` pane, the component kit
 */
export function ContextInspectorPane(props: {
  readonly chat: {
    readonly activeThreadId: () => string | null;
    readonly activeThread: () => {
      readonly turns: readonly Pick<HydratedTurn, 'turnId' | 'status' | 'contextUsage'>[];
    } | null;
  };
  readonly contextSession: Pick<ContextSession, 'items' | 'lastCompaction'>;
  /** The picked model's window, used until a turn reports one. */
  readonly modelWindow?: number;
  readonly hidden?: boolean;
  /** Scrolls the chat to a message; without it the rows do not offer that. */
  readonly onGoToMessage?: (turnId: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [order, setOrder] = createSignal<ContextOrder>('size');
  /** Rows shown of the groups that were opened further, by chat and group. */
  const [shown, setShown] = createSignal<ReadonlyMap<string, number>>(new Map());
  const groupKey = (group: string): string => `${props.chat.activeThreadId()}|${group}`;
  const shownOf = (group: string): number => shown().get(groupKey(group)) ?? GROUP_ROWS;
  const showMore = (group: string): void => {
    const next = shownOf(group) + MORE_ROWS;
    setShown((known) => new Map(known).set(groupKey(group), next));
  };
  const turns = () => props.chat.activeThread()?.turns ?? [];
  const running = createMemo(() => turns().some((turn) => turn.status === 'open'));
  const store = createContextItemsStore({
    ipc: () => props.contextSession.items,
    threadId: () => props.chat.activeThreadId(),
    hidden: () => props.hidden === true,
    revision: () => turns().map((turn) => `${turn.turnId}:${turn.status}`),
    compaction: () => props.contextSession.lastCompaction(),
    onRefused: (reason) => spawnToast('error', t('context.inspector.refused', { reason })),
  });

  const previews = createItemPreviews({
    ipc: () => props.contextSession.items,
    threadId: () => props.chat.activeThreadId(),
  });

  const items = () => store.list()?.items ?? [];
  const usage = createMemo(() => latestContextUsage(turns()));
  const limit = () => usage()?.contextWindow || props.modelWindow || DEFAULT_CONTEXT_WINDOW;
  const system = () => usage()?.system ?? 0;
  const tools = () => usage()?.tools ?? 0;
  const pruned = () => store.list()?.prunedTokens ?? 0;
  const counts = createMemo(() => ({
    system: system(),
    tools: tools(),
    ...itemTotals(store.list() ?? { totalTokens: 0, prunedTokens: 0, fileTokens: 0 }),
  }));
  const used = () => XRAY_CATEGORIES.reduce((sum, { id }) => sum + counts()[id], 0);
  // A streaming reply changes the turns many times a second; the rows follow only what moves them.
  const turnIds = createMemo(() => turns().map((turn) => turn.turnId), {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  const inChat = createMemo(() => new Set(turnIds()));
  const rows = createMemo(() =>
    buildListRows({
      items: items(),
      order: order(),
      shown: shownOf,
      system: counts().system,
      tools: counts().tools,
    }),
  );
  const stale = () => store.list()?.appliedMode === 'pending_reseed';
  // `stagedTokens` is computed before the engine truncates the item list, so once the list is
  // truncated it no longer matches the count derived from `items()`; omit it rather than mislead.
  const stagedTokens = () => {
    const list = store.list();
    return list && !list.truncated ? list.stagedTokens : 0;
  };
  const waiting = createMemo(
    () =>
      items().filter(({ exclusion }) => exclusion?.state === 'staged' && exclusion.tokensSaved > 0)
        .length,
  );
  const stagedLabel = (one: boolean): string => {
    const tokens = stagedTokens();
    if (tokens > 0) {
      return one
        ? t('context.inspector.waiting.oneTokens', { tokens: formatXRayTokens(tokens) })
        : t('context.inspector.waiting.manyTokens', {
            count: waiting(),
            tokens: formatXRayTokens(tokens),
          });
    }
    return one
      ? t('context.inspector.waiting.one')
      : t('context.inspector.waiting.many', { count: waiting() });
  };
  const note = (): string | null => {
    if (stale()) return null;
    if (store.applied()) return t('context.inspector.applied');
    if (waiting() === 0) return null;
    return stagedLabel(waiting() === 1);
  };

  return (
    <div class="ura-prune">
      <Show when={store.list() || !props.chat.activeThreadId()}>
        <div class="ura-prune-head">
          <div class="ura-prune-head-line">
            <span>
              <span class="ura-prune-total">{formatXRayTokens(used())}</span>{' '}
              <span class="ura-prune-note">
                {t('context.inspector.ofLimit', { limit: formatXRayTokens(limit()) })}
              </span>
            </span>
            <Show when={pruned() > 0}>
              <span class="ura-prune-saves">
                {t('context.inspector.pruned', { tokens: formatXRayTokens(pruned()) })}
              </span>
            </Show>
          </div>
          <StackedProgressBar
            ariaLabel={t('context.inspector.used')}
            segments={XRAY_CATEGORIES.map(({ id, color }) => ({
              id,
              color,
              value: (counts()[id] / limit()) * 100,
            }))}
          />
          <ul class="ura-prune-legend">
            <For each={XRAY_CATEGORIES}>
              {({ id, labelKey }) => (
                <Show when={counts()[id] > 0}>
                  <li data-part={id}>
                    {t(labelKey)}
                    <span class="ura-prune-tokens">{formatXRayTokens(counts()[id])}</span>
                  </li>
                </Show>
              )}
            </For>
          </ul>
          <Show when={items().length > 0}>
            <SegmentedControl<ContextOrder>
              compact
              ariaLabel={t('context.inspector.order')}
              value={order()}
              options={[
                { value: 'size', label: t('context.inspector.order.size') },
                { value: 'prompt', label: t('context.inspector.order.prompt') },
              ]}
              onChange={setOrder}
            />
          </Show>
        </div>
      </Show>
      <Show
        when={items().length > 0}
        fallback={
          <Show
            when={store.failed()}
            fallback={
              <Show when={store.list() || !props.chat.activeThreadId()}>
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
        <ContextItemList
          rows={rows()}
          order={order()}
          truncated={store.list()?.truncated === true}
          bust={store.bust}
          working={store.working}
          onMore={showMore}
          previews={previews}
          onGoTo={(turnId) =>
            props.onGoToMessage && inChat().has(turnId)
              ? () => props.onGoToMessage?.(turnId)
              : undefined
          }
          onPrune={(row, options) => void store.prune(row.item, options)}
          onRestore={(row) => void store.restore(row.item)}
        />
        <Show when={stale()}>
          <div class="ura-prune-foot" role="status">
            <div class="ura-prune-foot-copy">
              <span class="ura-prune-note">
                {t('context.inspector.stale', {
                  tokens: formatXRayTokens(store.list()?.reseedTokens ?? 0),
                })}
              </span>
              <Show
                when={waiting() > 0 && (stagedTokens() > 0 || store.list()?.truncated === true)}
              >
                <span class="ura-prune-foot-staged">
                  {stagedTokens() === 0
                    ? t('context.inspector.staleStaged.some')
                    : waiting() === 1
                      ? t('context.inspector.staleStaged.one', {
                          tokens: formatXRayTokens(stagedTokens()),
                        })
                      : t('context.inspector.staleStaged.many', {
                          count: waiting(),
                          tokens: formatXRayTokens(stagedTokens()),
                        })}
                </span>
              </Show>
            </div>
            <Button
              size="md"
              variant="primary"
              class="shrink-0"
              disabled={running()}
              loading={store.reseeding()}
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
