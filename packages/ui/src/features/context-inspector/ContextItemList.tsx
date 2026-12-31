import { Dynamic, type JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { formatXRayTokens } from '../../components/chat/composer/ContextXRay';
import { UnstyledButton } from '../../primitives';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { ChevronDown, ListCollapse, Lock } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { createVirtualizer } from '../../primitives/virtual/createVirtualizer';
import { listViewport } from '../../primitives/virtual/list-viewport';
import { ContextItemRow, KIND_ICONS } from './ContextItemRow';
import type { PruneOptions } from './context-items-store';
import type { ContextOrder, ListRow } from './context-list';
import type { ItemPreviews } from './item-preview';

/** Row heights before a row is measured, as in `context-xray.css`. */
const LINE_HEIGHT = 34;
const ITEM_HEIGHT = 36;
const HEADING_HEIGHT = 52;
const NOTE_HEIGHT = 30;

type ItemRow = ListRow & { readonly kind: 'item' };

export interface ContextItemListProps {
  readonly rows: readonly ListRow[];
  readonly order: ContextOrder;
  readonly truncated: boolean;
  readonly bust: (id: string) => number | undefined;
  readonly working: (id: string) => boolean;
  readonly onPrune: (row: ItemRow, options?: PruneOptions) => void;
  readonly onRestore: (row: ItemRow) => void;
  readonly onMore: (group: string) => void;
  readonly previews: ItemPreviews;
  /** The way to a message, when the chat shows it. */
  readonly onGoTo: (turnId: string) => (() => void) | undefined;
}

/**
 * @feature ContextItemList
 * @invariants
 * - Only the rows near the viewport exist, however long the chat is; a row keeps its element while
 *   it stays in view, so a change repaints that row alone.
 * - A new order starts at the top; any other change leaves the scroll where it is.
 * - Assistive tech hears each row's place in the whole list, not among the mounted ones.
 * @consumers `ContextInspectorPane`
 */
export function ContextItemList(props: ContextItemListProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [scrollEl, setScrollEl] = createSignal<HTMLElement>();
  const [asking, setAsking] = createSignal<string | null>(null);

  const virtualizer = createVirtualizer<HTMLElement, HTMLElement>({
    ...listViewport,
    get count() {
      return props.rows.length;
    },
    getScrollElement: () => scrollEl() ?? null,
    // New functions for new rows, over one snapshot of them: the virtualizer calls these once per row
    // and lays the list out again only when they change, also when as many rows come back reordered.
    get estimateSize() {
      const rows = props.rows;
      return (index: number) => {
        const row = rows[index];
        if (row?.kind === 'heading' && index > 0) return HEADING_HEIGHT;
        if (row?.kind === 'more') return ITEM_HEIGHT;
        if (row?.kind !== 'item') return LINE_HEIGHT;
        const note = row.item.exclusion !== null && !row.withMessage;
        return note ? ITEM_HEIGHT + NOTE_HEIGHT : ITEM_HEIGHT;
      };
    },
    get getItemKey() {
      const rows = props.rows;
      return (index: number) => rows[index]?.id ?? index;
    },
    overscan: 12,
    // Falls back to the known height where nothing is laid out (the test DOM reports 0).
    measureElement: (element) => element.offsetHeight || LINE_HEIGHT,
  });
  const slice = () => virtualizer.getVirtualItems();

  createEffect(
    () => props.order,
    () => {
      const el = scrollEl();
      if (el) el.scrollTop = 0;
    },
  );

  const heading = (row: ListRow & { readonly kind: 'heading' }): string => {
    if (row.of === 'summary') return t('context.inspector.compacted');
    if (row.of === 'fixed') return t('context.inspector.fixed');
    if (row.of === 'request') return row.prompt || t('context.inspector.noPrompt');
    return t(`context.inspector.kind.${row.of}`);
  };
  const headingIcon = (row: ListRow & { readonly kind: 'heading' }) => {
    if (row.of === 'summary') return ListCollapse;
    if (row.of === 'fixed') return Lock;
    return KIND_ICONS[row.of === 'request' ? 'prompt' : row.of];
  };
  // The first new row takes the button's place. From the keyboard, focus goes on from there.
  const showMore = (group: string, index: number, keyboard: boolean): void => {
    props.onMore(group);
    if (!keyboard) return;
    requestAnimationFrame(() => {
      scrollEl()
        ?.querySelector<HTMLElement>(`[data-index="${index}"] .ura-prune-open`)
        ?.focus({ preventScroll: true });
    });
  };

  return (
    <SmartScrollArea
      class="flex-1 min-h-0"
      viewportRef={setScrollEl}
      watch={() => virtualizer.getTotalSize()}
    >
      <div class="ura-prune-scroll">
        <Show when={props.truncated}>
          <p class="ura-prune-older">{t('context.inspector.older')}</p>
        </Show>
        <div
          class="ura-prune-track"
          style={{ '--ura-track-size': `${virtualizer.getTotalSize()}px` }}
        >
          <ul class="ura-prune-list" style={{ '--ura-track-start': `${slice()[0]?.start ?? 0}px` }}>
            <For each={slice()} keyed={(entry) => entry.key}>
              {(entry) => {
                const row = createMemo(() => props.rows[entry().index]);
                const itemRow = () => {
                  const current = row();
                  return current?.kind === 'item' ? current : undefined;
                };
                const headingRow = () => {
                  const current = row();
                  return current?.kind === 'heading' ? current : undefined;
                };
                const moreRow = () => {
                  const current = row();
                  return current?.kind === 'more' ? current : undefined;
                };
                const fixedRow = () => {
                  const current = row();
                  return current?.kind === 'fixed' ? current : undefined;
                };
                return (
                  <li
                    data-index={entry().index}
                    aria-setsize={props.rows.length}
                    aria-posinset={entry().index + 1}
                    ref={(el) => {
                      queueMicrotask(() => {
                        if (el.isConnected) virtualizer.measureElement(el);
                      });
                    }}
                  >
                    <Switch>
                      <Match when={itemRow()}>
                        {(current) => (
                          <ContextItemRow
                            item={current().item}
                            withMessage={current().withMessage}
                            under={current().under}
                            saysSummarized={current().saysSummarized}
                            open={props.previews.isOpen(current().id)}
                            preview={props.previews.of(current().id)}
                            onToggle={() => void props.previews.toggle(current().item)}
                            onGoTo={
                              current().item.turnId
                                ? props.onGoTo(current().item.turnId ?? '')
                                : undefined
                            }
                            bust={props.bust(current().id)}
                            asking={asking() === current().id}
                            working={props.working(current().id)}
                            onAsk={(on) => setAsking(on ? current().id : null)}
                            onPrune={(options) => props.onPrune(current(), options)}
                            onRestore={() => props.onRestore(current())}
                          />
                        )}
                      </Match>
                      <Match when={headingRow()}>
                        {(current) => (
                          <h3 class="ura-prune-turn" data-of={current().of}>
                            <Dynamic
                              component={headingIcon(current())}
                              class="stroke-icon w-4 h-4 ura-prune-icon"
                              aria-hidden="true"
                            />
                            <span class="ura-prune-turn-label">{heading(current())}</span>
                            <Show
                              when={current().of === 'request' && current().tokens === undefined}
                            >
                              <span class="ura-prune-count">
                                {t('context.inspector.compacted')}
                              </span>
                            </Show>
                            <Show when={current().count}>
                              {(count) => (
                                <span class="ura-prune-count">{count().toLocaleString()}</span>
                              )}
                            </Show>
                            <Show when={current().tokens !== undefined}>
                              <span class="ura-prune-tokens">
                                {formatXRayTokens(current().tokens ?? 0)}
                              </span>
                            </Show>
                          </h3>
                        )}
                      </Match>
                      <Match when={moreRow()}>
                        {(current) => (
                          <div class="ura-prune-item">
                            <div class="ura-prune-line">
                              <UnstyledButton
                                variant="context-row"
                                onClick={(event) =>
                                  showMore(current().group, entry().index, event.detail === 0)
                                }
                              >
                                <ChevronDown
                                  class="stroke-icon w-3.5 h-3.5 ura-prune-chevron"
                                  aria-hidden="true"
                                />
                                <span class="ura-prune-count">
                                  {t('context.inspector.more', { count: current().count })}
                                </span>
                              </UnstyledButton>
                            </div>
                          </div>
                        )}
                      </Match>
                      <Match when={fixedRow()}>
                        {(current) => (
                          <div class="ura-prune-item">
                            <div class="ura-prune-line" data-fixed="true">
                              <span class="ura-prune-label">
                                {t(`chat.composer.xray.${current().id}`)}
                              </span>
                              <span class="ura-prune-tokens">
                                {formatXRayTokens(current().tokens)}
                              </span>
                            </div>
                          </div>
                        )}
                      </Match>
                    </Switch>
                  </li>
                );
              }}
            </For>
          </ul>
        </div>
      </div>
    </SmartScrollArea>
  );
}
