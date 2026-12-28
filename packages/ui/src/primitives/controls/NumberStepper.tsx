import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { Minus, Plus, RotateCcw } from '../icon';
import { NumberWheel } from '../motion';
import { createPrimitiveId, PrimitiveErrorNote, PrimitiveStatusNote } from '../shared';
import { createHoldRepeat } from './hold-repeat';

/** Props for {@link NumberStepper}. */
export interface NumberStepperProps {
  readonly id?: string;
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unit?: string;
  /** `md` is a pill, `lg` a bare 42px headline between its buttons. */
  readonly size?: 'md' | 'lg';
  readonly defaultValue?: number;
  readonly resetLabel?: string;
  readonly decrementLabel?: string;
  readonly incrementLabel?: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: number) => void;
}

/** Decimal places of a number, counting exponent notation (`1.5e-7` has 8). */
function decimalPlaces(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  const [mantissa = '', exponent = '0'] = value.toExponential().split('e');
  const fraction = mantissa.split('.')[1]?.length ?? 0;
  return Math.max(0, Math.min(20, fraction - Number(exponent)));
}

/**
 * @primitive NumberStepper
 * @invariants
 * - Pill-shaped `- [input] +` stepper (`rounded-pill`, `36px` height, `tabular-nums` editable numeric
 *   input); `size="lg"` drops the pill for a 42px number. The optional `unit` sits right after the number;
 *   clicking it focuses the input.
 * - Holding a button repeats. Steps and resets turn the number on a `NumberWheel`; typed and outside changes swap it.
 * - Typed text counts when the field is left, on Enter, or when a button steps on from it.
 * - With `defaultValue`, a circular reset button leads the pill. It is hidden (its space kept) while the
 *   value is the default, so the pill never moves. In grid rows it stays at the trailing edge.
 * - Clamps updates to `[min, max]` and suppresses changes while `disabled` or `loading`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; zero raw CSS literals.
 * @consumers `AutomationTrigger` (`lg`), `AppearancePanel` (`Interface/Chat/Terminal/Editor font size`, `Spacing density`), future Terminal & Agent settings
 */
