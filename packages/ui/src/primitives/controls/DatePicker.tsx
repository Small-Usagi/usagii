import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ChevronDown, ChevronLeft, ChevronRight } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';
import { usePrimitiveTranslate } from '../shared';
import { Button } from './Button';

/** Props for {@link DatePicker}. */
export interface DatePickerProps {
  /** Selected ISO date string (`YYYY-MM-DD`) or empty string. */
  readonly value: string;
  /** Invoked with the newly selected `YYYY-MM-DD` ISO date string. */
  readonly onChange: (isoDate: string) => void;
  /** Optional placeholder shown when `value` is empty. */
  readonly placeholder?: string;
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

  const todayIso = (): string => {
    const now = new Date();
    return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
  };

  const todayDisabled = (): boolean => props.min !== undefined && todayIso() < props.min;

  const selectToday = (): void => {
    const now = new Date();
    const iso = formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
    if (props.min !== undefined && iso < props.min) return;
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
    props.onChange(iso);
    setOpen(false);
  };

  return (
    <>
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
        onClick={() => {
          if (!props.disabled) setOpen((prev) => !prev);
        }}
      >
        <span class="ura-picker-trigger-left">
          <span class={cn('font-ui tabular-nums text-caption', !props.value && 'text-fg-muted')}>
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
          <Button
            size="xs"
            variant="ghost"
            iconOnly
            aria-label={t('primitive.date.previousMonth')}
            onClick={() => stepMonth(-1)}
          >
            <ChevronLeft class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </Button>
          <span class="ura-cal-month">{monthText(viewYear(), viewMonth())}</span>
          <Button
            size="xs"
            variant="ghost"
            iconOnly
            aria-label={t('primitive.date.nextMonth')}
            onClick={() => stepMonth(1)}
          >
            <ChevronRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </Button>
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
                    disabled={props.min !== undefined && iso() < props.min}
                    data-selected={iso() === props.value ? 'true' : undefined}
                    onClick={() => {
                      props.onChange(iso());
                      setOpen(false);
                    }}
                  >
                    {cell.day}
                  </button>
                )}
              </Show>
            )}
          </For>
        </div>

        <div class="ura-cal-foot">
          <Button size="xs" variant="ghost" disabled={todayDisabled()} onClick={selectToday}>
            {t('primitive.date.today')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
            {t('primitive.date.done')}
          </Button>
        </div>
      </GlassPopover>
    </>
  );
}
