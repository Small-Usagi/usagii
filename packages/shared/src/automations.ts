import { z } from 'zod';
import { AUTOMATION_SCHEDULE_ERRORS, checkSchedule, isTimeZone } from './automation-schedule';
import {
  type AutomationTarget,
  automationTargetSchema,
  checkAutomationTarget,
  resolvedTargetSchema,
} from './automation-target';

export * from './automation-target';

/**
 * @primitive Automation contracts (`automationRuleSchema`, `automationRunSchema`)
 * @invariants
 * - A rule is one trigger, optional guards and one action. Branching and loops belong to Workflows, which a rule
 *   calls through `action.type === 'workflow'`.
 * - Only `shell` and `script` actions can block, and only on `BLOCKABLE_HOOKS`, for at most
 *   `AUTOMATION_BLOCKING_TIMEOUT_MS`. `prompt` and `workflow` have no such field.
 * - `target` says where and by whom; `checkAutomationTarget` refuses what the trigger can't provide.
 * - A schedule that can never run is refused, not saved.
 * @consumers `packages/shared/src/app/automations.ts`, `packages/engine/src/automations/*`
 */

export const MAX_AUTOMATION_DEPTH = 1;
export const AUTOMATION_BLOCKING_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30 * 60_000;

const text = (max: number) => z.string().trim().min(1).max(max);
const timeOfDay = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm, such as 09:30.');
const uniqueInts = (min: number, max: number) =>
  z.array(z.int().min(min).max(max)).refine((v) => new Set(v).size === v.length, 'No duplicates.');

export const automationScheduleSchema = z.discriminatedUnion('type', [
  /** `at` without an offset is local to the trigger's time zone. */
  z.strictObject({
    type: z.literal('once'),
    at: z.iso.datetime({ local: true, offset: true }).max(40),
  }),
  z.strictObject({
    type: z.literal('interval'),
    every: z.int().min(1).max(100_000),
    unit: z.enum(['minutes', 'hours']),
  }),
  z.strictObject({
    type: z.literal('daily'),
    time: timeOfDay,
    weekdaysOnly: z.boolean().optional(),
  }),
  /** 0 is Sunday. */
  z.strictObject({
    type: z.literal('weekly'),
    daysOfWeek: uniqueInts(0, 6).min(1),
    time: timeOfDay,
  }),
  /** Months without a chosen day are left out; `lastDayOfMonth` runs in every month. */
  z.strictObject({
    type: z.literal('monthly'),
    daysOfMonth: uniqueInts(1, 31),
    lastDayOfMonth: z.boolean().optional(),
    time: timeOfDay,
  }),
  z.strictObject({ type: z.literal('cron'), expression: text(128) }),
]);
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;

export const missedRunPolicySchema = z.enum(['skip', 'run_once']);
export type MissedRunPolicy = z.infer<typeof missedRunPolicySchema>;

export const AUTOMATION_EVENTS = [
  'app.startup',
  'app.updated',
  'git.push',
  'git.pull',
  'git.merge',
  'git.fetch',
  'git.commit',
  'git.branch_switch',
  'session.created',
  'session.completed',
  'session.failed',
  'subagent.spawned',
  'subagent.completed',
] as const;

export const AUTOMATION_HOOKS = [
  'hook.before_prompt',
  'hook.before_tool',
  'hook.after_tool',
  'hook.after_tool_failure',
  'hook.turn_stop',
  'hook.pre_compact',
] as const;
/** The hooks whose step can wait for a command or script. */
export const BLOCKABLE_HOOKS: ReadonlySet<string> = new Set([
  'hook.before_prompt',
  'hook.before_tool',
  'hook.turn_stop',
]);

export const automationTriggerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('schedule'),
    schedule: automationScheduleSchema,
    timezone: z.string().max(64).refine(isTimeZone, 'Use an IANA time zone, such as Europe/Paris.'),
    /** Left out: `skip` for intervals and cron, `run_once` for the others. */
    missedRunPolicy: missedRunPolicySchema.optional(),
  }),
  z.strictObject({ kind: z.literal('event'), event: z.enum(AUTOMATION_EVENTS) }),
  z.strictObject({
    kind: z.literal('hook'),
    hook: z.enum(AUTOMATION_HOOKS),
    /** Names or globs separated by `|`, such as `fs_write|apply_patch`. */
    toolMatcher: text(256).optional(),
  }),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

