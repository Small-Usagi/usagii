import {
  type Agent,
  type AgentsSettings,
  type AutomationRule,
  type AutomationRuleDraft,
  type AutomationRun,
  type AutomationRunView,
  type AutomationTarget,
  type AutomationView,
  type HarnessModelChoice,
  type ProjectRecord,
  type ResolvedTarget,
  startAgent,
  TRIGGER_SESSION,
} from '@usagii/shared';
import { AppError } from '../app/router';
import type { SessionInfo } from '../db/automation-store';

/** How a session ran last. */
export interface SessionSettings {
  readonly presetId: string;
  readonly choice: HarnessModelChoice | null;
}

export interface AutomationTargetsDeps {
  readonly worker: { automationOp<T>(method: string, input?: unknown): Promise<T> };
  readonly principalId: string;
  readonly projects: () => Promise<readonly ProjectRecord[]>;
  readonly agents: () => Promise<AgentsSettings>;
  /** What a project says about agents. */
  readonly projectAgents: (rootPath: string) => Promise<Parameters<typeof startAgent>[1]>;
  readonly lastSettings: (threadId: string) => Promise<SessionSettings | null>;
  readonly defaultHarnessId: () => string | undefined;
}

/** What a prompt is sent with. */
export interface Launch {
  readonly agent: Agent;
  readonly choice: HarnessModelChoice | null;
  readonly session:
    | { readonly type: 'ephemeral' | 'new_session' }
    | { readonly type: 'existing_session'; readonly threadId: string };
}

type TargetProblem = 'session_not_found' | 'agent_not_found';

/** Everything names are looked up in, read once per answer. */
interface Directory {
  readonly projects: readonly ProjectRecord[];
  readonly agents: AgentsSettings;
  readonly sessions: ReadonlyMap<string, SessionInfo>;
}

const sessionIdOf = ({ sessionTarget }: AutomationTarget): string | null =>
  sessionTarget.type === 'existing_session' && sessionTarget.threadId !== TRIGGER_SESSION
    ? sessionTarget.threadId
    : null;

const usable = (session: SessionInfo | undefined): session is SessionInfo =>
  session?.state === 'session';

/**
 * @primitive AutomationTargets
 * @invariants
 * - The one place where a rule's ids become a project, a session, an agent and a model, for running and for showing.
 * - A chosen model wins over the agent's. An existing session keeps its agent and model where the rule names none;
 *   otherwise the agent is the one a new session in that project starts with.
 * - A deleted or temporary session counts as missing, and `onMissingSession` decides. A deleted agent is never
 *   replaced by another one.
 * - What is missing keeps the name it had when the rule was saved.
 * @consumers `AutomationExecutor`, `AutomationAgentService`, `registerAutomationsFeature`
 */
export class AutomationTargets {
  constructor(private readonly deps: AutomationTargetsDeps) {}

  async plan(
    target: AutomationTarget,
    project: ProjectRecord | null,
    triggerThreadId?: string,
  ): Promise<Launch | TargetProblem> {
    const session = await this.sessionFor(target, triggerThreadId);
    if (!session) return 'session_not_found';
    const settings = await this.deps.agents();
    const find = (id?: string) => settings.agents.find((agent) => agent.id === id);
    const { agentAssignment } = target;
    const assigned =
      agentAssignment.type === 'settings_agent' ? find(agentAssignment.agentId) : undefined;
    if (agentAssignment.type === 'settings_agent' && !assigned) return 'agent_not_found';
    const last =
      session.type === 'existing_session' ? await this.deps.lastSettings(session.threadId) : null;
    const agent =
      assigned ?? find(last?.presetId) ?? find(await this.startAgentIn(settings, project));
    if (!agent) return 'agent_not_found';
    const choice =
      target.model ??
      assigned?.model ??
      last?.choice ??
      agent.model ??
      this.harnessDefault(this.deps.defaultHarnessId());
    return { agent, choice, session };
  }

  /** The names of several targets. */
  async resolve(targets: readonly AutomationTarget[]): Promise<ResolvedTarget[]> {
    const directory = await this.directory(targets);
    return Promise.all(targets.map((target) => this.resolveIn(directory, target)));
  }

  async view(rules: readonly AutomationRule[]): Promise<AutomationView[]> {
    const names = await this.resolve(rules.map(({ target }) => target));
    return rules.flatMap((rule, i) => {
      const resolved = names[i];
      return resolved ? [{ ...rule, resolved }] : [];
    });
  }

  async viewRuns(runs: readonly AutomationRun[]): Promise<AutomationRunView[]> {
    const sessions = await this.sessions(runs.flatMap(({ threadId }) => threadId ?? []));
    return runs.map((run) => {
      const session = run.threadId ? sessions.get(run.threadId) : undefined;
      return {
        ...run,
        session: session ? { title: session.title, state: session.state } : null,
      };
    });
  }

