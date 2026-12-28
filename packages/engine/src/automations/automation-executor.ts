import { posix, win32 } from 'node:path';
import {
  type AgentEvent,
  AUTOMATION_BLOCKING_TIMEOUT_MS,
  type AutomationAction,
  type AutomationOrigin,
  type AutomationRunTarget,
  type AutomationTarget,
  type Message,
  type PermissionLevel,
  PROTOCOL_VERSION,
  type ProjectRecord,
  type SandboxPolicy,
} from '@usagii/shared';
import type { AutoVerifyExec } from '../orchestrator/auto-verify';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import type { PsychoscriptVm } from '../script/vm';
import type { DurableInboundMessage } from '../turns/durable-chat';
import type { DurableChatLifecycle } from '../turns/lifecycle';
import { classifyPath } from '../wsl/paths';
import {
  CANCELLED,
  CommandRefused,
  type ExecutionResult,
  expectReply,
  failed,
  skipped,
} from './outcome';
import type { AutomationTargets, Launch } from './targets';
import { fillCommand, fillPrompt, type TemplateValues } from './template';
import { watchTurn } from './turn-watch';
import type { RunWorktree, RunWorktrees } from './worktrees';

const MAX_OUTPUT_CHARS = 4_000;
const SHELL_TIMEOUT_MS = 5 * 60_000;
const SCRIPT_TIMEOUT_MS = 30_000;

export interface ExecutionInput {
  readonly name: string;
  readonly action: AutomationAction;
  readonly target: AutomationTarget;
  readonly origin: AutomationOrigin;
  readonly project: ProjectRecord | null;
  /** The thread the trigger came from. */
  readonly activeThreadId?: string;
  readonly values: TemplateValues;
  readonly signal: AbortSignal;
  onThread(threadId: string): void;
  /** Where it works and who does it. Told again when its worktree is gone. */
  onTarget(target: AutomationRunTarget): void;
  /** An agent waits for the user's permission, or goes on. */
  onWaiting(waiting: boolean): void;
}

export interface AutomationExecutorDeps {
  readonly chat: {
    handleCommand(message: DurableInboundMessage): Promise<Message>;
    observeLifecycle(observer: DurableChatLifecycle): () => void;
    isTurnActive(threadId: string): boolean;
    cancelQueuedTurn(threadId: string, itemId: string): boolean;
    subscribeQueueEvents(listener: (event: AgentEvent) => void): () => void;
  };
  readonly worktrees: RunWorktrees;
  readonly targets: Pick<AutomationTargets, 'plan'>;
  readonly exec: AutoVerifyExec;
  /** Made on first use: most people never write a script. */
  readonly vm: () => Pick<PsychoscriptVm, 'execute'>;
  readonly projectEnv: (root: string) => Promise<Readonly<Record<string, string>>>;
  saveOrigin(threadId: string, origin: AutomationOrigin): Promise<void>;
  readonly settleMs?: number;
}

/** What each workspace mode means for the chat. */
const ACCESS = {
  'read-only': { permission: 'read_only', sandboxPolicy: 'read-only' },
  worktree: { permission: 'risky', sandboxPolicy: 'workspace' },
  workspace: { permission: 'risky', sandboxPolicy: 'workspace' },
  'full-access': { permission: 'full', sandboxPolicy: 'full-access' },
} as const satisfies Record<
  AutomationTarget['workspaceMode'],
  { readonly permission: PermissionLevel; readonly sandboxPolicy: SandboxPolicy }
>;

/** The end of what was printed, without secrets. */
function tail(text: string): string | null {
  const clean = maskSecretsWithPlaceholders(text).text.trim();
  return clean ? clean.slice(-MAX_OUTPUT_CHARS) : null;
}

const frame = () => ({ v: PROTOCOL_VERSION, id: `automation-${crypto.randomUUID()}` }) as const;

const placeOf = (project: ProjectRecord | null, launch?: Launch): AutomationRunTarget => ({
  projectName: project?.name.slice(0, 256) ?? null,
  agentName: launch?.agent.name ?? null,
  harnessId: launch?.choice?.harnessId ?? null,
  modelId: launch?.choice?.modelId ?? null,
  worktreePath: null,
});