export const automationPredicateSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('project_name'), value: text(128) }),
  z.strictObject({ type: z.literal('project_id'), value: text(128) }),
  /** Exact name or a glob. */
  z.strictObject({ type: z.literal('git_branch'), value: text(256) }),
  z.strictObject({ type: z.literal('git_dirty'), value: z.boolean() }),
  z.strictObject({ type: z.literal('harness_id'), value: text(128) }),
  z.strictObject({ type: z.literal('tool_name'), value: text(256) }),
  z.strictObject({ type: z.literal('modified_files_glob'), value: text(256) }),
  z.strictObject({
    type: z.literal('min_quota_remaining_pct'),
    value: z.number().min(0).max(100),
    /** An id from `usage.list`. Left out: every account that has been read must have enough. */
    accountId: text(128).optional(),
  }),
  z.strictObject({ type: z.literal('only_when_idle') }),
  /** Local to the rule's time zone, or the computer's. An end before the start runs past midnight. */
  z.strictObject({ type: z.literal('time_window'), startHHmm: timeOfDay, endHHmm: timeOfDay }),
]);
export type AutomationPredicate = z.infer<typeof automationPredicateSchema>;

export const automationConditionsSchema = z.strictObject({
  matchMode: z.enum(['all', 'any']),
  predicates: z.array(automationPredicateSchema).max(16),
});
export type AutomationConditions = z.infer<typeof automationConditionsSchema>;

const commandTiming = {
  blocking: z.boolean().optional(),
  timeoutMs: z.int().min(1_000).max(MAX_TIMEOUT_MS).optional(),
};

