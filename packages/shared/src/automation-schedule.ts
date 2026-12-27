import { Cron } from 'croner';
import type { AutomationSchedule } from './automations';

const MIN_INTERVAL_MS = 5 * 60_000;

export const AUTOMATION_SCHEDULE_ERRORS = {
  invalid_cron: 'Not a valid 5-field cron expression: minute hour day-of-month month day-of-week.',
  never_runs: 'This schedule never runs. Check the day and month.',
  interval_too_short: 'An interval must be at least 5 minutes.',
  no_day: 'Choose a day of the month, or its last day.',
} as const;
export type AutomationScheduleError = keyof typeof AUTOMATION_SCHEDULE_ERRORS;

export function isTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return timezone.length > 0;
  } catch {
    return false;
  }
}

/**
 * @primitive compileScheduleToCron
 * @invariants Pure. Returns a 5-field expression, with `L` for the last day of the month. `once` and `interval`
 * have none: cron can't say "every 45 minutes", because a step starts over each hour.
 * @consumers `nextRunsOf`, `checkSchedule`
 */
export function compileScheduleToCron(schedule: AutomationSchedule): string | null {
  if (schedule.type === 'once' || schedule.type === 'interval') return null;
  if (schedule.type === 'cron') return schedule.expression;
  const [hour, minute] = schedule.time.split(':').map(Number);
  const at = `${minute} ${hour}`;
  switch (schedule.type) {
    case 'daily':
      return `${at} * * ${schedule.weekdaysOnly ? '1-5' : '*'}`;
    case 'weekly':
      return `${at} * * ${schedule.daysOfWeek.toSorted((a, b) => a - b).join(',')}`;
    case 'monthly': {
      const days = schedule.daysOfMonth.toSorted((a, b) => a - b).map(String);
      return `${at} ${[...days, ...(schedule.lastDayOfMonth ? ['L'] : [])].join(',')} * *`;
    }
  }
}

function cronOf(pattern: string, timezone: string): Cron | null {
  // Croner also takes seconds, years and names such as `@daily`; the contract is five fields.
  if (pattern.trim().split(/\s+/).length !== 5) return null;
  try {
    return new Cron(pattern, { timezone, paused: true });
  } catch {
    return null;
  }
}

function instantOf(at: string, timezone: string): number {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(at)) return Date.parse(at);
  return new Cron(at, { timezone, paused: true }).nextRun(new Date(0))?.getTime() ?? Number.NaN;
}

/**
 * @primitive nextRunsOf
 * @invariants
 * - Pure: the runs strictly after `after`, oldest first; empty when there are none.
 * - Wall-clock schedules follow the time zone. A time skipped in spring runs just after the jump; one that
 *   repeats in autumn runs once.
 * - Intervals count from `anchor`, so a late run never shifts the ones after it.
 * @consumers `AutomationScheduleRunner`, `automations.previewSchedule`, `checkSchedule`
 */
export function nextRunsOf(
  schedule: AutomationSchedule,
  timezone: string,
  count: number,
  after: number,
  anchor: number = after,
): number[] {
  if (schedule.type === 'once') {
    const at = instantOf(schedule.at, timezone);
    return at > after ? [at] : [];
  }
  if (schedule.type === 'interval') {
    const step = schedule.every * (schedule.unit === 'hours' ? 3_600_000 : 60_000);
    const first = anchor + step * Math.max(1, Math.floor((after - anchor) / step) + 1);
    return Array.from({ length: count }, (_, i) => first + i * step);
  }
  const cron = cronOf(compileScheduleToCron(schedule) ?? '', timezone);
  return cron?.nextRuns(count, new Date(after)).map((run) => run.getTime()) ?? [];
}

/** What is wrong with a schedule, or null. A `once` in the past is allowed: that is how a finished one looks. */
export function checkSchedule(
  schedule: AutomationSchedule,
  timezone: string,
): AutomationScheduleError | null {
  if (schedule.type === 'once') return null;
  if (schedule.type === 'interval') {
    const step = schedule.every * (schedule.unit === 'hours' ? 3_600_000 : 60_000);
    return step < MIN_INTERVAL_MS ? 'interval_too_short' : null;
  }
  if (schedule.type === 'monthly' && !schedule.lastDayOfMonth && schedule.daysOfMonth.length === 0)
    return 'no_day';
  // An unknown time zone has its own message.
  const cron = cronOf(
    compileScheduleToCron(schedule) ?? '',
    isTimeZone(timezone) ? timezone : 'UTC',
  );
  if (!cron) return 'invalid_cron';
  return cron.nextRun() ? null : 'never_runs';
}
