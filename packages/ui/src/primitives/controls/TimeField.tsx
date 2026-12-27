import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { Clock } from '../icon';

/** Props for {@link TimeField}. */
export interface TimeFieldProps {
  /** `HH:mm`, 24 hours. */
  readonly value: string;
  /** Names the group; the two fields have their own names. */
  readonly ariaLabel: string;
  readonly hourLabel: string;
  readonly minuteLabel: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * @primitive TimeField
 * @invariants
 * - One 36px field (`--ura-radius-control`) with an hour and a minute; the value is always a valid 24-hour `HH:mm`.
 * - Typing is free until the field is left: each digit already counts, and too high a number becomes the highest.
 *   Two digits in the hour move on to the minute.
 * - Arrow Up and Down step the hour by 1 and the minute by 5, and wrap around.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger`, `AutomationConditions` (`features/automations`)
 */
export function TimeField(props: TimeFieldProps): JSX.Element {
  const [draft, setDraft] = createSignal<{ part: 0 | 1; text: string } | null>(null);
  let minuteEl: HTMLInputElement | undefined;

  const parts = (): [number, number] => {
    const [hour = 0, minute = 0] = props.value.split(':').map(Number);
    return [hour || 0, minute || 0];
  };
  const set = (part: 0 | 1, value: number): void => {
    const [hour, minute] = parts();
    const next = part === 0 ? `${pad(value)}:${pad(minute)}` : `${pad(hour)}:${pad(value)}`;
    if (next !== props.value) props.onChange(next);
  };
  const shown = (part: 0 | 1): string => {
    const typed = draft();
    return typed?.part === part ? typed.text : pad(parts()[part]);
  };

  const field = (part: 0 | 1, max: number, step: number): JSX.Element => (
    <input
      ref={(el) => {
        if (part === 1) minuteEl = el;
      }}
      type="text"
      inputmode="numeric"
      maxlength={2}
      class="ura-time-part"
      aria-label={part === 0 ? props.hourLabel : props.minuteLabel}
      value={shown(part)}
      disabled={props.disabled}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => setDraft(null)}
      onInput={(event) => {
        const text = event.currentTarget.value.replace(/\D/g, '');
        event.currentTarget.value = text;
        setDraft({ part, text });
        if (text) set(part, Math.min(Number(text), max));
        if (part === 0 && text.length === 2) minuteEl?.focus();
      }}
      onKeyDown={(event) => {
        const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
        if (direction === 0) return;
        event.preventDefault();
        setDraft(null);
        const count = max + 1;
        set(part, (parts()[part] + direction * step + count) % count);
      }}
    />
  );

  return (
    <fieldset class="ura-time-field" aria-label={props.ariaLabel} disabled={props.disabled}>
      <Clock class="stroke-icon ura-time-icon" aria-hidden="true" />
      {field(0, 23, 1)}
      <span aria-hidden="true">:</span>
      {field(1, 59, 5)}
    </fieldset>
  );
}
