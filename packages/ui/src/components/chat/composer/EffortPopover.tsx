import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';
import {
  EffortSlider,
  type EffortSliderProps,
  knownDefault,
  shownLevel,
  sliderLevels,
} from './EffortSlider';
import { effortMeta } from './effort-levels';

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

/**
 * The effort popover: the title and the level shown, the shortcut, the slider and its stop labels.
 * With a known default its stop carries a quiet `def` mark, and that stop is the way back. With no
 * known default, a Default button beside the shortcut is on until a level is picked, and clears the
 * pick again. Default is not a level, so it is never a stop on the slider.
 */
export function EffortPopover(props: EffortPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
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
      <EffortPanel {...props} />
    </ComposerPopover>
  );
}

/** Props for {@link EffortPanel}: the slider's own, plus the shortcut shown in its header. */
export interface EffortPanelProps extends EffortSliderProps {
  showShortcut?: boolean;
  shortcutLabel?: string | null;
}

/** The popover's body (header, slider and stop labels), also shown on its own on the kit page. */
export function EffortPanel(props: EffortPanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const levels = () => sliderLevels(props.levels);
  const defaultLevel = () => knownDefault(props.levels, props.defaultValue);
  const shown = () => shownLevel(props);
  const meta = () => effortMeta(shown() ?? 'default');
  const resolvedShortcut = (): string | null =>
    props.shortcutLabel !== undefined ? props.shortcutLabel : t('chat.composer.effort.shortcut');
  const pick = (id: string): void => props.onChange(id === defaultLevel() ? undefined : id);
  return (
    <>
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="ura-cmp-effort-title">{t('chat.composer.effort.label')}</span>
          <Show when={meta()} keyed>
            {(level) => (
              <span class={`ura-cmp-effort-level ${level.toneClass}`}>{t(level.labelKey)}</span>
            )}
          </Show>
        </div>
        <div class="ura-cmp-effort-actions">
          <Show when={defaultLevel() === undefined}>
            <button
              type="button"
              class="ura-cmp-effort-default"
              aria-pressed={shown() === undefined ? 'true' : 'false'}
              onClick={() => props.onChange(undefined)}
            >
              {t('chat.composer.effort.level.default')}
            </button>
          </Show>
          <Show when={props.showShortcut !== false && resolvedShortcut()}>
            {(label) => <kbd class="ura-cmp-kbd">{label()}</kbd>}
          </Show>
        </div>
      </div>
      <EffortSlider
        levels={props.levels}
        value={props.value}
        {...(props.defaultValue !== undefined ? { defaultValue: props.defaultValue } : {})}
        onChange={props.onChange}
      />
      <div class="ura-effort-ticks" data-marked={defaultLevel() ? 'true' : undefined}>
        <For each={levels()}>
          {(id, stop) => (
            <button
              type="button"
              class="ura-effort-tick"
              style={{
                '--ura-effort-dot': levels().length > 1 ? stop() / (levels().length - 1) : 1,
              }}
              aria-label={t(effortMeta(id).labelKey)}
              aria-current={id === shown() ? 'true' : 'false'}
              onClick={() => pick(id)}
            >
              {t(effortMeta(id).tickKey)}
              <Show when={id === defaultLevel()}>
                <span class="ura-effort-tick-def">{t('chat.composer.effort.tick.default')}</span>
              </Show>
            </button>
          )}
        </For>
      </div>
    </>
  );
}