/**
 * @primitive AutomationExecutor
 * @invariants
 * - Drives chats and worktrees with the same messages the UI sends, so locks, approvals and history apply.
 * - A thread is marked with its `AutomationOrigin` before its first turn starts.
 * - The workspace mode becomes the chat's permission level: `read-only` denies writes, `workspace` and `worktree`
 *   ask for risky actions and wait for the user, `full-access` allows. Nothing here ever answers a permission request.
 * - A busy existing session gets the prompt in its queue. The turn that runs is never stopped, not even by cancelling.
 * - The worktree of a temporary session is removed after the run when nothing changed in it.
 * - A project, session or agent that is gone means `skipped`, with the reason.
 * - Commands run in the project folder, in its own environment, with secrets of the engine removed. A blocking one
 *   gets at most `AUTOMATION_BLOCKING_TIMEOUT_MS`. Scripts have no files, network or environment at all.
 * - `execute` never throws; a failure is a stable reason code.
 * @consumers `AutomationService`
 */
export class AutomationExecutor {
  constructor(private readonly deps: AutomationExecutorDeps) {}

  async execute(input: ExecutionInput): Promise<ExecutionResult> {
    try {
      if (input.signal.aborted) return CANCELLED;
      const { action, target } = input;
      if (target.projectScope.type === 'pinned' && !input.project) {
        return skipped('project_not_found');
      }
      if (action.type !== 'prompt') input.onTarget(placeOf(input.project));
      switch (action.type) {
        case 'prompt':
          return await this.prompt(input, action);
        case 'shell':
          return await this.shell(input, action);
        case 'script':
          return await this.script(input, action);
        case 'workflow':
          return failed('workflow_unavailable', 'Workflow runner not yet enabled');
      }
    } catch (error) {
      if (input.signal.aborted) return CANCELLED;
      if (error instanceof CommandRefused) return failed(error.message);
      const message = error instanceof Error ? error.message : String(error);
      console.error(`automations: ${input.action.type} failed: ${message}`);
      return failed('failed', tail(message));
    }
  }

  private async prompt(
    input: ExecutionInput,
    action: Extract<AutomationAction, { type: 'prompt' }>,
  ): Promise<ExecutionResult> {
    const { target, project } = input;
    const launch = await this.deps.targets.plan(target, project, input.activeThreadId);
    if (typeof launch === 'string') return skipped(launch);
    if (!launch.choice) return failed('no_harness');
    const place = placeOf(project, launch);
    // An existing session that is gone may have been replaced by a new one, which gets the project's folder.
    if (launch.session.type === 'existing_session' || target.workspaceMode !== 'worktree') {
      input.onTarget(place);
      return this.send(input, action, launch, project?.rootPath);
    }
    if (!project) return failed('no_project');
    const worktree = await this.deps.worktrees.create(project);
    input.onTarget({ ...place, worktreePath: worktree.path });
    let threadId: string | undefined;
    const watched: ExecutionInput = {
      ...input,
      onThread: (id) => {
        threadId = id;
        input.onThread(id);
      },
    };
    try {
      return await this.send(watched, action, launch, worktree.path);
    } finally {
      if (launch.session.type === 'ephemeral') {
        const gone = await this.tidy(worktree, project, threadId);
        if (gone) input.onTarget(place);
      }
    }
  }

  private async send(
    input: ExecutionInput,
    action: Extract<AutomationAction, { type: 'prompt' }>,
    { agent, choice, session }: Launch,
    rootPath: string | undefined,
  ): Promise<ExecutionResult> {
    const { chat } = this.deps;
    if (!choice) return failed('no_harness');
    const existing = session.type === 'existing_session';
    let threadId: string;
    if (existing) threadId = session.threadId;
    else {
      const thread = await chat.handleCommand({
        ...frame(),
        type: 'thread.create',
        payload: {
          title: input.name,
          ...(session.type === 'ephemeral' ? { kind: 'side' as const } : {}),
        },
      });
      threadId = expectReply(thread, 'thread.accepted').payload.threadId;
      await this.deps.saveOrigin(threadId, input.origin);
      if (rootPath) await this.bind(threadId, rootPath);
    }
    if (input.signal.aborted) return CANCELLED;
    input.onThread(threadId);

    const command = frame();
    const { settleMs } = this.deps;
    const turn = watchTurn(chat, { ...input, threadId, existing, commandId: command.id, settleMs });
    try {
      const sent = await chat.handleCommand({
        ...command,
        type: 'thread.send',
        payload: {
          threadId,
          prompt: fillPrompt(action.prompt, input.values),
          presetId: agent.id,
          route: 'acp',
          harnessId: choice.harnessId,
          ...(choice.providerId ? { providerId: choice.providerId } : {}),
          ...(choice.modelId ? { modelId: choice.modelId } : {}),
          effort: choice.effort,
          ...ACCESS[input.target.workspaceMode],
          ...(existing ? { queueMode: 'queue' as const } : {}),
        },
      });
      expectReply(sent, 'thread.accepted');
      return await turn.done;
    } finally {
      turn.stop();
    }
  }

