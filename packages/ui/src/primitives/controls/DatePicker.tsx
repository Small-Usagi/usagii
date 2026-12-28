import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ChevronDown, ChevronLeft, ChevronRight } from '../icon';
import { NumberWheel } from '../motion';
import { GlassPopover } from '../overlay/GlassPopover';
import { usePrimitiveTranslate } from '../shared';
import { QuickPicks } from './QuickPicks';
import { StepArrows } from './StepArrows';

/** Props for {@link DatePicker}. */
export interface DatePickerProps {
  /** Selected ISO date string (`YYYY-MM-DD`) or empty string. */
  readonly value: string;
  /** Invoked with the newly selected `YYYY-MM-DD` ISO date string. */
  readonly onChange: (isoDate: string) => void;
  /** Optional placeholder shown when `value` is empty. */
  readonly placeholder?: string;
  /** `md` is a 36px field; `lg` a bare 42px day beside its month and weekday, with arrows that step a day. */
  readonly size?: 'md' | 'lg';
  /** Text for the chosen date in place of `YYYY-MM-DD`. */
  readonly displayValue?: string;
  /** The first `YYYY-MM-DD` that can be chosen. */
  readonly min?: string;
  /** Disables opening the calendar popover. */
  readonly disabled?: boolean;
  /** Accessible label for the trigger button and calendar dialog. */
  readonly ariaLabel?: string;
  /** Optional layout classes merged onto the trigger button via `cn()`. */
  readonly class?: string;
}

/** The language the app is shown in. */
const language = (): string | undefined => document.documentElement.lang || undefined;
const monthText = (year: number, month: number): string =>
  new Intl.DateTimeFormat(language(), { month: 'long', year: 'numeric' }).format(
    new Date(year, month, 1),
  );
/** Sunday first, two letters where the language has that many. */
const dayLabels = (): string[] => {
  const format = new Intl.DateTimeFormat(language(), { weekday: 'short' });
  return Array.from({ length: 7 }, (_, day) =>
    format.format(new Date(2024, 0, 7 + day)).slice(0, 2),
  );
};

