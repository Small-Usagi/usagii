import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { ChevronDown } from '../icon';
import { NumberWheel } from '../motion';
import { usePrimitiveTranslate } from '../shared';
import { createHoldRepeat } from './hold-repeat';

/** Props for {@link TimeField}. */
export interface TimeFieldProps {
  /** `HH:mm`, 24 hours. */
  readonly value: string;
  /** Names the group; the two fields have their own names. */
  readonly ariaLabel: string;
  readonly hourLabel: string;
  readonly minuteLabel: string;
  /** `md` is a 36px field, `lg` a bare 42px headline. */
  readonly size?: 'md' | 'lg';
  /** Minutes one press of an arrow button adds or takes away. */
  readonly stepMinutes?: number;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}

const DAY = 1_440;
const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * @primitive TimeField
 * @invariants
 * - An hour, a minute and two arrow buttons; the value is always a valid 24-hour `HH:mm`.
 * - The buttons move the whole time by `stepMinutes` (30) and wrap around midnight. Holding one repeats.
 * - Typing is free until the field is left: each digit already counts, and too high a number becomes the highest.
 *   Two digits in the hour move on to the minute.
 * - Arrow Up and Down move the time by an hour in the hour and by 5 minutes in the minute.
 * - Steps turn the digits on a `NumberWheel`; typed and outside changes swap them.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger`, `AutomationConditions` (`features/automations`)
 */
export function TimeField(props: TimeFieldProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draft, setDraft] = createSignal<{ part: 0 | 1; text: string } | null>(null);
  const [stepped, setStepped] = createSignal<{ value: string; direction: -1 | 1 } | null>(null);
  let minuteEl: HTMLInputElement | undefined;

  const parts = (): [number, number] => {
    const [hour = 0, minute = 0] = props.value.split(':').map(Number);
    return [hour || 0, minute || 0];
  };
  const stepMinutes = (): number => props.stepMinutes ?? 30;
  const direction = (): -1 | 0 | 1 => {
    const last = stepped();
    return last?.value === props.value ? last.direction : 0;
  };
  const typedIn = (part: 0 | 1): string | undefined => {
    const typed = draft();
    return typed?.part === part ? typed.text : undefined;
  };

  const type = (part: 0 | 1, value: number): void => {
    const [hour, minute] = parts();
    const next = part === 0 ? `${pad(value)}:${pad(minute)}` : `${pad(hour)}:${pad(value)}`;
    if (next === props.value) return;
    setStepped(null);
    props.onChange(next);
  };
  const move = (minutes: number): boolean => {
    if (props.disabled) return false;
    const [hour, minute] = parts();
    const total = (((hour * 60 + minute + minutes) % DAY) + DAY) % DAY;
    const value = `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
    setDraft(null);
    setStepped({ value, direction: minutes > 0 ? 1 : -1 });
    props.onChange(value);
    return true;
  };

  const later = createHoldRepeat(() => move(stepMinutes()));
  const earlier = createHoldRepeat(() => move(-stepMinutes()));

  const field = (part: 0 | 1, max: number, keyMinutes: number): JSX.Element => (
    <span class="ura-time-part" data-typing={typedIn(part) === undefined ? undefined : 'true'}>
      <input
        ref={(el) => {
          if (part === 1) minuteEl = el;
        }}
        type="text"
        inputmode="numeric"
        maxlength={2}
        class="ura-time-input"
        aria-label={part === 0 ? props.hourLabel : props.minuteLabel}
        value={typedIn(part) ?? pad(parts()[part])}
        disabled={props.disabled}
        onFocus={(event) => event.currentTarget.select()}
        // The digits under the wheel are see-through, so there is no caret to place before typing.
        onClick={(event) => {
          if (typedIn(part) === undefined) event.currentTarget.select();
        }}
        onBlur={() => setDraft(null)}
        onInput={(event) => {
          const text = event.currentTarget.value.replace(/\D/g, '');
          event.currentTarget.value = text;
          setDraft({ part, text });
          if (text) type(part, Math.min(Number(text), max));
          if (part === 0 && text.length === 2) minuteEl?.focus();
        }}
        onKeyDown={(event) => {
          const sign = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
          if (sign === 0) return;
          event.preventDefault();
          move(sign * keyMinutes);
        }}
      />
      <NumberWheel value={parts()[part]} direction={direction()} format={pad} />
    </span>
  );

  return (
    <fieldset
      class="ura-time-field"
      data-size={props.size ?? 'md'}
      aria-label={props.ariaLabel}
      disabled={props.disabled}
    >
      {field(0, 23, 60)}
      <span class="ura-time-colon" aria-hidden="true">
        :
      </span>
      {field(1, 59, 5)}
      <span class="ura-time-steps">
        <button
          type="button"
          class="ura-time-step"
          aria-label={t('primitive.timeLater', { count: stepMinutes() })}
          disabled={props.disabled}
          {...later}
        >
          <ChevronDown class="stroke-icon rotate-180" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="ura-time-step"
          aria-label={t('primitive.timeEarlier', { count: stepMinutes() })}
          disabled={props.disabled}
          {...earlier}
        >
          <ChevronDown class="stroke-icon" aria-hidden="true" />
        </button>
      </span>
    </fieldset>
  );
}
