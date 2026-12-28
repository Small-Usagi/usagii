import type { AutomationTrigger, ProjectRecord, SubagentRunState } from '@usagii/shared';
import type { ChatGate, DurableChatLifecycle, ToolActivity } from '../turns/lifecycle';
import { classifyPath } from '../wsl/paths';
import { GitWatch } from './git-watch';
import type { AutomationService } from './service';
import type { TriggerContext } from './surroundings';

type TriggerName =
  | Extract<AutomationTrigger, { kind: 'event' }>['event']
  | Extract<AutomationTrigger, { kind: 'hook' }>['hook'];

/** A follow-up that starts right after a turn is part of the same work. */
const SETTLE_MS = 400;
const MAX_REMEMBERED = 512;

/** Harnesses name their tools differently; the kind they report is common to all. */
const NAMES_BY_KIND: Readonly<Record<string, readonly string[]>> = {
  edit: ['fs_write', 'apply_patch'],
  delete: ['fs_write'],
  move: ['fs_write'],
  'fs.write': ['fs_write', 'apply_patch'],
  execute: ['terminal_exec'],
  'terminal.exec': ['terminal_exec'],
  read: ['fs_read'],
};

/** Every name a matcher may use for one tool. */
export function toolNames(name: string, kind?: unknown): string[] {
  return [
    ...new Set([name, ...(typeof kind === 'string' ? [kind, ...(NAMES_BY_KIND[kind] ?? [])] : [])]),
  ];
}

export interface AutomationTriggersDeps {
  readonly service: Pick<AutomationService, 'matching' | 'fireQuietly' | 'guard' | 'ownsThread'>;
  readonly chat: {
    observeLifecycle(observer: DurableChatLifecycle): () => void;
    isTurnActive(threadId: string): boolean;
  };
  readonly subagents: { subscribeUpdates(listener: (run: SubagentRunState) => void): () => void };
  /** The project a chat belongs to, with the folder the chat works in. */
  readonly projectOfThread: (threadId: string) => Promise<ProjectRecord | null>;
  readonly projects: () => Promise<readonly ProjectRecord[]>;
  /** The folder this process can open. */
  readonly folderOf: (project: ProjectRecord) => string;
  /** Whether this is the first start after an update. */
  readonly updated: () => Promise<boolean>;
  readonly settleMs?: number;
}

interface Turn {
  /** An automation started it. */
  readonly automated: boolean;
  readonly harnessId: string | undefined;
}

/**
 * @primitive AutomationTriggers
 * @invariants
 * - Turns what happens in chats, subagents and Git into automation triggers. Without a rule for a trigger it does
 *   nothing: no lookup, no watcher.
 * - Work an automation started, in its own chat or in one that was already open, only meets rules that guard
 *   (`blocking`), so automations can't set each other off in a circle. The same goes for Git changes made in a
 *   project while an automation works there.
 * - A guard refuses with a text the agent or the user sees. The end of a turn waits for one but isn't refused.
 * - Tools a harness runs without asking can be seen afterwards but not stopped.
 * @consumers `registerAutomationsFeature`
 */
export class AutomationTriggers {
  private readonly git = new GitWatch((root) => void this.lookAt(root));
  private readonly turns = new Map<string, Turn>();
  private readonly created = new Set<string>();
  private readonly tools = new Map<string, ToolActivity>();
  private readonly subagentRuns = new Map<string, 'running' | 'done'>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** WSL distros something ran in, so looking at them starts nothing. */
  private readonly awake = new Set<string>();
  private stops: (() => void)[] = [];

  constructor(private readonly deps: AutomationTriggersDeps) {}

  attach(): void {
    this.stops = [
      this.deps.chat.observeLifecycle({
        onThreadCreated: (threadId) => {
          remember(this.created, threadId);
        },
        onTurnStarted: (threadId, _turnId, harnessId) => this.turnStarted(threadId, harnessId),
        onTurnFinished: (threadId, _turnId, _status, reason) => this.turnFinished(threadId, reason),
        onToolActivity: (threadId, activity) => this.toolActivity(threadId, activity),
        onCompacting: (threadId) => this.emit('hook.pre_compact', threadId),
        gate: (gate) => this.gate(gate),
      }),
      this.deps.subagents.subscribeUpdates((run) => this.subagentUpdate(run)),
    ];
  }