/** Parses a `YYYY-MM-DD` string into year/monthIndex(0-11)/day, or `null` when invalid. */
export function parseIsoDate(raw: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const probe = new Date(year, month, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

/** Formats year, 0-based month, and day into a `YYYY-MM-DD` ISO string. */
export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isoOf(date: Date): string {
  return formatIsoDate(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The date `days` after `iso`, or after today when `iso` is not a date. */
function addDays(iso: string, days: number): string {
  const from = parseIsoDate(iso);
  const now = new Date();
  return isoOf(
    from
      ? new Date(from.year, from.month, from.day + days)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate() + days),
  );
}

interface CalendarCell {
  readonly key: string;
  readonly day: number | null;
  readonly iso: string | null;
}

/**
 * @primitive DatePicker
 * @invariants
 * - Renders a `12px` (`rounded-control`) trigger button opening a monthly calendar inside `<GlassPopover />`,
 *   automatically inheriting WebView2 `SetWindowRgn` cutout coordination and Escape/outside-click dismissal.
 * - `size="lg"` shows the day as a headline that opens the same calendar. Its arrows move a day and repeat while
 *   held, and its day, month and weekday turn on `NumberWheel`s. Today and tomorrow are named as such.
 * - The calendar opens on the chosen month, marks today, and has shortcuts for today, tomorrow and in a week.
 * - Month and day names follow the app's language. Dates before `min` can't be chosen.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiForm`, `AutomationTrigger`, future date-filtered panels
 */
export function DatePicker(props: DatePickerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let triggerRef: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);

  const initialParts = (): { year: number; month: number } => {
    const parsed = parseIsoDate(props.value);
    if (parsed) return { year: parsed.year, month: parsed.month };
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  };

  const [viewYear, setViewYear] = createSignal(initialParts().year);
  const [viewMonth, setViewMonth] = createSignal(initialParts().month);

  createEffect(
    () => props.value,
    (value) => {
      const parsed = parseIsoDate(value);
      if (parsed) {
        setViewYear(parsed.year);
        setViewMonth(parsed.month);
      }
    },
  );

  const [turned, setTurned] = createSignal<{ value: string; direction: -1 | 1 } | null>(null);
  const direction = (): -1 | 0 | 1 => {
    const last = turned();
    return last?.value === props.value ? last.direction : 0;
  };
  const isTooEarly = (iso: string): boolean => props.min !== undefined && iso < props.min;
  const choose = (iso: string): void => {
    if (iso === props.value) return;
    setTurned({ value: iso, direction: iso > props.value ? 1 : -1 });
    props.onChange(iso);
  };
  const stepDay = (sign: -1 | 1): boolean => {
    const next = addDays(props.value, sign);
    if (props.disabled || isTooEarly(next)) return false;
    choose(next);
    return !isTooEarly(addDays(next, sign));
  };
  const toggle = (): void => {
    if (props.disabled) return;
    if (!open()) {
      setViewYear(initialParts().year);
      setViewMonth(initialParts().month);
    }
    setOpen(!open());
  };

  const cells = createMemo<readonly CalendarCell[]>(() => {
    const y = viewYear();
    const m = viewMonth();
    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const out: CalendarCell[] = [];
    for (let i = 0; i < firstDow; i += 1) {
      out.push({ key: `pad-${i}`, day: null, iso: null });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = formatIsoDate(y, m, d);
      out.push({ key: iso, day: d, iso });
    }
    return out;
  });

  const stepMonth = (delta: number): void => {
    const nextMonth = viewMonth() + delta;
    if (nextMonth < 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else if (nextMonth > 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth(nextMonth);
    }
  };

  const shortcuts = (): { readonly label: string; readonly iso: string }[] => [
    { label: t('primitive.date.today'), iso: addDays('', 0) },
    { label: t('primitive.date.tomorrow'), iso: addDays('', 1) },
    { label: t('primitive.date.inAWeek'), iso: addDays('', 7) },
  ];
  const pick = (iso: string): void => {
    choose(iso);
    setOpen(false);
  };

  const chosen = (): Date | null => {
    const parsed = parseIsoDate(props.value);
    return parsed && new Date(parsed.year, parsed.month, parsed.day);
  };
  const part = (options: Intl.DateTimeFormatOptions): string => {
    const date = chosen();
    return date ? new Intl.DateTimeFormat(language(), options).format(date) : '';
  };
  const weekday = (): string => {
    const near = shortcuts()
      .slice(0, 2)
      .find((entry) => entry.iso === props.value);
    return near?.label ?? part({ weekday: 'long' });
  };
  /** The words the weekday can be, stacked unseen so the widest keeps the arrows in place. */
  const weekdayWords = (): string[] => {
    const format = new Intl.DateTimeFormat(language(), { weekday: 'long' });
    return [
      ...Array.from({ length: 7 }, (_, day) => format.format(new Date(2024, 0, 7 + day))),
      t('primitive.date.today'),
      t('primitive.date.tomorrow'),
    ];
  };

  return (
    <>
      <Show
        when={props.size === 'lg'}
        fallback={
          <button
            ref={(el) => {
              triggerRef = el;
            }}
            type="button"
            disabled={props.disabled}
            aria-label={props.ariaLabel ?? 'Choose date'}
            aria-expanded={open() ? 'true' : 'false'}
            aria-haspopup="dialog"
            data-date-picker="true"
            class={cn('ura-picker-trigger', props.class)}
            onClick={toggle}
          >
            <span class="ura-picker-trigger-left">
              <span
                class={cn('font-ui tabular-nums text-caption', !props.value && 'text-fg-muted')}
              >
                {(props.value && props.displayValue) ||
                  props.value ||
                  (props.placeholder ?? 'YYYY-MM-DD')}
              </span>
            </span>
            <ChevronDown
              class="w-3.5 h-3.5 stroke-icon text-fg-muted shrink-0 ura-chevron"
              data-open={open() ? 'true' : 'false'}
              aria-hidden="true"
            />
          </button>
        }
      >
        <div class={cn('ura-date-field', props.class)}>
          <button
            ref={(el) => {
              triggerRef = el;
            }}
            type="button"
            disabled={props.disabled}
            aria-label={
              props.displayValue || props.value
                ? `${props.ariaLabel ?? 'Choose date'}: ${props.displayValue ?? props.value}`
                : (props.ariaLabel ?? 'Choose date')
            }
            aria-expanded={open() ? 'true' : 'false'}
            aria-haspopup="dialog"
            data-date-picker="true"
            class="ura-date-open"
            onClick={toggle}
          >
            <span class="ura-date-day">
              <NumberWheel value={chosen()?.getDate() ?? '–'} direction={direction()} />
            </span>
            <span class="ura-date-side">
              <span class="ura-date-month">
                <NumberWheel value={part({ month: 'short' })} direction={direction()} />
              </span>
              <span class="ura-date-weekday">
                <For each={weekdayWords()}>
                  {(word) => (
                    <span class="ura-date-sizer" aria-hidden="true">
                      {word}
                    </span>
                  )}
                </For>
                <NumberWheel value={weekday()} direction={direction()} />
              </span>
            </span>
          </button>
          <StepArrows
            size="lg"
            upLabel={t('primitive.date.nextDay')}
            downLabel={t('primitive.date.previousDay')}
            disabled={props.disabled}
            downDisabled={isTooEarly(addDays(props.value, -1))}
            onStep={stepDay}
          />
        </div>
      </Show>

      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        role="dialog"
        ariaLabel={props.ariaLabel ?? 'Calendar'}
        placement="down"
        align="start"
        anchorEl={() => triggerRef}
        class="ura-calendar-popover"
      >
        <div class="ura-cal-head">
          <span class="ura-cal-month">{monthText(viewYear(), viewMonth())}</span>
          <button
            type="button"
            class="ura-step-arrow ura-cal-nav"
            aria-label={t('primitive.date.previousMonth')}
            disabled={isTooEarly(isoOf(new Date(viewYear(), viewMonth(), 0)))}
            onClick={() => stepMonth(-1)}
          >
            <ChevronLeft class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="ura-step-arrow ura-cal-nav"
            aria-label={t('primitive.date.nextMonth')}
            onClick={() => stepMonth(1)}
          >
            <ChevronRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </button>
        </div>

        <div class="ura-cal-grid">
          <For each={dayLabels()}>{(dow) => <div class="ura-cal-dow">{dow}</div>}</For>
          <For each={cells()}>
            {(cell) => (
              <Show when={cell.day !== null && cell.iso} fallback={<div />}>
                {(iso) => (
                  <button
                    type="button"
                    class="ura-cal-day"
                    disabled={isTooEarly(iso())}
                    aria-current={iso() === addDays('', 0) ? 'date' : undefined}
                    data-selected={iso() === props.value ? 'true' : undefined}
                    onClick={() => pick(iso())}
                  >
                    {cell.day}
                  </button>
                )}
              </Show>
            )}
          </For>
        </div>

        <QuickPicks
          ariaLabel={t('primitive.quickPicks')}
          options={shortcuts().map(({ label, iso }) => ({
            value: iso,
            label,
            disabled: isTooEarly(iso),
          }))}
          onPick={pick}
        />
      </GlassPopover>
    </>
  );
}