export const automationActionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('prompt'),
    prompt: text(32_000),
  }),
  z.strictObject({
    type: z.literal('workflow'),
    workflowId: text(128),
    inputs: z.record(z.string().max(128), z.string().max(8_192)).optional(),
  }),
  z.strictObject({
    type: z.literal('shell'),
    command: text(8_192),
    /** Relative to the project. */
    cwd: text(1_024).optional(),
    ...commandTiming,
  }),
  z.strictObject({ type: z.literal('script'), code: text(64_000), ...commandTiming }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const concurrencyPolicySchema = z.enum(['skip', 'queue_one', 'cancel_previous']);
export type ConcurrencyPolicy = z.infer<typeof concurrencyPolicySchema>;

const ruleFields = {
  name: text(128),
  enabled: z.boolean(),
  target: automationTargetSchema,
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema,
  action: automationActionSchema,
  concurrencyPolicy: concurrencyPolicySchema,
};

interface RuleParts {
  readonly trigger: AutomationTrigger;
  readonly action: AutomationAction;
  readonly target: AutomationTarget;
}

function checkRule(rule: RuleParts, ctx: z.RefinementCtx): void {
  const { trigger, action, target } = rule;
  const issue = (path: string[], message: string): void => {
    ctx.addIssue({ code: 'custom', path, message });
  };
  if (trigger.kind === 'schedule') {
    const problem = checkSchedule(trigger.schedule, trigger.timezone);
    if (problem) issue(['trigger', 'schedule'], AUTOMATION_SCHEDULE_ERRORS[problem]);
  }
  checkAutomationTarget(trigger, action.type, target, issue);
  if ((action.type === 'shell' || action.type === 'script') && action.blocking) {
    if (trigger.kind !== 'hook' || !BLOCKABLE_HOOKS.has(trigger.hook)) {
      issue(
        ['action', 'blocking'],
        'Only hook.before_prompt, hook.before_tool and hook.turn_stop can wait for an action.',
      );
    }
    if ((action.timeoutMs ?? 0) > AUTOMATION_BLOCKING_TIMEOUT_MS) {
      issue(['action', 'timeoutMs'], 'A blocking action has at most 10000 ms.');
    }
  }
}

/** A rule as it is written: by the user in the builder, or by an agent in a proposal. */
export const automationRuleDraftSchema = z.strictObject(ruleFields).superRefine(checkRule);
export type AutomationRuleDraft = z.infer<typeof automationRuleDraftSchema>;

const instant = z.int().nonnegative();

const savedRuleFields = {
  id: z.uuid(),
  ...ruleFields,
  createdAt: instant,
  updatedAt: instant,
  /** Null for events and hooks, and while the rule is off. */
  nextRunAt: instant.nullable(),
  lastRunAt: instant.nullable(),
};
export const automationRuleSchema = z.strictObject(savedRuleFields).superRefine(checkRule);
export type AutomationRule = z.infer<typeof automationRuleSchema>;

/** A rule for the UI, with the names behind its ids. */
export const automationViewSchema = z
  .strictObject({ ...savedRuleFields, resolved: resolvedTargetSchema })
  .superRefine(checkRule);
export type AutomationView = z.infer<typeof automationViewSchema>;

/** Why one guard passed or didn't. `note` is a stable code, such as `quota_uncached`. */
export const conditionTraceSchema = z.strictObject({
  type: z.string().max(64),
  passed: z.boolean(),
  note: z.string().max(256).optional(),
});
export type ConditionTrace = z.infer<typeof conditionTraceSchema>;

/** `waiting`: an agent asked for permission and nobody has answered yet. */
export const automationRunStatusSchema = z.enum([
  'queued',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);
export type AutomationRunStatus = z.infer<typeof automationRunStatusSchema>;

/** Where a run worked and who did it, by the names of that moment. */
const automationRunTargetSchema = z.strictObject({
  projectName: z.string().max(256).nullable(),
  agentName: z.string().max(256).nullable(),
  harnessId: z.string().max(128).nullable(),
  modelId: z.string().max(256).nullable(),
  /** The run's own copy of the project, while there is one. */
  worktreePath: z.string().max(4_096).nullable(),
});
export type AutomationRunTarget = z.infer<typeof automationRunTargetSchema>;

export const automationRunSchema = z.strictObject({
  id: z.uuid(),
  automationId: z.uuid(),
  /** An event or hook name, `schedule` or `manual`. */
  trigger: z.string().max(64),
  status: automationRunStatusSchema,
  conditions: z.array(conditionTraceSchema).max(16),
  threadId: z.string().max(64).nullable(),
  /** A stable code for a skip or failure, then what a command printed. Secrets are masked. */
  reason: z.string().max(64).nullable(),
  output: z.string().max(4_000).nullable(),
  /** Null when nothing was started. */
  target: automationRunTargetSchema.nullable(),
  startedAt: instant,
  finishedAt: instant.nullable(),
});
export type AutomationRun = z.infer<typeof automationRunSchema>;

/** A run for the UI. A `temporary` session can be kept with `automations.promoteRun`. */
export const automationRunViewSchema = automationRunSchema.extend({
  session: z
    .strictObject({
      title: z.string().max(256),
      state: z.enum(['temporary', 'session', 'deleted']),
    })
    .nullable(),
});
export type AutomationRunView = z.infer<typeof automationRunViewSchema>;

/** Stamped on every thread an automation starts, so it can't start more of them. */
export const automationOriginSchema = z.strictObject({
  automationId: z.uuid(),
  runId: z.uuid(),
  depth: z.int().min(1),
});
export type AutomationOrigin = z.infer<typeof automationOriginSchema>;

/** The policy in effect for a schedule. */
export function missedRunPolicyOf(
  trigger: Extract<AutomationTrigger, { kind: 'schedule' }>,
): MissedRunPolicy {
  if (trigger.missedRunPolicy) return trigger.missedRunPolicy;
  const { type } = trigger.schedule;
  return type === 'interval' || type === 'cron' ? 'skip' : 'run_once';
}

/** The part of a rule that people and agents write. */
export function automationDraftOf(rule: AutomationRule): AutomationRuleDraft {
  const { name, enabled, target, trigger, conditions, action, concurrencyPolicy } = rule;
  return { name, enabled, target, trigger, conditions, action, concurrencyPolicy };
}
