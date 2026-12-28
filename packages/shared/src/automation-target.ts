import { z } from 'zod';
import { harnessModelChoiceSchema } from './app/model-choice';
import { agentIdSchema } from './model-controls';

/**
 * @primitive Automation target (`automationTargetSchema`, `defaultAutomationTarget`, `checkAutomationTarget`)
 * @invariants
 * - Says where a rule works and who does it: project, session, agent, access and, if chosen, the model.
 * - Agents come from Settings → Agents and are only named by id here; nothing about them is copied.
 * - `*Snapshot` names are written by the engine when a rule is saved and only shown once the thing is gone.
 * - Session, agent, model and access matter for `prompt` actions only. `projectScope` matters for all.
 * @consumers `packages/shared/src/automations.ts`, `packages/engine/src/automations/targets.ts`
 */

const id = z.string().trim().min(1).max(128);
const snapshot = z.string().max(256).optional();

/** The session a trigger comes from, in place of a thread id. */
export const TRIGGER_SESSION = 'trigger_session';

const projectScopeSchema = z.discriminatedUnion('type', [
  /** Always this project. An event or hook only counts there. */
  z.strictObject({ type: z.literal('pinned'), projectId: id, projectNameSnapshot: snapshot }),
  /** The one it happened in. */
  z.strictObject({ type: z.literal('trigger_project') }),
  /** Counts everywhere and works in no project. */
  z.strictObject({ type: z.literal('global') }),
]);

const sessionTargetSchema = z.discriminatedUnion('type', [
  /** A hidden session, removed at a start 7 days after its last use unless the user keeps it. */
  z.strictObject({ type: z.literal('ephemeral') }),
  z.strictObject({ type: z.literal('new_session') }),
  z.strictObject({
    type: z.literal('existing_session'),
    /** A thread id, or `trigger_session`. */
    threadId: z.string().trim().min(1).max(64),
    sessionTitleSnapshot: snapshot,
    /** Left out: `skip`. */
    onMissingSession: z.enum(['skip', 'create_new', 'ephemeral']).optional(),
  }),
]);

const agentAssignmentSchema = z.discriminatedUnion('type', [
  /** What a new session in that project starts with; an existing session keeps the one it has. */
  z.strictObject({ type: z.literal('default') }),
  z.strictObject({
    type: z.literal('settings_agent'),
    agentId: agentIdSchema,
    nameSnapshot: snapshot,
  }),
]);

/** `workspace` asks the user before risky steps; `worktree` works in its own copy of the project. */
export const AUTOMATION_WORKSPACE_MODES = [
  'read-only',
  'worktree',
  'workspace',
  'full-access',
] as const;

export const automationTargetSchema = z.strictObject({
  projectScope: projectScopeSchema,
  sessionTarget: sessionTargetSchema,
  agentAssignment: agentAssignmentSchema,
  workspaceMode: z.enum(AUTOMATION_WORKSPACE_MODES),
  /** Used in place of the agent's own model. */
  model: harnessModelChoiceSchema.optional(),
});
export type AutomationTarget = z.infer<typeof automationTargetSchema>;

/** The names behind a target's ids, as they are now or, for what is `missing`, as they were. */
export const resolvedTargetSchema = z.strictObject({
  projectName: z.string().max(256).nullable(),
  sessionTitle: z.string().max(256).nullable(),
  sessionUpdatedAt: z.int().nonnegative().nullable(),
  /** Also for the default agent: the one that would be used. */
  agentName: z.string().max(256).nullable(),
  harnessId: z.string().max(128).nullable(),
  modelId: z.string().max(256).nullable(),
  missing: z.array(z.enum(['project', 'session', 'agent'])).max(3),
});
export type ResolvedTarget = z.infer<typeof resolvedTargetSchema>;

/** The part of a trigger a target depends on. */
interface TriggerName {
  readonly kind: 'schedule' | 'event' | 'hook';
  readonly event?: string;
}

/** Schedules and the app itself happen in no project. */
export const happensInProject = ({ kind, event }: TriggerName): boolean =>
  kind !== 'schedule' && !event?.startsWith('app.');

export const happensInSession = ({ kind, event = '' }: TriggerName): boolean =>
  kind === 'hook' || /^(?:session|subagent)\./.test(event);

/** What a rule gets when nothing is chosen. `projectId` is the project the user or agent is in. */
export function defaultAutomationTarget(
  trigger: TriggerName,
  projectId: string | null,
): AutomationTarget {
  return {
    projectScope: happensInProject(trigger)
      ? { type: 'trigger_project' }
      : projectId === null
        ? { type: 'global' }
        : { type: 'pinned', projectId },
    sessionTarget: { type: 'ephemeral' },
    agentAssignment: { type: 'default' },
    workspaceMode: 'read-only',
  };
}

export function checkAutomationTarget(
  trigger: TriggerName,
  actionType: string,
  { projectScope, sessionTarget, workspaceMode }: AutomationTarget,
  issue: (path: string[], message: string) => void,
): void {
  if (projectScope.type === 'trigger_project' && !happensInProject(trigger)) {
    issue(
      ['target', 'projectScope'],
      'This trigger happens in no project. Use a pinned one, or global.',
    );
  }
  if (actionType === 'shell' && projectScope.type === 'global') {
    issue(['target', 'projectScope'], 'A command needs a project to run in.');
  }
  if (actionType !== 'prompt') return;
  if (workspaceMode === 'worktree') {
    if (projectScope.type === 'global') {
      issue(['target', 'workspaceMode'], 'A worktree needs a project.');
    }
    if (sessionTarget.type === 'existing_session') {
      issue(['target', 'workspaceMode'], 'An existing session keeps its own folder.');
    }
  }
  if (sessionTarget.type !== 'existing_session') return;
  if (sessionTarget.threadId === TRIGGER_SESSION) {
    if (!happensInSession(trigger)) {
      issue(['target', 'sessionTarget'], 'This trigger has no session. Choose one, or a new one.');
    }
  } else if (projectScope.type !== 'pinned') {
    issue(['target', 'projectScope'], 'Pin the project of the chosen session.');
  }
}
