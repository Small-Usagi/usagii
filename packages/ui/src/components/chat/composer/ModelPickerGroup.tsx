import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { ChevronDown, ChevronRight, Star } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import type { EffortLevelId } from './effort-levels';
import { ProviderMark } from './ProviderMark';

export interface PickerModel {
  modelId: string;
  displayName: string;
  /** Used where the provider's group isn't in view, when two of them offer the same models. */
  fullName?: string;
  provider: string;
  providerId?: string;
  /** For the provider's mark, where it isn't `providerId`. */
  iconId?: string;
  needsKey?: boolean;
  /** Token count, or an already-formatted label from the catalog ("1M", "200K"). */
  contextWindow?: number | string;
  tag?: string;
  favorite?: boolean;
  /** Reasoning levels the model accepts, lowest first; none means it has no reasoning setting. */
  efforts?: readonly EffortLevelId[];
}

/** How the reasoning-levels panel was asked for: a hover opens it without moving focus. */
export type LevelsTrigger = 'hover' | 'keyboard';

interface ModelPickerGroupProps {
  label: string;
  models: readonly PickerModel[];
  favorite?: boolean;
  /** The provider's catalog id, for its icon beside the name. */
  providerId?: string;
  collapsed: boolean;
  onCollapse: () => void;
  selectedModelId?: string;
  selectedProviderId?: string;
  onSelect: (model: PickerModel) => void;
  onFavorite: (model: PickerModel) => void;
  onRowKey: JSX.EventHandler<HTMLButtonElement, KeyboardEvent>;
  /** Opens the reasoning-levels panel beside the picker; rows show an arrow only when given. */
  onLevels?: (model: PickerModel, arrow: HTMLButtonElement, how: LevelsTrigger) => void;
  onLevelsLeave?: () => void;
  /** The arrow whose levels panel is open, for its expanded state. */
  levelsArrow?: HTMLButtonElement;
  /**
   * The scrolling list and where it is scrolled. Given, a long group mounts only the rows near the
   * visible part; spacers keep the full height, so the scrollbar stays true. A fresh snapshot object
   * is published on every redraw so a group whose position moved recomputes its window.
   */
  viewport?: () => {
    readonly root: HTMLElement | undefined;
    readonly top: number;
    readonly height: number;
  };
  /** Starting index of this group's first row in the picker's flat list of expanded rows. */
  flatStart?: number;
}

/** Groups shorter than this mount every row; windowing only pays off for long lists. */
const WINDOW_MIN_ROWS = 60;
/** Rows mounted beyond each edge of the visible part, so a fast scroll or ArrowDown never lands on a gap. */
const WINDOW_OVERSCAN_ROWS = 12;
/** List height assumed before it has been measured (and in layout-free test DOMs). */
const WINDOW_FALLBACK_HEIGHT_PX = 480;
/** Fallback row height before a real row has been laid out (or in layout-free test DOMs). */
const DEFAULT_ROW_HEIGHT_PX = 30;

/** Only the first rows cascade in; long lists (OpenRouter has hundreds) appear at once. */
const CASCADE_ROWS = 12;

const compactFormatters = new Map<string, Intl.NumberFormat>();

function compactContext(value: number | string): string {
  if (typeof value === 'string') return value;
  const locale = document.documentElement.lang || '';
  let formatter = compactFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale || undefined, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    compactFormatters.set(locale, formatter);
  }
  return formatter.format(value);
}

/** Row-enter animation props, capped so hundreds of rows don't each run a staggered animation. */
function cascade(index: number): {
  classList: Record<string, boolean>;
  style: JSX.CSSProperties | undefined;
} {
  const animate = index < CASCADE_ROWS;
  return {
    classList: { 'ura-cmp-row-in': animate },
    style: animate ? { '--i': index } : undefined,
  };
}