  async started(): Promise<void> {
    this.emit('app.startup');
    if (this.wants('app.updated') && (await this.deps.updated())) this.emit('app.updated');
  }

  /** Watches the projects that rules are about. Called whenever rules change. */
  async rulesChanged(): Promise<void> {
    const rules = GIT_EVENTS.flatMap((event) => this.deps.service.matching(event));
    if (rules.length === 0) {
      this.git.close();
      return;
    }
    const wanted = new Set(
      rules.map(({ target: { projectScope } }) =>
        projectScope.type === 'pinned' ? projectScope.projectId : null,
      ),
    );
    const projects = (await this.deps.projects()).filter(
      ({ projectId }) => wanted.has(null) || wanted.has(projectId),
    );
    await this.git.watch(new Set(projects.map(this.deps.folderOf)));
  }

  /** The window got focus: someone may have used Git elsewhere. */
  async focused(): Promise<void> {
    if (!GIT_EVENTS.some((event) => this.wants(event))) return;
    for (const project of await this.deps.projects()) {
      const root = this.deps.folderOf(project);
      const place = safeClassify(root);
      if (place && (place.kind !== 'wsl' || this.awake.has(place.distro))) {
        await this.lookAt(root, project);
      }
    }
  }

  /** Usagii ran a Git command there. */
  async gitCommand(root: string): Promise<void> {
    if (GIT_EVENTS.some((event) => this.wants(event))) await this.lookAt(root);
  }

  /** What an automation did there isn't news. */
  async runEnded(project: ProjectRecord): Promise<void> {
    if (GIT_EVENTS.some((event) => this.wants(event))) {
      await this.git.look(this.deps.folderOf(project));
    }
  }

  dispose(): void {
    for (const stop of this.stops) stop();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.git.close();
  }

  private wants(trigger: TriggerName): boolean {
    return this.deps.service.matching(trigger).length > 0;
  }

