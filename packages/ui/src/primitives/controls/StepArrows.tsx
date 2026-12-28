import type { JSX } from '@solidjs/web';
import { ChevronDown } from '../icon';
import { createHoldRepeat } from './hold-repeat';

/** Props for {@link StepArrows}. */
export interface StepArrowsProps {
  readonly size: 'md' | 'lg';
  readonly upLabel: string;
  readonly downLabel: string;
  readonly disabled?: boolean;
  readonly upDisabled?: boolean;
  readonly downDisabled?: boolean;
  /** Moves one step and reports whether another one is possible. */
  readonly onStep: (sign: -1 | 1) => boolean;
}

/**
 * @primitive StepArrows
 * @invariants
 * - An up and a down arrow, round and without an outline: stacked in `lg`, down before up in a row in `md`.
 * - Holding one repeats (`createHoldRepeat`) until `onStep` returns `false`.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `TimeField`, `DatePicker`, `NumberStepper` (`lg`)
 */
export function StepArrows(props: StepArrowsProps): JSX.Element {
  const up = createHoldRepeat(() => props.onStep(1));
  const down = createHoldRepeat(() => props.onStep(-1));
  return (
    <span class="ura-step-arrows" data-size={props.size}>
      <button
        type="button"
        class="ura-step-arrow"
        aria-label={props.upLabel}
        disabled={props.disabled || props.upDisabled}
        {...up}
      >
        <ChevronDown class="stroke-icon rotate-180" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="ura-step-arrow"
        aria-label={props.downLabel}
        disabled={props.disabled || props.downDisabled}
        {...down}
      >
        <ChevronDown class="stroke-icon" aria-hidden="true" />
      </button>
    </span>
  );
}
