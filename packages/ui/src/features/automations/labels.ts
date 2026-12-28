import type { AutomationTarget } from '@usagii/shared';
import {
  type AutomationPredicate,
  type AutomationRuleDraft,
  type AutomationRunView,
  type AutomationTrigger,
  type AutomationView,
  type HarnessModelChoice,
  type ResolvedTarget,
  TRIGGER_SESSION,
} from '@usagii/shared';
import { effortMeta } from '../../components/chat/composer/effort-levels';
import type { CatalogKey } from '../../i18n/types';
import {
  type HarnessModels,
  harnessModelLabel,
} from '../../pages/settings/shared/HarnessModelField';
import type { PrimitiveTranslateFn } from '../../primitives';

/**
 * @feature Automation labels (`features/automations/labels.ts`)
 * @invariants
 * - Every text about a rule or run comes from here, so the list, the builder and the chat card say the same.
 * - Projects, sessions and agents are named, never shown by id: a deleted one keeps its last name, and one without a
 *   name is called that.
 * @consumers `AutomationsDrawer.tsx`, `AutomationBuilder.tsx`, `AutomationProposalCard.tsx`
 */
type T = PrimitiveTranslateFn;

const locale = (): string | undefined => document.documentElement.lang || undefined;

export const dayText = (at: number | Date): string =>
  new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(
    at,
  );
