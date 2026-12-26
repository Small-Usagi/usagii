import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { IconButton } from '../../../primitives/controls/IconButton';
import { RotateCcw } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';
import { EFFORT_SLIDER_LEVELS, EffortSlider, type EffortSliderProps } from './EffortSlider';
import { clampEffortIndex, effortIdAt, effortMeta } from './effort-levels';

export interface EffortPopoverProps extends EffortSliderProps {
  open: boolean;
  onClose: () => void;
  anchor?: () => HTMLElement | undefined;
  id?: string;
  align?: 'start' | 'end';
  placement?: 'up' | 'down';
  showShortcut?: boolean;
  /** Resolved effective shortcut label; when explicitly `null`, hides the shortcut pill (unbound). */
  shortcutLabel?: string | null;
}

export function EffortPopover(props: EffortPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const meta = () => effortMeta(effortIdAt(props.value));
  const isDefault = () => clampEffortIndex(props.value) === 0;
  const resolvedShortcut = (): string | null =>
    props.shortcutLabel !== undefined ? props.shortcutLabel : t('chat.composer.effort.shortcut');
  return (
    <ComposerPopover
      open={props.open}
      onClose={props.onClose}
      anchor={props.anchor}
      id={props.id}
      align={props.align}
      placement={props.placement}
      role="dialog"
      label={t('chat.composer.effort.label')}
      class="ura-cmp-effort-pop"
      focusFirst={(surface) => surface.querySelector<HTMLElement>('[role="slider"]')?.focus()}
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="ura-cmp-effort-title">{t('chat.composer.effort.label')}</span>
          <Show when={meta()} keyed>
            {(level) => (
              <span class={`ura-cmp-effort-level ${level.toneClass}`}>{t(level.labelKey)}</span>
            )}
          </Show>
          <Show when={isDefault()}>
            <span class="ura-cmp-effort-hint">{t('chat.composer.effort.defaultHint')}</span>
          </Show>
        </div>
        <Show when={!isDefault()}>
          <IconButton
            size="xs"
            class="ura-cmp-effort-reset"
            ariaLabel={t('chat.composer.effort.useDefault')}
            dataTooltip={t('chat.composer.effort.useDefault')}
            icon={<RotateCcw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
            onClick={() => props.onChange(0)}
          />
        </Show>
        <Show when={props.showShortcut !== false && resolvedShortcut()}>
          {(label) => <kbd class="ura-cmp-kbd">{label()}</kbd>}
        </Show>
      </div>
      <EffortSlider value={props.value} onChange={props.onChange} />
      <div class="ura-effort-ticks">
        <For each={EFFORT_SLIDER_LEVELS}>
          {(level, stop) => (
            <button
              type="button"
              class="ura-effort-tick"
              style={{ '--ura-effort-dot': stop() / (EFFORT_SLIDER_LEVELS.length - 1) }}
              aria-label={t(level.labelKey)}
              aria-current={stop() + 1 === clampEffortIndex(props.value) ? 'true' : 'false'}
              onClick={() => props.onChange(stop() + 1)}
            >
              {t(level.tickKey)}
            </button>
          )}
        </For>
      </div>
    </ComposerPopover>
  );
}
