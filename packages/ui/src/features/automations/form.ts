import {
  type AUTOMATION_EVENTS,
  type AUTOMATION_HOOKS,
  type AUTOMATION_WORKSPACE_MODES,
  type AutomationAction,
  type AutomationPredicate,
  type AutomationSchedule,
  type AutomationTarget,
  type AutomationTrigger,
  BLOCKABLE_HOOKS,
  type ConcurrencyPolicy,
  type HarnessModelChoice,
  happensInProject,
  happensInSession,
  type MissedRunPolicy,
  type ResolvedTarget,
  TRIGGER_SESSION,
} from '@usagii/shared';

export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];
export type AutomationHook = (typeof AUTOMATION_HOOKS)[number];
export type WorkspaceMode = (typeof AUTOMATION_WORKSPACE_MODES)[number];
export type Repeat = Exclude<AutomationSchedule['type'], 'cron'>;
type ExistingSession = Extract<AutomationTarget['sessionTarget'], { type: 'existing_session' }>;

export const IN_TRIGGER_PROJECT = 'trigger';
export const NO_PROJECT = 'global';
export const DEFAULT_AGENT = 'default';

const TOOL_HOOKS: ReadonlySet<AutomationHook> = new Set([
  'hook.before_tool',
  'hook.after_tool',
  'hook.after_tool_failure',
]);

/**
 * @feature AutomationForm (`features/automations/form.ts`)
 * @invariants
 * - Everything the builder can edit, flat, so switching a kind and back keeps what was typed. `draftOf` (`form-rule.ts`) picks the
 *   parts that count.
 * - `workspaceMode: null` is the default access: read-only, or asking first in a session that already exists.
 * - `names` are for showing only; `lost` lists what was deleted and not chosen again.
 * - Change the trigger or project through `withTrigger` / `withProject`: they drop choices that no longer fit.
 * @consumers `useAutomationsStore.ts`, `AutomationBuilder.tsx`
 */
export interface AutomationForm {
  readonly name: string;
  readonly enabled: boolean;
  readonly kind: AutomationTrigger['kind'];
  readonly repeat: Repeat;
  readonly date: string;
  readonly time: string;
  readonly weekdaysOnly: boolean;
  readonly daysOfWeek: readonly number[];
  readonly daysOfMonth: readonly number[];
  readonly lastDay: boolean;
  readonly every: number;
  readonly unit: 'minutes' | 'hours';
  /** Wins over `repeat` when it isn't empty. */
  readonly cron: string;
  readonly timezone: string;
  readonly missed: MissedRunPolicy | 'auto';
  readonly event: AutomationEvent;
  readonly hook: AutomationHook;
  readonly toolMatcher: string;
  /** A project id, `IN_TRIGGER_PROJECT` or `NO_PROJECT`. */
  readonly project: string;
  readonly session: AutomationTarget['sessionTarget']['type'];
  /** A thread id, `TRIGGER_SESSION`, or empty while none is chosen. */
  readonly threadId: string;
  readonly onMissing: NonNullable<ExistingSession['onMissingSession']>;
  readonly agentId: string;
  readonly model: HarnessModelChoice | null;
  readonly workspaceMode: WorkspaceMode | null;
  readonly action: AutomationAction['type'];
  readonly prompt: string;
  readonly command: string;
  readonly cwd: string;
  readonly code: string;
  readonly blocking: boolean;
  readonly timeoutMs?: number;
  /** Kept as it is: the builder can't edit one. */
  readonly workflow?: Extract<AutomationAction, { type: 'workflow' }>;
  readonly matchMode: 'all' | 'any';
  readonly predicates: readonly AutomationPredicate[];
  readonly concurrency: ConcurrencyPolicy;
  readonly names: {
    readonly project?: string;
    readonly session?: string;
    readonly agent?: string;
  };
  readonly lost: ResolvedTarget['missing'];
}

const pad = (value: number): string => String(value).padStart(2, '0');
export const localTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;
const isoDate = (at: Date): string =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