  /** Writes down what things are called now, for when they are gone. */
  async snapshot<T extends AutomationRuleDraft>(rule: T): Promise<T> {
    const { projects, agents, sessions } = await this.directory([rule.target]);
    const { projectScope, sessionTarget, agentAssignment } = rule.target;
    const target = { ...rule.target };
    if (projectScope.type === 'pinned') {
      const name = projects.find((known) => known.projectId === projectScope.projectId)?.name;
      if (name) target.projectScope = { ...projectScope, projectNameSnapshot: name.slice(0, 256) };
    }
    if (sessionTarget.type === 'existing_session') {
      const session = sessions.get(sessionTarget.threadId);
      if (usable(session)) {
        target.sessionTarget = { ...sessionTarget, sessionTitleSnapshot: session.title };
      }
    }
    if (agentAssignment.type === 'settings_agent') {
      const name = agents.agents.find(({ id }) => id === agentAssignment.agentId)?.name;
      if (name) target.agentAssignment = { ...agentAssignment, nameSnapshot: name };
    }
    return { ...rule, target };
  }

  /** Sessions with this title, newest first. */
  sessionsCalled(title: string): Promise<SessionInfo[]> {
    const { worker, principalId } = this.deps;
    return worker.automationOp('sessionsCalled', { principalId, title });
  }

  async session(threadId: string): Promise<SessionInfo | null> {
    const session = (await this.sessions([threadId])).get(threadId);
    return usable(session) ? session : null;
  }

  agents(): Promise<AgentsSettings> {
    return this.deps.agents();
  }

  /** Makes the temporary session of a run an ordinary one. */
  async promote(runId: string): Promise<AutomationRunView> {
    const { worker, principalId } = this.deps;
    const run = await worker.automationOp<AutomationRun | null>('promoteRun', {
      principalId,
      runId,
    });
    if (!run) throw new AppError('not_found');
    const [view] = await this.viewRuns([run]);
    if (!view) throw new AppError('not_found');
    return view;
  }

  private async sessionFor(
    { sessionTarget }: AutomationTarget,
    triggerThreadId: string | undefined,
  ): Promise<Launch['session'] | null> {
    if (sessionTarget.type !== 'existing_session') return sessionTarget;
    if (sessionTarget.threadId === TRIGGER_SESSION) {
      // It is in use right now, so it exists.
      if (triggerThreadId) return { type: 'existing_session', threadId: triggerThreadId };
    } else if (await this.session(sessionTarget.threadId)) {
      return { type: 'existing_session', threadId: sessionTarget.threadId };
    }
    switch (sessionTarget.onMissingSession) {
      case 'create_new':
        return { type: 'new_session' };
      case 'ephemeral':
        return { type: 'ephemeral' };
      default:
        return null;
    }
  }

  private async resolveIn(
    { projects, agents, sessions }: Directory,
    target: AutomationTarget,
  ): Promise<ResolvedTarget> {
    const { projectScope, sessionTarget, agentAssignment, model } = target;
    const missing: ResolvedTarget['missing'] = [];
    const project =
      projectScope.type === 'pinned'
        ? projects.find((known) => known.projectId === projectScope.projectId)
        : undefined;
    if (projectScope.type === 'pinned' && !project) missing.push('project');
    const threadId = sessionIdOf(target);
    const found = threadId ? sessions.get(threadId) : undefined;
    const session = usable(found) ? found : undefined;
    if (threadId && !session) missing.push('session');
    const agentId =
      agentAssignment.type === 'settings_agent'
        ? agentAssignment.agentId
        : await this.startAgentIn(agents, project ?? null);
    const agent = agents.agents.find(({ id }) => id === agentId);
    if (!agent) missing.push('agent');
    const choice = model ?? agent?.model ?? this.harnessDefault(this.deps.defaultHarnessId());
    return {
      projectName:
        project?.name.slice(0, 256) ??
        (projectScope.type === 'pinned' ? (projectScope.projectNameSnapshot ?? null) : null),
      sessionTitle:
        session?.title ??
        (sessionTarget.type === 'existing_session'
          ? (sessionTarget.sessionTitleSnapshot ?? null)
          : null),
      sessionUpdatedAt: session?.updatedAt ?? null,
      agentName:
        agent?.name ??
        (agentAssignment.type === 'settings_agent' ? (agentAssignment.nameSnapshot ?? null) : null),
      harnessId: choice?.harnessId ?? null,
      modelId: choice?.modelId ?? null,
      missing,
    };
  }

  private async startAgentIn(
    settings: AgentsSettings,
    project: ProjectRecord | null,
  ): Promise<string> {
    return startAgent(settings, project ? await this.deps.projectAgents(project.rootPath) : null);
  }

  private harnessDefault(harnessId: string | undefined): HarnessModelChoice | null {
    return harnessId ? { harnessId, providerId: null, modelId: null, effort: 'default' } : null;
  }

  private async directory(targets: readonly AutomationTarget[]): Promise<Directory> {
    const [projects, agents, sessions] = await Promise.all([
      this.deps.projects(),
      this.deps.agents(),
      this.sessions(targets.flatMap((target) => sessionIdOf(target) ?? [])),
    ]);
    return { projects, agents, sessions };
  }

  private async sessions(ids: readonly string[]): Promise<ReadonlyMap<string, SessionInfo>> {
    if (ids.length === 0) return new Map();
    const { worker, principalId } = this.deps;
    const found = await worker.automationOp<SessionInfo[]>('sessions', {
      principalId,
      threadIds: [...new Set(ids)],
    });
    return new Map(found.map((session) => [session.threadId, session]));
  }
}