/** Read a pixel fallback from `--ura-cmp-row-min-h`, ignoring non-px units such as `rem` or `calc()`. */
export function fallbackRowHeight(element: Element): number {
  const raw = getComputedStyle(element).getPropertyValue('--ura-cmp-row-min-h').trim();
  const fromToken = raw.endsWith('px') ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(fromToken) && fromToken > 0 ? fromToken : DEFAULT_ROW_HEIGHT_PX;
}

export function ModelPickerGroup(props: ModelPickerGroupProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  // Keys that follow a row or name across redraws, so the list can slide them to new places.
  const flipGroup = () =>
    props.favorite ? 'favorites' : `${props.providerId ?? ''}:${props.label}`;
  const selected = (model: PickerModel) =>
    model.modelId === props.selectedModelId && model.providerId === props.selectedProviderId;

  const [listEl, setListEl] = createSignal<HTMLDivElement | undefined>(undefined);
  let measuredRowHeight = 0;
  /**
   * Measure a real mounted row once layout is available so spacers match the rendered row height
   * regardless of CSS token units. Before layout, fall back to a `px` token or default without
   * caching it, so the first real measurement takes over.
   */
  const measureRow = (el: HTMLDivElement | undefined): number => {
    const sample = el?.querySelector<HTMLElement>('.ura-cmp-model-row');
    const measured = sample ? sample.offsetHeight || sample.getBoundingClientRect().height : 0;
    if (measured > 0) {
      measuredRowHeight = measured;
      return measured;
    }
    if (measuredRowHeight > 0) return measuredRowHeight;
    return fallbackRowHeight(el ?? document.documentElement);
  };
  /** The slice of rows to mount: all of a short group, or the rows around the visible part. */
  const range = createMemo(() => {
    const total = props.models.length;
    const view = props.viewport?.();
    if (!view || total < WINDOW_MIN_ROWS) return { start: 0, end: total, row: 0 };
    const el = listEl();
    const row = measureRow(el);
    // Before the list is placed (the first render), mount one screenful from the top.
    if (!view.root || !el) {
      const end = Math.min(
        total,
        Math.ceil(WINDOW_FALLBACK_HEIGHT_PX / row) + WINDOW_OVERSCAN_ROWS,
      );
      return { start: 0, end, row };
    }
    // Where this group's rows begin inside the scrolled content.
    const elRect = el.getBoundingClientRect();
    const rootRect = view.root.getBoundingClientRect();
    const hasLayout = elRect.height > 0 || rootRect.height > 0;
    const offset = hasLayout ? elRect.top - rootRect.top + view.top : 0;
    const height = view.height > 0 ? view.height : WINDOW_FALLBACK_HEIGHT_PX;
    const first = Math.floor((view.top - offset) / row) - WINDOW_OVERSCAN_ROWS;
    const last = Math.ceil((view.top + height - offset) / row) + WINDOW_OVERSCAN_ROWS;
    const start = Math.min(total, Math.max(0, first));
    return { start, end: Math.min(total, Math.max(start, last)), row };
  });
  const shownModels = createMemo(() => {
    const { start, end } = range();
    return start === 0 && end === props.models.length
      ? props.models
      : props.models.slice(start, end);
  });

  return (
    <div>
      <button
        id={`${id}-head`}
        type="button"
        class="ura-cmp-group-head"
        data-flip-key={`head|${flipGroup()}`}
        data-favorites={props.favorite}
        aria-expanded={!props.collapsed ? 'true' : 'false'}
        aria-controls={!props.collapsed ? id : undefined}
        onClick={() => props.onCollapse()}
      >
        <ChevronDown class="ura-cmp-icon-sm ura-cmp-group-chevron" aria-hidden="true" />
        <Show when={props.favorite} fallback={<ProviderMark providerId={props.providerId} mono />}>
          <Star class="ura-cmp-icon-sm ura-cmp-head-star" aria-hidden="true" />
        </Show>
        <span>{props.label}</span>
      </button>
      <Show when={!props.collapsed}>
        <div
          ref={setListEl}
          id={id}
          role="listbox"
          aria-labelledby={`${id}-head`}
          class="ura-cmp-model-list"
          data-flat-start={props.flatStart}
        >
          <Show when={range().start > 0}>
            <div
              class="ura-cmp-model-spacer"
              aria-hidden="true"
              style={{ height: `${range().start * range().row}px` }}
            />
          </Show>
          <For each={shownModels()}>
            {(model, index) => {
              let arrow: HTMLButtonElement | undefined;
              const position = () => range().start + index();
              // Favorites mixes providers, so a row there says itself which one it is.
              const name = () => (props.favorite && model.fullName) || model.displayName;
              return (
                <div
                  role="presentation"
                  class={cn('ura-cmp-model-row', cascade(position()).classList)}
                  data-flip-key={`row|${flipGroup()}|${model.providerId ?? ''}|${model.modelId}`}
                  style={cascade(position()).style}
                >
                  <button
                    type="button"
                    role="option"
                    class="ura-cmp-option ura-cmp-model"
                    data-flat-index={
                      props.flatStart !== undefined ? props.flatStart + position() : undefined
                    }
                    aria-label={name()}
                    aria-description={
                      [
                        model.contextWindow == null
                          ? ''
                          : t('chat.composer.model.context', {
                              count: compactContext(model.contextWindow),
                            }),
                        model.tag,
                        model.needsKey ? t('chat.composer.model.keyHint') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                    }
                    aria-selected={selected(model) ? 'true' : 'false'}
                    aria-setsize={props.models.length}
                    aria-posinset={position() + 1}
                    onClick={() => props.onSelect(model)}
                    onKeyDown={props.onRowKey}
                  >
                    <span class="ura-cmp-model-name" title={name()}>
                      {name()}
                    </span>
                    <Show when={model.contextWindow !== undefined}>
                      <span class="ura-cmp-mono">{compactContext(model.contextWindow ?? 0)}</span>
                    </Show>
                    <Show when={model.tag}>
                      <span class="ura-cmp-tag">{model.tag}</span>
                    </Show>
                    <Show when={model.needsKey}>
                      <span class="ura-cmp-tag">{t('chat.composer.model.keyHint')}</span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="ura-cmp-star"
                    aria-pressed={model.favorite ? 'true' : 'false'}
                    aria-label={t(
                      model.favorite
                        ? 'chat.composer.model.removeFavorite'
                        : 'chat.composer.model.addFavorite',
                      { model: name() },
                    )}
                    onClick={({ currentTarget }) => {
                      // Removing a star from Favorites may remove the focused row immediately.
                      if (props.favorite)
                        currentTarget.ownerDocument.getElementById(`${id}-head`)?.focus();
                      props.onFavorite(model);
                    }}
                  >
                    <Star class="ura-cmp-icon-sm" aria-hidden="true" />
                  </button>
                  <Show when={props.onLevels && model.efforts?.length}>
                    <button
                      type="button"
                      class="ura-cmp-levels-btn"
                      aria-haspopup="menu"
                      ref={arrow}
                      aria-expanded={arrow && props.levelsArrow === arrow ? 'true' : 'false'}
                      aria-label={t('chat.composer.model.levels', { model: name() })}
                      onPointerEnter={(event) => {
                        if (event.pointerType !== 'touch')
                          props.onLevels?.(model, event.currentTarget, 'hover');
                      }}
                      onPointerLeave={() => props.onLevelsLeave?.()}
                      onClick={(event) => props.onLevels?.(model, event.currentTarget, 'keyboard')}
                      onKeyDown={(event) => {
                        if (event.key !== 'ArrowRight') return;
                        event.preventDefault();
                        props.onLevels?.(model, event.currentTarget, 'keyboard');
                      }}
                    >
                      <ChevronRight class="ura-cmp-icon-sm" aria-hidden="true" />
                    </button>
                  </Show>
                </div>
              );
            }}
          </For>
          <Show when={range().end < props.models.length}>
            <div
              class="ura-cmp-model-spacer"
              aria-hidden="true"
              style={{ height: `${(props.models.length - range().end) * range().row}px` }}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}