  private async bind(threadId: string, rootPath: string): Promise<void> {
    const bound = await this.deps.chat.handleCommand({
      ...frame(),
      type: 'thread.worktree.set',
      payload: { threadId, rootPath },
    });
    expectReply(bound, 'thread.worktree.result');
  }

  /** Removes a worktree nothing changed in; its session goes on in the project itself. */
  private async tidy(
    worktree: RunWorktree,
    project: ProjectRecord,
    threadId: string | undefined,
  ): Promise<boolean> {
    try {
      if (!(await this.deps.worktrees.removeUnchanged(project, worktree))) return false;
      if (threadId) await this.bind(threadId, project.rootPath);
      return true;
    } catch (error) {
      console.error(
        `automations: worktree not removed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private async shell(
    { project, values, signal }: ExecutionInput,
    action: Extract<AutomationAction, { type: 'shell' }>,
  ): Promise<ExecutionResult> {
    if (!project) return failed('no_project');
    const root = project.rootPath;
    const { kind } = classifyPath(root);
    const cwd = insideProject(root, action.cwd, kind === 'posix');
    if (!cwd) return failed('cwd_outside_project');
    const filled = fillCommand(action.command, values, kind === 'windows' ? 'cmd' : 'sh');
    if (!filled) return failed('unsafe_value');
    const result = await this.deps.exec({
      command: filled.command,
      worktreeRoot: cwd,
      ...(project.distro ? { distro: project.distro } : {}),
      timeoutMs: timeoutOf(action, SHELL_TIMEOUT_MS),
      signal,
      projectEnv: { ...(await this.deps.projectEnv(root)), ...filled.env },
    });
    if (signal.aborted) return CANCELLED;
    const output = tail(result.output);
    if (result.timedOut) return failed('timeout', output);
    return result.exitCode === 0
      ? { status: 'succeeded', reason: null, output }
      : failed(result.exitCode === null ? 'not_started' : `exit_${result.exitCode}`, output);
  }

  private async script(
    { origin, values, signal }: ExecutionInput,
    action: Extract<AutomationAction, { type: 'script' }>,
  ): Promise<ExecutionResult> {
    let vm: Pick<PsychoscriptVm, 'execute'>;
    try {
      vm = this.deps.vm();
    } catch {
      return failed('script_unavailable', 'The script sandbox could not start, so nothing ran.');
    }
    const result = await vm.execute({
      code: action.code,
      threadId: origin.runId,
      runId: origin.runId,
      bindings: {},
      input: JSON.stringify(values),
      signal,
      timeoutMs: timeoutOf(action, SCRIPT_TIMEOUT_MS),
    });
    if (signal.aborted) return CANCELLED;
    const output = tail(result.errorMessage ?? result.output);
    return result.ok ? { status: 'succeeded', reason: null, output } : failed('script', output);
  }
}

function timeoutOf(
  action: { readonly blocking?: boolean | undefined; readonly timeoutMs?: number | undefined },
  usual: number,
): number {
  const wanted = action.timeoutMs ?? usual;
  return action.blocking ? Math.min(wanted, AUTOMATION_BLOCKING_TIMEOUT_MS) : wanted;
}

function insideProject(root: string, cwd: string | undefined, isPosix: boolean): string | null {
  if (!cwd) return root;
  const path = isPosix ? posix : win32;
  const target = path.resolve(root, cwd);
  const relative = path.relative(root, target);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
    ? null
    : target;
}
