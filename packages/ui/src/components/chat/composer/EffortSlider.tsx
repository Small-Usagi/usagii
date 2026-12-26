import type { JSX } from '@solidjs/web';
import { type DetentOption, DetentSlider } from '../../../primitives/controls/DetentSlider';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { clampEffortIndex, EFFORT_LEVELS, effortIdAt, effortMeta } from './effort-levels';

export interface EffortSliderProps {
  /** Effort index: 0 is Default (the harness picks), 1 to 5 are Low to Max. */
  value: number;
  onChange: (index: number) => void;
}

/** The levels on the slider: Low to Max. Default is not a level, so it has no stop of its own. */
export const EFFORT_SLIDER_LEVELS = EFFORT_LEVELS.filter((level) => level.id !== 'default');

/**
 * Composer reasoning-effort slider backed by the generic `<DetentSlider />` primitive. Its stops are
 * Low to Max; on Default the slider shows no thumb (`unsetLabel`), and picking a stop sets a level.
 */
export function EffortSlider(props: EffortSliderProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const index = () => clampEffortIndex(props.value);
  const meta = () => effortMeta(effortIdAt(index()));
  const options = (): readonly DetentOption[] =>
    EFFORT_SLIDER_LEVELS.map((level) => ({ id: level.id, label: t(level.labelKey) }));

  return (
    <DetentSlider
      ariaLabel={t('chat.composer.effort.label')}
      options={options()}
      value={Math.max(0, index() - 1)}
      tone={meta().id}
      sparkles={meta().sparkles}
      hideTicks
      {...(index() === 0 ? { unsetLabel: t('chat.composer.effort.level.default') } : {})}
      onChange={(stop) => props.onChange(stop + 1)}
    />
  );
}