  private emit(trigger: TriggerName, threadId?: string, more: Partial<TriggerContext> = {}): void {
    void this.fireAll(trigger, threadId, more).catch((error: unknown) => {
      console.error(
        `automations: ${trigger} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  private async fireAll(
    trigger: TriggerName,
    threadId: string | undefined,
    more: Partial<TriggerContext>,
  ): Promise<void> {
    const rules = this.deps.service.matching(trigger, more.toolNames);
    if (rules.length === 0) return;
    const context = await this.contextOf(trigger, threadId, more);
    for (const { id } of rules) this.deps.service.fireQuietly(id, context);
  }

  private async contextOf(
    trigger: TriggerName,
    threadId: string | undefined,
    more: Partial<TriggerContext>,
  ): Promise<TriggerContext> {
    if (!threadId) return { trigger, ...more };
    // Read before the first await: the turn may be over by then.
    const turn = this.turns.get(threadId);
    const automated =
      trigger === 'hook.before_prompt' ? this.deps.service.ownsThread(threadId) : turn?.automated;
    const project = await this.deps.projectOfThread(threadId).catch(() => null);
    return {
      trigger,
      threadId,
      ...(automated ? { automated: true } : {}),
      ...(turn?.harnessId ? { harnessId: turn.harnessId } : {}),
      ...(project ? { project } : {}),
      ...more,
    };
  }

  private async gate(gate: ChatGate): Promise<string | null> {
    const trigger = `hook.${gate.at}` as const;
    const names = gate.at === 'before_tool' ? toolNames(gate.tool, gate.arguments.kind) : undefined;
    const rules = this.deps.service.matching(trigger, names);
    if (rules.length === 0) return null;
    const context = await this.contextOf(trigger, gate.threadId, {
      ...(names ? { toolNames: names } : {}),
    });
    const guards = rules.filter(({ action }) => 'blocking' in action && action.blocking);
    for (const rule of rules) {
      if (!guards.includes(rule)) this.deps.service.fireQuietly(rule.id, context);
    }
    const answers = await Promise.all(guards.map(({ id }) => this.deps.service.guard(id, context)));
    return gate.at === 'turn_stop' ? null : (answers.find((answer) => answer !== null) ?? null);
  }

  private turnStarted(threadId: string, harnessId: string | undefined): void {
    const pending = this.timers.get(threadId);
    if (pending) {
      clearTimeout(pending);
      this.timers.delete(threadId);
    }
    const automated = this.deps.service.ownsThread(threadId);
    remember(this.turns, threadId, { automated, harnessId });
    if (this.created.delete(threadId)) this.emit('session.created', threadId);
    // What happened before belongs to the user, what follows to this turn.
    this.lookInThread(threadId, false);
  }

  private lookInThread(threadId: string, own: boolean): void {
    if (!GIT_EVENTS.some((event) => this.wants(event))) return;
    void this.deps
      .projectOfThread(threadId)
      .then(async (project) => {
        if (!project) return;
        const root = this.deps.folderOf(project);
        const place = safeClassify(root);
        if (place?.kind === 'wsl') this.awake.add(place.distro);
        await this.lookAt(root, project, own ? threadId : undefined);
      })
      .catch(() => undefined);
  }

  private turnFinished(
    threadId: string,
    reason: 'completed' | 'requested' | 'interrupted' | 'adapter_failed',
  ): void {
    const existing = this.timers.get(threadId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(threadId);
    }
    this.lookInThread(threadId, true);
    if (reason === 'requested') return;
    const timer = setTimeout(() => {
      if (this.timers.get(threadId) === timer) this.timers.delete(threadId);
      if (this.deps.chat.isTurnActive(threadId)) return;
      this.emit(reason === 'completed' ? 'session.completed' : 'session.failed', threadId);
    }, this.deps.settleMs ?? SETTLE_MS);
    this.timers.set(threadId, timer);
  }

  private toolActivity(threadId: string, activity: ToolActivity): void {
    if (!this.wants('hook.after_tool') && !this.wants('hook.after_tool_failure')) return;
    const key = `${threadId}:${activity.toolCallId}`;
    const before = this.tools.get(key);
    const known: ToolActivity = {
      toolCallId: activity.toolCallId,
      title: activity.title ?? before?.title,
      toolKind: activity.toolKind ?? before?.toolKind,
      paths: activity.paths?.length ? activity.paths : before?.paths,
    };
    if (activity.status !== 'completed' && activity.status !== 'failed') {
      remember(this.tools, key, known);
      return;
    }
    this.tools.delete(key);
    this.emit(
      activity.status === 'completed' ? 'hook.after_tool' : 'hook.after_tool_failure',
      threadId,
      {
        toolNames: toolNames(known.title ?? '', known.toolKind),
        ...(known.paths?.length ? { files: known.paths } : {}),
      },
    );
  }

  private subagentUpdate(run: SubagentRunState): void {
    const { runId, status, parentThreadId } = run;
    const before = this.subagentRuns.get(runId);
    const over = status === 'completed' || status === 'failed' || status === 'cancelled';
    remember(this.subagentRuns, runId, over ? 'done' : 'running');
    if (before === undefined) this.emit('subagent.spawned', parentThreadId);
    if (status === 'completed' && before !== 'done')
      this.emit('subagent.completed', parentThreadId);
  }

  private async lookAt(root: string, at?: ProjectRecord, threadId?: string): Promise<void> {
    const events = await this.git.look(root);
    if (events.length === 0) return;
    const normRoot = normalizeFolder(root);
    const project =
      at ??
      (await this.deps.projects()).find(
        (known) => normalizeFolder(this.deps.folderOf(known)) === normRoot,
      );
    for (const event of events) this.emit(event, threadId, project ? { project } : {});
  }
}

const GIT_EVENTS = [
  'git.push',
  'git.pull',
  'git.merge',
  'git.fetch',
  'git.commit',
  'git.branch_switch',
] as const;

/** Keeps the newest entries only: a chat that never ends must not grow this forever. */
function remember(set: Set<string>, key: string): void;
function remember<T>(map: Map<string, T>, key: string, value: T): void;
function remember(store: Set<string> | Map<string, unknown>, key: string, value?: unknown): void {
  store.delete(key);
  if (store instanceof Map) store.set(key, value);
  else store.add(key);
  if (store.size > MAX_REMEMBERED) store.delete(store.keys().next().value ?? key);
}

function safeClassify(path: string): ReturnType<typeof classifyPath> | null {
  try {
    return classifyPath(path);
  } catch {
    return null;
  }
}

function normalizeFolder(path: string): string {
  const normalized = path.replaceAll('/', '\\').replace(/\\+$/, '');
  return /^[a-zA-Z]:/.test(normalized) || normalized.startsWith('\\\\')
    ? normalized.toLowerCase()
    : path.replace(/\/+$/, '');
}
