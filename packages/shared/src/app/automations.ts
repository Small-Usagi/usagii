import { z } from 'zod';
import {
  automationProposalAgentEventSchema,
  automationProposalSchema,
} from '../automation-proposals';
import { isTimeZone } from '../automation-schedule';
import {
  automationRuleDraftSchema,
  automationRunViewSchema,
  automationScheduleSchema,
  automationViewSchema,
  conditionTraceSchema,
} from '../automations';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const MAX_AUTOMATIONS = 128;

const id = z.strictObject({ id: z.uuid() });

/** `dev_instance`: `USAGII_DISABLE_AUTOMATIONS=1`, until the user resumes them for this run of the app. */
const pausedBySchema = z.enum(['user', 'dev_instance']).nullable();

const automationListSchema = z.strictObject({
  automations: z.array(automationViewSchema).max(MAX_AUTOMATIONS),
  pausedBy: pausedBySchema,
});
export type AutomationList = z.infer<typeof automationListSchema>;

/** Rules that start work by themselves: methods, events and settings on the app channel. */
export const AUTOMATIONS_METHODS = {
  'automations.list': appMethod(z.strictObject({}), automationListSchema),
  /** Without `id` a new rule. */
  'automations.upsert': appMethod(
    z.strictObject({ id: z.uuid().optional(), rule: automationRuleDraftSchema }),
    z.strictObject({ automation: automationViewSchema }),
  ),
  'automations.delete': appMethod(id, z.strictObject({})),
  'automations.toggle': appMethod(
    z.strictObject({ id: z.uuid(), enabled: z.boolean() }),
    z.strictObject({ automation: automationViewSchema }),
  ),
  'automations.pauseAll': appMethod(
    z.strictObject({ paused: z.boolean() }),
    z.strictObject({ pausedBy: pausedBySchema }),
  ),
  /** Runs now, also while paused. `dryRun` only checks the conditions. Later changes come as events. */
  'automations.runNow': appMethod(
    z.strictObject({ id: z.uuid(), dryRun: z.boolean().optional() }),
    z.strictObject({
      passed: z.boolean(),
      conditions: z.array(conditionTraceSchema).max(16),
      run: automationRunViewSchema.nullable(),
    }),
  ),
  /** Newest first. */
  'automations.listRuns': appMethod(
    z.strictObject({ id: z.uuid(), limit: z.int().min(1).max(100).optional() }),
    z.strictObject({ runs: z.array(automationRunViewSchema).max(100) }),
  ),
  /** Keeps the temporary session of a run: it joins the others and is no longer removed. */
  'automations.promoteRun': appMethod(
    z.strictObject({ runId: z.uuid() }),
    z.strictObject({ run: automationRunViewSchema }),
  ),
  'automations.previewSchedule': appMethod(
    z.strictObject({
      schedule: automationScheduleSchema,
      timezone: z.string().max(64).refine(isTimeZone),
      count: z.int().min(1).max(10).optional(),
    }),
    z.strictObject({
      nextRuns: z.array(z.int()).max(10),
      /** What to fix, for the user or the agent that wrote it. */
      problem: z.string().max(256).nullable(),
    }),
  ),
  /** What agents of one chat suggested, oldest first. */
  'automations.listProposals': appMethod(
    z.strictObject({ threadId: z.string().min(1).max(64) }),
    z.strictObject({ proposals: z.array(automationProposalSchema).max(100) }),
  ),
  /**
   * The user's answer. `rule` is the proposal as they edited it. `outdated` when the automation changed after the
   * agent looked at it, `already_resolved` when it was answered before.
   */
  'automations.resolveProposal': appMethod(
    z.strictObject({
      id: z.uuid(),
      decision: z.enum(['approve', 'dismiss']),
      rule: automationRuleDraftSchema.optional(),
    }),
    z.strictObject({
      proposal: automationProposalSchema,
      automation: automationViewSchema.nullable(),
    }),
  ),
} as const satisfies AppMethodMap;

export const AUTOMATIONS_EVENTS = {
  /** A rule was saved, removed, switched or planned again. */
  'automations.changed': automationListSchema,
  'automations.run': z.strictObject({ run: automationRunViewSchema }),
  /** New and answered proposals, gathered for 16 ms. */
  'automations.proposals': z.strictObject({ events: z.array(automationProposalAgentEventSchema) }),
} as const satisfies AppEventMap;

export const AUTOMATIONS_SETTINGS = {
  automations: appSetting(z.strictObject({ paused: z.boolean() }), { paused: false }),
} as const satisfies AppSettingMap;
