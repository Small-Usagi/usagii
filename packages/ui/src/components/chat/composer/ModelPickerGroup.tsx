import type { JSX } from '@solidjs/web';
import { createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { ChevronDown, ChevronRight, Star } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { EffortLevelId } from './effort-levels';
import { ProviderMark } from './ProviderMark';

export interface PickerModel {
  modelId: string;
  displayName: string;
  provider: string;
  providerId?: string;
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
}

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

export function ModelPickerGroup(props: ModelPickerGroupProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  // Keys that follow a row or name across redraws, so the list can slide them to new places.
  const flipGroup = () =>
    props.favorite ? 'favorites' : `${props.providerId ?? ''}:${props.label}`;
  const selected = (model: PickerModel) =>
    model.modelId === props.selectedModelId && model.providerId === props.selectedProviderId;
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
        <div id={id} role="listbox" aria-labelledby={`${id}-head`} class="ura-cmp-model-list">
          <For each={props.models}>
            {(model, index) => {
              let arrow: HTMLButtonElement | undefined;
              return (
                <div
                  role="presentation"
                  class={cn('ura-cmp-model-row', cascade(index()).classList)}
                  data-flip-key={`row|${flipGroup()}|${model.providerId ?? ''}|${model.modelId}`}
                  style={cascade(index()).style}
                >
                  <button
                    type="button"
                    role="option"
                    class="ura-cmp-option ura-cmp-model"
                    aria-label={model.displayName}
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
                    onClick={() => props.onSelect(model)}
                    onKeyDown={props.onRowKey}
                  >
                    <span class="ura-cmp-model-name" title={model.displayName}>
                      {model.displayName}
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
                      { model: model.displayName },
                    )}
                    onClick={() => {
                      // Removing a star from Favorites may remove the focused row immediately.
                      if (props.favorite) document.getElementById(`${id}-head`)?.focus();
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
                      aria-label={t('chat.composer.model.levels', { model: model.displayName })}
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
        </div>
      </Show>
    </div>
  );
}