export function newForm(projectId: string | null): AutomationForm {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return {
    name: '',
    enabled: true,
    kind: 'schedule',
    repeat: 'daily',
    date: isoDate(tomorrow),
    time: '09:00',
    weekdaysOnly: false,
    daysOfWeek: [1],
    daysOfMonth: [1],
    lastDay: false,
    every: 30,
    unit: 'minutes',
    cron: '',
    timezone: localTimeZone(),
    missed: 'auto',
    event: 'git.push',
    hook: 'hook.before_tool',
    toolMatcher: '',
    project: projectId ?? NO_PROJECT,
    session: 'ephemeral',
    threadId: '',
    onMissing: 'skip',
    agentId: DEFAULT_AGENT,
    model: null,
    workspaceMode: null,
    action: 'prompt',
    prompt: '',
    command: '',
    cwd: '',
    code: '',
    blocking: false,
    matchMode: 'all',
    predicates: [],
    concurrency: 'skip',
    names: {},
    lost: [],
  };
}

export const defaultAccess = (session: AutomationForm['session']): WorkspaceMode =>
  session === 'existing_session' ? 'workspace' : 'read-only';

export const accessOf = (form: AutomationForm): WorkspaceMode =>
  form.workspaceMode ?? defaultAccess(form.session);

/** The trigger, by the names `happensInProject` and `happensInSession` go by. */
const triggerName = (form: AutomationForm) => ({
  kind: form.kind,
  event: form.kind === 'event' ? form.event : undefined,
});
export const hasTriggerProject = (form: AutomationForm): boolean =>
  happensInProject(triggerName(form));
export const hasTriggerSession = (form: AutomationForm): boolean =>
  happensInSession(triggerName(form));
export const isPinned = (form: AutomationForm): boolean =>
  form.project !== IN_TRIGGER_PROJECT && form.project !== NO_PROJECT;
export const canUseSession = (form: AutomationForm): boolean =>
  isPinned(form) || hasTriggerSession(form);
export const matchesTools = (form: AutomationForm): boolean =>
  form.kind === 'hook' && TOOL_HOOKS.has(form.hook);
/** Only a command or script can hold up the step, and only on the hooks that wait. */
export const canBlock = (form: AutomationForm): boolean =>
  form.kind === 'hook' &&
  BLOCKABLE_HOOKS.has(form.hook) &&
  (form.action === 'shell' || form.action === 'script');

function fitTarget(form: AutomationForm): AutomationForm {
  const threadId =
    form.threadId === TRIGGER_SESSION
      ? hasTriggerSession(form)
        ? form.threadId
        : ''
      : isPinned(form)
        ? form.threadId
        : '';
  const session =
    form.session === 'existing_session' && !canUseSession(form) ? 'ephemeral' : form.session;
  const noWorktree = session === 'existing_session' || form.project === NO_PROJECT;
  return {
    ...form,
    threadId,
    session,
    workspaceMode:
      form.workspaceMode === 'worktree' && noWorktree ? null : (form.workspaceMode ?? null),
  };
}

export function withTrigger(
  form: AutomationForm,
  patch: Partial<Pick<AutomationForm, 'kind' | 'event' | 'hook'>>,
  projectId: string | null,
): AutomationForm {
  const next = { ...form, ...patch };
  if (!hasTriggerProject(next)) {
    if (next.project === IN_TRIGGER_PROJECT) next.project = projectId ?? NO_PROJECT;
  } else if (!hasTriggerProject(form)) {
    next.project = IN_TRIGGER_PROJECT;
  }
  if (next.project !== form.project) next.lost = next.lost.filter((part) => part === 'agent');
  return fitTarget(next);
}

/** Another project has other sessions, so the chosen one goes. */
export function withProject(form: AutomationForm, project: string): AutomationForm {
  if (project === form.project) return form;
  return fitTarget({
    ...form,
    project,
    threadId: form.threadId === TRIGGER_SESSION ? form.threadId : '',
    lost: form.lost.filter((part) => part === 'agent'),
  });
}

export const withSession = (
  form: AutomationForm,
  session: AutomationForm['session'],
): AutomationForm => fitTarget({ ...form, session });

/** How many of the advanced options differ from their default. */
export function advancedCount(form: AutomationForm): number {
  const timed = form.kind === 'schedule';
  const prompt = form.action === 'prompt';
  return (
    form.predicates.length +
    [
      timed && form.cron.trim() !== '',
      timed && form.timezone !== localTimeZone(),
      timed && form.missed !== 'auto',
      !prompt,
      canBlock(form) && form.blocking,
      prompt && form.workspaceMode !== null,
      prompt && form.session === 'existing_session' && form.onMissing !== 'skip',
      form.concurrency !== 'skip',
    ].filter(Boolean).length
  );
}

export const toggled = (list: readonly number[], value: number): readonly number[] =>
  list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
