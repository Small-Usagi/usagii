import {
  type AutomationAction,
  type AutomationPredicate,
  type AutomationRuleDraft,
  type AutomationSchedule,
  type AutomationTarget,
  type AutomationTrigger,
  automationPredicateSchema,
  automationRuleDraftSchema,
  checkSchedule,
  nextRunsOf,
  type ResolvedTarget,
} from '@usagii/shared';
import type { CatalogKey } from '../../i18n/types';
import {
  type AutomationForm,
  accessOf,
  canBlock,
  DEFAULT_AGENT,
  defaultAccess,
  IN_TRIGGER_PROJECT,
  isPinned,
  matchesTools,
  NO_PROJECT,
  newForm,
} from './form';

/** The date and time an instant has in a time zone; a local one already is that. */
function wallTime(at: string, timezone: string): { date: string; time: string } {
  let text = at;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(at)) {
    // Swedish writes dates as ISO does: 2026-12-27 09:00.
    text = new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(Date.parse(at));
  }
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
}

function scheduleFields(schedule: AutomationSchedule, timezone: string): Partial<AutomationForm> {
  switch (schedule.type) {
    case 'once':
      return { repeat: 'once', ...wallTime(schedule.at, timezone) };
    case 'interval':
      return { repeat: 'interval', every: schedule.every, unit: schedule.unit };
    case 'daily':
      return {
        repeat: 'daily',
        time: schedule.time,
        weekdaysOnly: schedule.weekdaysOnly === true,
      };
    case 'weekly':
      return { repeat: 'weekly', time: schedule.time, daysOfWeek: schedule.daysOfWeek };
    case 'monthly':
      return {
        repeat: 'monthly',
        time: schedule.time,
        daysOfMonth: schedule.daysOfMonth,
        lastDay: schedule.lastDayOfMonth === true,
      };
    case 'cron':
      return { cron: schedule.expression };
  }
}

function triggerFields(trigger: AutomationTrigger): Partial<AutomationForm> {
  if (trigger.kind === 'event') return { kind: 'event', event: trigger.event };
  if (trigger.kind === 'hook') {
    return { kind: 'hook', hook: trigger.hook, toolMatcher: trigger.toolMatcher ?? '' };
  }
  return {
    kind: 'schedule',
    timezone: trigger.timezone,
    missed: trigger.missedRunPolicy ?? 'auto',
    ...scheduleFields(trigger.schedule, trigger.timezone),
  };
}

function targetFields(target: AutomationTarget): Partial<AutomationForm> {
  const { projectScope, sessionTarget, agentAssignment, workspaceMode, model } = target;
  const existing = sessionTarget.type === 'existing_session' ? sessionTarget : null;
  return {
    project:
      projectScope.type === 'pinned'
        ? projectScope.projectId
        : projectScope.type === 'global'
          ? NO_PROJECT
          : IN_TRIGGER_PROJECT,
    session: sessionTarget.type,
    threadId: existing?.threadId ?? '',
    onMissing: existing?.onMissingSession ?? 'skip',
    agentId:
      agentAssignment.type === 'settings_agent' && agentAssignment.agentId
        ? agentAssignment.agentId
        : DEFAULT_AGENT,
    model: model ?? null,
    workspaceMode: workspaceMode === defaultAccess(sessionTarget.type) ? null : workspaceMode,
  };
}

function actionFields(action: AutomationAction): Partial<AutomationForm> {
  switch (action.type) {
    case 'prompt':
      return { prompt: action.prompt };
    case 'workflow':
      return { workflow: action };
    case 'shell':
      return {
        command: action.command,
        cwd: action.cwd ?? '',
        blocking: action.blocking === true,
        timeoutMs: action.timeoutMs,
      };
    case 'script':
      return {
        code: action.code,
        blocking: action.blocking === true,
        timeoutMs: action.timeoutMs,
      };
  }
}

export function formOf(rule: AutomationRuleDraft, resolved?: ResolvedTarget): AutomationForm {
  return {
    ...newForm(null),
    name: rule.name,
    enabled: rule.enabled,
    ...triggerFields(rule.trigger),
    ...targetFields(rule.target),
    action: rule.action.type,
    ...actionFields(rule.action),
    matchMode: rule.conditions.matchMode,
    predicates: rule.conditions.predicates,
    concurrency: rule.concurrencyPolicy,
    names: {
      project: resolved?.projectName ?? undefined,
      session: resolved?.sessionTitle ?? undefined,
      agent: resolved?.agentName ?? undefined,
    },
    lost: resolved?.missing ?? [],
  };
}

function scheduleOf(form: AutomationForm): AutomationSchedule {
  if (form.cron.trim()) return { type: 'cron', expression: form.cron.trim() };
  switch (form.repeat) {
    case 'once':
      return { type: 'once', at: `${form.date}T${form.time}:00` };
    case 'interval':
      return { type: 'interval', every: form.every, unit: form.unit };
    case 'daily':
      return {
        type: 'daily',
        time: form.time,
        ...(form.weekdaysOnly ? { weekdaysOnly: true } : {}),
      };
    case 'weekly':
      return { type: 'weekly', time: form.time, daysOfWeek: [...form.daysOfWeek] };
    case 'monthly':
      return {
        type: 'monthly',
        time: form.time,
        daysOfMonth: [...form.daysOfMonth],
        ...(form.lastDay ? { lastDayOfMonth: true } : {}),
      };
  }
}