export function NumberStepper(props: NumberStepperProps): JSX.Element {
  const errorId = createPrimitiveId('stepper-error');
  /** What someone is typing, until it is taken over or dropped. */
  const [typed, setTyped] = createSignal<string | null>(null);
  const [turned, setTurned] = createSignal<{ value: number; direction: -1 | 1 } | null>(null);
  let inputEl: HTMLInputElement | undefined;

  const step = (): number => (props.step !== undefined && props.step > 0 ? props.step : 1);
  /**
   * Decimal places to keep: the most of the step, `min` and the default, so `0.1` and `1e-7` steps
   * round cleanly and a 0.25 start with a 0.5 step stays on 0.25, 0.75, …
   */
  const decimals = (): number =>
    Math.max(decimalPlaces(step()), decimalPlaces(props.min), decimalPlaces(props.defaultValue));
  const roundToStep = (next: number): number => Number(next.toFixed(decimals()));
  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const canDecrement = (): boolean => !isBlocked() && props.value > props.min;
  const canIncrement = (): boolean => !isBlocked() && props.value < props.max;
  const isDefault = (): boolean =>
    props.defaultValue !== undefined && props.value === props.defaultValue;
  const shownText = (): string => typed() ?? String(props.value);
  const direction = (): -1 | 0 | 1 => {
    const last = turned();
    return last?.value === props.value ? last.direction : 0;
  };
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  const commit = (next: number, turn = true): number => {
    const clamped = Math.min(props.max, Math.max(props.min, roundToStep(next)));
    setTyped(null);
    if (clamped !== props.value) {
      setTurned(turn ? { value: clamped, direction: clamped > props.value ? 1 : -1 } : null);
      props.onChange(clamped);
    }
    return clamped;
  };

  /** The number in the typed text, or the value when there is none. */
  const typedNumber = (): number => {
    const text = typed()?.trim() ?? '';
    const parsed = Number(text);
    return text === '' || !Number.isFinite(parsed) ? props.value : parsed;
  };
  const commitTyped = (): void => {
    if (typed() !== null && !isBlocked()) commit(typedNumber(), false);
  };
  /** Moves one step and reports whether another one is possible. */
  const stepBy = (sign: -1 | 1): boolean => {
    if (isBlocked()) return false;
    const next = commit(typedNumber() + sign * step());
    return sign > 0 ? next < props.max : next > props.min;
  };
  const decrement = createHoldRepeat(() => stepBy(-1));
  const increment = createHoldRepeat(() => stepBy(1));

  const handleInputKeyDown = (event: KeyboardEvent): void => {
    if (isBlocked()) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepBy(event.key === 'ArrowUp' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commitTyped();
      inputEl?.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setTyped(null);
      inputEl?.blur();
    }
  };

  return (
    <div class="flex flex-col gap-2 font-ui">
      <fieldset
        id={props.id}
        aria-label={props.ariaLabel}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-describedby={hasError() ? errorId : undefined}
        class="ura-stepper-wrap"
        data-size={props.size ?? 'md'}
      >
        <Show when={props.defaultValue !== undefined}>
          <button
            type="button"
            class="ura-prop-reset-btn"
            aria-label={props.resetLabel ?? `Reset ${props.ariaLabel}`}
            data-tooltip={props.resetLabel ?? `Reset ${props.ariaLabel}`}
            disabled={isBlocked() || isDefault()}
            onClick={() => {
              if (props.defaultValue !== undefined && !isBlocked()) {
                commit(props.defaultValue);
              }
            }}
          >
            <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
          </button>
        </Show>
        <div class="ura-stepper-track" data-error={hasError() ? 'true' : undefined}>
          <button
            type="button"
            class="ura-stepper-btn"
            aria-label={props.decrementLabel ?? `Decrease ${props.ariaLabel}`}
            data-ripple={canDecrement() ? 'true' : undefined}
            disabled={!canDecrement()}
            {...decrement}
          >
            <Minus class="ura-stepper-icon stroke-icon" aria-hidden="true" />
          </button>
          <label class="ura-stepper-value-wrap">
            <span
              class="ura-stepper-number font-ui"
              data-typing={typed() === null ? undefined : 'true'}
              // Hug the digits so the unit reads as part of the number.
              style={{ '--ura-stepper-chars': String(Math.max(1, shownText().length)) }}
            >
              <input
                ref={(el) => {
                  inputEl = el;
                }}
                type="text"
                inputmode={decimals() > 0 ? 'decimal' : 'numeric'}
                aria-label={props.ariaLabel}
                class="ura-stepper-value"
                value={shownText()}
                disabled={isBlocked()}
                onFocus={(event) => event.currentTarget.select()}
                // The digits under the wheel are see-through, so there is no caret to place before typing.
                onClick={(event) => {
                  if (typed() === null) event.currentTarget.select();
                }}
                onInput={(event) => {
                  const cleaned = event.currentTarget.value.replace(
                    decimals() > 0 ? /[^0-9.-]/g : /[^0-9-]/g,
                    '',
                  );
                  setTyped(cleaned);
                  if (cleaned !== event.currentTarget.value) {
                    event.currentTarget.value = cleaned;
                  }
                }}
                onBlur={commitTyped}
                onKeyDown={handleInputKeyDown}
              />
              <NumberWheel value={props.value} direction={direction()} />
            </span>
            <Show when={props.unit}>
              {(unit) => <span class="ura-stepper-unit">{unit()}</span>}
            </Show>
          </label>
          <button
            type="button"
            class="ura-stepper-btn"
            aria-label={props.incrementLabel ?? `Increase ${props.ariaLabel}`}
            data-ripple={canIncrement() ? 'true' : undefined}
            disabled={!canIncrement()}
            {...increment}
          >
            <Plus class="ura-stepper-icon stroke-icon" aria-hidden="true" />
          </button>
        </div>
      </fieldset>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );
}