export const timeText = (at: number | Date): string =>
  new Intl.DateTimeFormat(locale(), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
export const momentText = (at: number): string => `${dayText(at)}, ${timeText(at)}`;

const UNITS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

/** "15 min", "2 hours". */
export const intervalText = (minutes: number): string =>
  new Intl.NumberFormat(
    locale(),
    minutes < 60
      ? { style: 'unit', unit: 'minute', unitDisplay: 'short' }
      : { style: 'unit', unit: 'hour', unitDisplay: 'long' },
  ).format(minutes < 60 ? minutes : minutes / 60);

/** "in 3 hours", "2 days ago". */
export function relativeText(at: number, now = Date.now()): string {
  const format = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const distance = at - now;
  const [unit, size] =
    UNITS.find(([, ms]) => Math.abs(distance) >= ms) ?? (['minute', 60_000] as const);
  return format.format(Math.round(distance / size), unit);
}

/** 0 is Sunday, as in the contract. */
export const weekdayText = (day: number, style: 'long' | 'short' | 'narrow' = 'short'): string =>
  new Intl.DateTimeFormat(locale(), { weekday: style, timeZone: 'UTC' }).format(
    Date.UTC(2024, 0, 7 + day),
  );
/** Monday first. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

function scheduleText(
  t: T,
  { schedule }: Extract<AutomationTrigger, { kind: 'schedule' }>,
): string {
  switch (schedule.type) {
    case 'once': {
      const at = new Date(schedule.at);
      return t('automation.when.at', { day: dayText(at), time: timeText(at) });
    }
    case 'interval':
      if (schedule.every === 1 && schedule.unit === 'hours') return t('automation.when.hourly');
      return t(`automation.when.${schedule.unit}`, { count: schedule.every });
    case 'daily':
      return t('automation.when.at', {
        day: t(schedule.weekdaysOnly ? 'automation.when.weekdays' : 'automation.when.everyDay'),
        time: schedule.time,
      });
    case 'weekly':
      return t('automation.when.at', {
        day: WEEK.filter((day) => schedule.daysOfWeek.includes(day))
          .map((day) => weekdayText(day))
          .join(', '),
        time: schedule.time,
      });
    case 'monthly': {
      const days = schedule.daysOfMonth
        .toSorted((a, b) => a - b)
        .map((day) => t('automation.when.day', { day }));
      if (schedule.lastDayOfMonth) days.push(t('automation.when.lastDay'));
      return t('automation.when.monthly', { days: days.join(', '), time: schedule.time });
    }
    case 'cron':
      return t('automation.when.cron', { expression: schedule.expression });
  }
}

export function triggerText(t: T, trigger: AutomationTrigger): string {
  if (trigger.kind === 'schedule') return scheduleText(t, trigger);
  if (trigger.kind === 'event') return t(`automation.event.${trigger.event}`);
  const text = t(`automation.${trigger.hook}`);
  return trigger.toolMatcher ? `${text}: ${trigger.toolMatcher}` : text;
}

/** A deleted thing by the name it had. */
const nameOf = (
  t: T,
  name: string | null,
  part: ResolvedTarget['missing'][number],
  resolved: ResolvedTarget,
): string => {
  if (resolved.missing.includes(part)) {
    return name
      ? t(`automation.deleted.${part}`, { name })
      : t(`automation.deleted.${part}.unnamed`);
  }
  return name || t(`automation.unnamed.${part}`);
};

function sessionText(
  t: T,
  { sessionTarget }: AutomationRuleDraft['target'],
  resolved: ResolvedTarget,
): string {
  if (sessionTarget.type === 'ephemeral') return t('automation.session.temporaryLong');
  if (sessionTarget.type === 'new_session') return t('automation.session.newLong');
  if (sessionTarget.threadId === TRIGGER_SESSION) return t('automation.session.trigger');
  const name = nameOf(t, resolved.sessionTitle, 'session', resolved);
  // Untitled sessions look alike, so say when it was last used.
  return !resolved.sessionTitle && resolved.sessionUpdatedAt
    ? `${name}, ${relativeText(resolved.sessionUpdatedAt)}`
    : name;
}

/** "usagii · Temporary session · Build". A row leaves the temporary session out: it is the usual one. */
export function whereText(
  t: T,
  rule: Pick<AutomationRuleDraft, 'target' | 'action'>,
  resolved: ResolvedTarget,
  { short = false } = {},
): string {
  const { projectScope, sessionTarget } = rule.target;
  const project =
    projectScope.type === 'pinned'
      ? nameOf(t, resolved.projectName, 'project', resolved)
      : t(projectScope.type === 'global' ? 'automation.project.none' : 'automation.project.same');
  if (rule.action.type !== 'prompt') return project;
  return [
    project,
    ...(!short || sessionTarget.type !== 'ephemeral'
      ? [sessionText(t, rule.target, resolved)]
      : []),
    nameOf(t, resolved.agentName, 'agent', resolved),
  ].join(' · ');
}

/** "GPT-5.6, Codex, High". */
export function modelText(t: T, models: HarnessModels, choice: HarnessModelChoice): string {
  const label = harnessModelLabel(models, choice) ?? choice.modelId ?? choice.harnessId;
  return choice.effort === 'default' ? label : `${label}, ${t(effortMeta(choice.effort).labelKey)}`;
}

export function predicateText(
  t: T,
  predicate: AutomationPredicate,
  projectName: (id: string) => string | undefined,
): string {
  const label = t(`automation.condition.${predicate.type}`);
  switch (predicate.type) {
    case 'only_when_idle':
      return label;
    case 'git_dirty':
      return t(predicate.value ? 'automation.condition.dirty' : 'automation.condition.clean');
    case 'min_quota_remaining_pct':
      return `${label}: ${t('automation.condition.atLeast', { percent: predicate.value })}`;
    case 'time_window':
      return `${label}: ${predicate.startHHmm}–${predicate.endHHmm}`;
    case 'project_id':
      return `${label}: ${projectName(predicate.value) ?? t('automation.deleted.project.unnamed')}`;
    default:
      return `${label}: ${predicate.value}`;
  }
}

const REASONS: Readonly<Record<string, CatalogKey>> = {
  project_not_found: 'automation.reason.project',
  session_not_found: 'automation.reason.session',
  agent_not_found: 'automation.reason.agent',
  conditions: 'automation.reason.conditions',
  still_running: 'automation.reason.busy',
  paused: 'automation.reason.paused',
  no_harness: 'automation.reason.harness',
  no_project: 'automation.reason.no_project',
  not_started: 'automation.reason.notStarted',
  timeout: 'automation.reason.timeout',
  unsafe_value: 'automation.reason.unsafe',
  cwd_outside_project: 'automation.reason.folder',
};

export function runText(t: T, run: AutomationRunView): string {
  const status = t(`automation.run.${run.status}`);
  if (run.status === 'succeeded' && run.finishedAt !== null) {
    const minutes = Math.round((run.finishedAt - run.startedAt) / 60_000);
    return minutes < 1 ? t('automation.run.quick') : t('automation.run.took', { count: minutes });
  }
  const reason = run.reason ? REASONS[run.reason] : undefined;
  return reason ? `${status}: ${t(reason)}` : status;
}

export const accessText = (t: T, mode: AutomationTarget['workspaceMode']): string =>
  t(`automation.access.${mode}`);

/** What to tell the user when the engine refused something. */
export function failureText(t: T, code: string): string {
  if (code === 'outdated') return t('automation.proposal.outdated');
  if (code === 'not_found') return t('automation.notFound');
  return t('automation.failed', { code });
}

/** The thing to choose again, if something a rule needs is gone. */
export const missingText = (t: T, view: AutomationView): string | null => {
  const part = view.resolved.missing[0];
  return part ? t(`automation.deleted.${part}.unnamed`) : null;
};
