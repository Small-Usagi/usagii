import type { JSX } from '@solidjs/web';
import { type DetentOption, DetentSlider } from '../../../primitives/controls/DetentSlider';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { EFFORT_LEVEL_IDS, EFFORT_LEVELS, type EffortLevelId, effortMeta } from './effort-levels';

export interface EffortSliderProps {
  /** The model's levels, lowest first (a model may take fewer than the five). */
  readonly levels: readonly string[];
  /** The picked level, or `undefined` for no override: the harness picks. */
  readonly value: string | undefined;
  /** The level the model uses when nothing is picked, only where its catalog says so. */
  readonly defaultValue?: string;
  readonly onChange: (value: string | undefined) => void;
}

/** Every level the slider can show: Low to Max. Default is not a level, so it has no stop. */
export const EFFORT_SLIDER_LEVELS = EFFORT_LEVELS.filter((level) => level.id !== 'default');

const isLevelId = (id: string | undefined): id is EffortLevelId =>
  id !== undefined && (EFFORT_LEVEL_IDS as readonly string[]).includes(id) && id !== 'default';

/** The levels shown on the slider: the ones given that the app knows (even one), or all five. */
export function sliderLevels(levels: readonly string[]): readonly EffortLevelId[] {
  const known = levels.filter(isLevelId);
  return known.length > 0 ? known : EFFORT_SLIDER_LEVELS.map((level) => level.id);
}

/** A known default only counts when it is one of the slider's levels. */
export function knownDefault(
  levels: readonly string[],
  defaultValue: string | undefined,
): EffortLevelId | undefined {
  return isLevelId(defaultValue) && sliderLevels(levels).includes(defaultValue)
    ? defaultValue
    : undefined;
}

/** The level the slider shows: the pick, else the known default, else none (the Auto pill). */
export function shownLevel(props: EffortSliderProps): EffortLevelId | undefined {
  const levels = sliderLevels(props.levels);
  if (isLevelId(props.value) && levels.includes(props.value)) return props.value;
  return knownDefault(props.levels, props.defaultValue);
}

/**
 * Composer reasoning-effort slider backed by the generic `<DetentSlider />` primitive.
 * - With a known default and nothing picked, the thumb rests on the default stop.
 * - With no known default and nothing picked, the track holds a full-width "Auto · slide to pick"
 *   pill in place of the thumb; any click, drag or arrow key picks a level.
 * - Picking the known default clears the override, since the harness uses that level anyway.
 */
export function EffortSlider(props: EffortSliderProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const levels = () => sliderLevels(props.levels);
  const shown = () => shownLevel(props);
  const meta = () => effortMeta(shown() ?? 'default');
  const options = (): readonly DetentOption[] =>
    levels().map((id) => ({ id, label: t(effortMeta(id).labelKey) }));
  const pick = (stop: number): void => {
    const id = levels()[stop];
    props.onChange(
      id === undefined || id === knownDefault(props.levels, props.defaultValue) ? undefined : id,
    );
  };

  return (
    <DetentSlider
      ariaLabel={t('chat.composer.effort.label')}
      options={options()}
      value={Math.max(0, levels().indexOf(shown() ?? levels()[0] ?? 'low'))}
      tone={meta().id}
      sparkles={meta().sparkles}
      hideTicks
      {...(shown() === undefined
        ? {
            unsetLabel: t('chat.composer.effort.level.default'),
            unsetHint: t('chat.composer.effort.autoHint'),
          }
        : {})}
      onChange={pick}
    />
  );
}