export function triggerOf(form: AutomationForm): AutomationTrigger {
  if (form.kind === 'event') return { kind: 'event', event: form.event };
  if (form.kind === 'hook') {
    const toolMatcher = matchesTools(form) ? form.toolMatcher.trim() : '';
    return { kind: 'hook', hook: form.hook, ...(toolMatcher ? { toolMatcher } : {}) };
  }
  return {
    kind: 'schedule',
    schedule: scheduleOf(form),
    timezone: form.timezone,
    ...(form.missed === 'auto' ? {} : { missedRunPolicy: form.missed }),
  };
}

function actionOf(form: AutomationForm): AutomationAction {
  const timing = {
    ...(canBlock(form) && form.blocking ? { blocking: true } : {}),
    ...(form.timeoutMs === undefined ? {} : { timeoutMs: form.timeoutMs }),
  };
  if (form.action === 'workflow' && form.workflow) return form.workflow;
  if (form.action === 'shell') {
    const cwd = form.cwd.trim();
    return { type: 'shell', command: form.command, ...(cwd ? { cwd } : {}), ...timing };
  }
  if (form.action === 'script') return { type: 'script', code: form.code, ...timing };
  return { type: 'prompt', prompt: form.prompt };
}

function targetOf(form: AutomationForm): AutomationTarget {
  return {
    projectScope: isPinned(form)
      ? { type: 'pinned', projectId: form.project }
      : { type: form.project === NO_PROJECT ? 'global' : 'trigger_project' },
    sessionTarget:
      form.session === 'existing_session'
        ? {
            type: 'existing_session',
            threadId: form.threadId,
            ...(form.onMissing === 'skip' ? {} : { onMissingSession: form.onMissing }),
          }
        : { type: form.session },
    agentAssignment:
      form.agentId === DEFAULT_AGENT
        ? { type: 'default' }
        : { type: 'settings_agent', agentId: form.agentId },
    workspaceMode: accessOf(form),
    ...(form.model ? { model: form.model } : {}),
  };
}

/** The rule this form describes. It can still be wrong: see `problemsOf`. */
export function draftOf(form: AutomationForm, fallbackName: string): AutomationRuleDraft {
  return {
    name: form.name.trim() || fallbackName.slice(0, 128),
    enabled: form.enabled,
    target: targetOf(form),
    trigger: triggerOf(form),
    conditions: { matchMode: form.matchMode, predicates: [...form.predicates] },
    action: actionOf(form),
    concurrencyPolicy: form.concurrency,
  };
}

/** The next runs, oldest first; empty for events and hooks. */
export function previewRuns(form: AutomationForm, now = Date.now()): number[] {
  if (form.kind !== 'schedule' || scheduleProblem(form, now)) return [];
  return nextRunsOf(scheduleOf(form), form.timezone, 3, now);
}

function scheduleProblem(form: AutomationForm, now = Date.now()): CatalogKey | null {
  if (form.kind !== 'schedule') return null;
  const cron = form.cron.trim() !== '';
  if (!cron && form.repeat === 'weekly' && form.daysOfWeek.length === 0) {
    return 'automation.problem.no_weekday';
  }
  const problem = checkSchedule(scheduleOf(form), form.timezone);
  if (problem) return `automation.problem.${problem}`;
  const past =
    !cron &&
    form.repeat === 'once' &&
    form.enabled &&
    nextRunsOf(scheduleOf(form), form.timezone, 1, now).length === 0;
  return past ? 'automation.problem.past' : null;
}

export type FormField =
  | 'schedule'
  | 'cron'
  | 'project'
  | 'session'
  | 'agent'
  | 'text'
  | 'conditions'
  | 'other';
const ADVANCED_FIELDS: readonly FormField[] = ['cron', 'conditions'];
export type FormProblems = Partial<Record<FormField, CatalogKey>>;

const textOf = (form: AutomationForm): string =>
  form.action === 'prompt' ? form.prompt : form.action === 'shell' ? form.command : form.code;

export const isValidPredicate = (predicate: AutomationPredicate): boolean =>
  automationPredicateSchema.safeParse(predicate).success;

/** What has to be fixed before it can be saved, by field. */
export function problemsOf(form: AutomationForm): FormProblems {
  const problems: FormProblems = {};
  const schedule = scheduleProblem(form);
  if (schedule) problems[form.cron.trim() ? 'cron' : 'schedule'] = schedule;
  if (form.lost.includes('project')) problems.project = 'automation.problem.lost_project';
  else if (form.action === 'shell' && form.project === NO_PROJECT) {
    problems.project = 'automation.problem.no_project';
  }
  if (form.action === 'prompt') {
    if (form.session === 'existing_session') {
      if (form.lost.includes('session')) problems.session = 'automation.problem.lost_session';
      else if (!form.threadId) problems.session = 'automation.problem.no_session';
    }
    if (form.lost.includes('agent')) problems.agent = 'automation.problem.lost_agent';
  }
  if (form.action !== 'workflow' && !textOf(form).trim())
    problems.text = `automation.problem.no_${form.action}`;
  if (!form.predicates.every(isValidPredicate)) problems.conditions = 'automation.problem.value';
  if (Object.keys(problems).length === 0) {
    const checked = automationRuleDraftSchema.safeParse(draftOf(form, 'x'));
    if (!checked.success) problems.other = 'automation.problem.other';
  }
  return problems;
}

export const hasAdvancedProblem = (problems: FormProblems): boolean =>
  ADVANCED_FIELDS.some((field) => problems[field] !== undefined);
