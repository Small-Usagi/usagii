import {
  type AutomationRuleDraft,
  type AutomationTarget,
  automationTargetSchema,
  defaultAutomationTarget,
  type ProjectRecord,
  type ResolvedTarget,
  TRIGGER_SESSION,
} from '@usagii/shared';
import type { AutomationTargets } from './targets';

/** Says what to fix, in words an agent can act on. */
export class ProposalError extends Error {}

export type Doc = Record<string, unknown>;

export const asDoc = (value: unknown): Doc =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};

/** The chat an agent writes in. */
const THIS_SESSION = 'this_session';

export interface DraftContext {
  readonly threadId: string;
  readonly before: AutomationRuleDraft | null;
  readonly targets: Pick<AutomationTargets, 'agents' | 'session' | 'sessionsCalled'>;
  readonly projects: () => Promise<readonly ProjectRecord[]>;
  readonly projectOfThread: (threadId: string) => Promise<ProjectRecord | null>;
}

export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const quoted = (names: readonly string[]): string =>
  names
    .slice(0, 12)
    .map((name) => `"${name}"`)
    .join(', ');

async function projectIdOf(wanted: string, context: DraftContext): Promise<string> {
  const known = await context.projects();
  const byId = known.find(({ projectId }) => projectId === wanted);
  const named = byId ? [byId] : known.filter(({ name }) => same(name, wanted));
  const [project] = named;
  if (project && named.length === 1) return project.projectId;
  throw new ProposalError(
    project
      ? `target.projectScope.projectId: several projects have this name. Use one of the ids ${named.map(({ projectId }) => projectId).join(', ')}`
      : `target.projectScope.projectId: there is no such project. Use one of ${quoted(known.map(({ name }) => name))}`,
  );
}

async function threadIdOf(wanted: string, { threadId, targets }: DraftContext): Promise<string> {
  if (wanted === TRIGGER_SESSION) return wanted;
  if (wanted === THIS_SESSION) return threadId;
  if (await targets.session(wanted)) return wanted;
  const named = await targets.sessionsCalled(wanted);
  const [session] = named;
  if (session && named.length === 1) return session.threadId;
  throw new ProposalError(
    session
      ? `target.sessionTarget.threadId: several sessions have this title. Use one of the ids ${named.map((one) => `${one.threadId} (${new Date(one.updatedAt).toISOString()})`).join(', ')}`
      : `target.sessionTarget.threadId: there is no such session. Use its exact title, its id, "${THIS_SESSION}" or "${TRIGGER_SESSION}"`,
  );
}

async function agentIdOf(wanted: string, { targets }: DraftContext): Promise<string> {
  const { agents } = await targets.agents();
  const agent =
    agents.find(({ id }) => id === wanted) ?? agents.find(({ name }) => same(name, wanted));
  if (agent) return agent.id;
  throw new ProposalError(
    `target.agentAssignment.agentId: there is no such agent. Use one of ${quoted(agents.map(({ name }) => name))}`,
  );
}

/** Replaces the names an agent used by ids. What isn't a text is left for the schema to refuse. */
async function completeTarget(
  raw: Doc,
  trigger: AutomationRuleDraft['trigger'],
  context: DraftContext,
): Promise<Doc> {
  const { before } = context;
  const session = asDoc(raw.sessionTarget);
  if (typeof session.threadId === 'string') {
    session.threadId = await threadIdOf(session.threadId, context);
  }
  const existing = session.type === 'existing_session';
  const scope = asDoc(raw.projectScope);
  if (scope.type === 'pinned' && typeof scope.projectId === 'string') {
    scope.projectId = await projectIdOf(scope.projectId, context);
  }
  const agent = asDoc(raw.agentAssignment);
  if (typeof agent.agentId === 'string') agent.agentId = await agentIdOf(agent.agentId, context);

  // The project of the session that was chosen, else of this chat.
  const chosen = existing && session.threadId !== TRIGGER_SESSION ? session.threadId : null;
  const place =
    before && !chosen
      ? null
      : await context.projectOfThread(typeof chosen === 'string' ? chosen : context.threadId);
  const target: Doc = {
    ...(before?.target ?? defaultAutomationTarget(trigger, place?.projectId ?? null)),
    ...(chosen && place ? { projectScope: { type: 'pinned', projectId: place.projectId } } : {}),
    ...(existing && (!before || before.target.workspaceMode === 'worktree')
      ? { workspaceMode: 'workspace' }
      : {}),
    ...raw,
    ...(raw.sessionTarget === undefined ? {} : { sessionTarget: session }),
    ...(raw.projectScope === undefined ? {} : { projectScope: scope }),
    ...(raw.agentAssignment === undefined ? {} : { agentAssignment: agent }),
  };
  if (target.model !== undefined) {
    target.model = { providerId: null, modelId: null, effort: 'default', ...asDoc(target.model) };
  }
  return target;
}

/** Fills in what an agent may leave out. The schema judges the result. */
export async function completeRule(rule: Doc, context: DraftContext): Promise<Doc> {
  const { before } = context;
  const trigger = asDoc(rule.trigger ?? before?.trigger);
  if (trigger.kind === 'schedule') trigger.timezone ??= localZone();
  const action = asDoc(rule.action);
  const kept = before && (action.type ?? before.action.type) === before.action.type;
  return {
    enabled: true,
    conditions: { matchMode: 'all', predicates: [] },
    concurrencyPolicy: 'skip',
    ...before,
    ...rule,
    trigger,
    action: { ...(kept ? before.action : {}), ...action },
    target: await completeTarget(
      asDoc(rule.target),
      trigger as AutomationRuleDraft['trigger'],
      context,
    ),
  };
}

/** One line about where a rule works and who does it, for agents. */
export function describeTarget(
  { target, action }: Pick<AutomationRuleDraft, 'target' | 'action'>,
  { projectName, sessionTitle, agentName, harnessId, modelId, missing }: ResolvedTarget,
): string {
  const gone = (what: (typeof missing)[number], name: string): string =>
    missing.includes(what) ? `${name} (deleted)` : name;
  const { projectScope, sessionTarget, workspaceMode } = target;
  const parts = [
    projectScope.type === 'pinned'
      ? gone('project', projectName ?? 'a project')
      : projectScope.type === 'global'
        ? 'no project'
        : 'the project it happens in',
  ];
  if (action.type === 'prompt') {
    if (sessionTarget.type === 'ephemeral') parts.push('temporary session');
    else if (sessionTarget.type === 'new_session') parts.push('new session');
    else if (sessionTarget.threadId === TRIGGER_SESSION) parts.push('the session it happens in');
    else parts.push(`session "${gone('session', sessionTitle ?? 'Untitled')}"`);
    parts.push(`agent ${gone('agent', agentName ?? 'default')}`);
    if (target.model) parts.push(`model ${modelId ?? harnessId}`);
    parts.push(workspaceMode);
  }
  return parts.join(', ');
}

export const TARGET_CHOICES: readonly (readonly [RegExp, string])[] = [
  [/^target\.projectScope\.type$/, 'pinned, trigger_project, global'],
  [/^target\.sessionTarget\.type$/, 'ephemeral, new_session, existing_session'],
  [/^target\.agentAssignment\.type$/, 'default, settings_agent'],
  [
    /^target\.workspaceMode$/,
    (
      automationTargetSchema.shape.workspaceMode
        .options satisfies readonly AutomationTarget['workspaceMode'][]
    ).join(', '),
  ],
];
