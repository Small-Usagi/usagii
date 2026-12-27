import { posix, win32 } from 'node:path';
import {
  AUTOMATION_BLOCKING_TIMEOUT_MS,
  type AutomationAction,
  type AutomationOrigin,
  type Message,
  type PermissionLevel,
  PROTOCOL_VERSION,
  type ProjectRecord,
} from '@usagii/shared';
import type { AutoVerifyExec } from '../orchestrator/auto-verify';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import type { PsychoscriptVm } from '../script/vm';
import type { DurableInboundMessage } from '../turns/durable-chat';
import type { DurableChatLifecycle } from '../turns/lifecycle';
import type { WorkspaceInboundMessage } from '../workspace/service';
import { classifyPath } from '../wsl/paths';
import { fillCommand, fillPrompt, type TemplateValues } from './template';

const MAX_OUTPUT_CHARS = 4_000;
const SHELL_TIMEOUT_MS = 5 * 60_000;
const SCRIPT_TIMEOUT_MS = 30_000;
/** An automatic follow-up, such as a fix after failed checks, starts right after a turn and is part of the run. */
const SETTLE_MS = 400;

export interface ExecutionResult {
  readonly status: 'succeeded' | 'failed' | 'cancelled';
  readonly reason: string | null;
  readonly output: string | null;
}

export interface ExecutionInput {
  readonly name: string;
  readonly action: AutomationAction;
  readonly origin: AutomationOrigin;
  readonly project: ProjectRecord | null;
  /** The thread the trigger came from. */
  readonly activeThreadId?: string;
  readonly values: TemplateValues;
  readonly signal: AbortSignal;
  onThread(threadId: string): void;
  /** An agent waits for the user's permission, or goes on. */
  onWaiting(waiting: boolean): void;
}

export interface AutomationExecutorDeps {
  readonly chat: {
    handleCommand(message: DurableInboundMessage): Promise<Message>;
    observeLifecycle(observer: DurableChatLifecycle): () => void;
    isTurnActive(threadId: string): boolean;
  };
  readonly workspace: { handleCommand(message: WorkspaceInboundMessage): Promise<Message> };
  readonly exec: AutoVerifyExec;
  /** Made on first use: most people never write a script. */
  readonly vm: () => Pick<PsychoscriptVm, 'execute'>;
  readonly defaultHarnessId: () => string | undefined;
  readonly projectEnv: (root: string) => Promise<Readonly<Record<string, string>>>;
  saveOrigin(threadId: string, origin: AutomationOrigin): Promise<void>;
  readonly settleMs?: number;
}

const PERMISSIONS = {
  'read-only': 'read_only',
  workspace: 'risky',
  'full-access': 'full',
} as const satisfies Record<string, PermissionLevel>;

const failed = (reason: string, output: string | null = null): ExecutionResult => ({
  status: 'failed',
  reason: reason.slice(0, 64),
  output,
});
const CANCELLED: ExecutionResult = { status: 'cancelled', reason: 'cancelled', output: null };

/** The end of what was printed, without secrets. */
function tail(text: string): string | null {
  const clean = maskSecretsWithPlaceholders(text).text.trim();
  return clean ? clean.slice(-MAX_OUTPUT_CHARS) : null;
}

/** A refusal from the chat or workspace service, by its stable code. */
class CommandRefused extends Error {}

function expectReply<T extends Message['type']>(
  reply: Message,
  type: T,
): Extract<Message, { type: T }> {
  if (reply.type === 'error') throw new CommandRefused(reply.payload.code);
  if (reply.type !== type) throw new CommandRefused('unexpected_reply');
  return reply as Extract<Message, { type: T }>;
}

/**
 * @primitive AutomationExecutor
 * @invariants
 * - Drives chats and worktrees with the same messages the UI sends, so locks, approvals and history apply.
 * - A thread is marked with its `AutomationOrigin` before its first turn starts.
 * - The sandbox becomes the chat's permission level: `read-only` denies writes, `workspace` asks for risky actions
 *   and waits for the user, `full-access` allows. Nothing here ever answers a permission request.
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
      const { action } = input;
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
    const { chat, workspace } = this.deps;
    const { project, origin } = input;
    const base = { v: PROTOCOL_VERSION } as const;
    const id = (): string => `automation-${crypto.randomUUID()}`;
    const harnessId = action.harnessId ?? this.deps.defaultHarnessId();
    if (!harnessId) return failed('no_harness');

    let threadId = input.activeThreadId;
    if (action.executionMode === 'active_thread') {
      if (!threadId) return failed('no_active_thread');
    } else {
      let rootPath = project?.rootPath;
      if (action.executionMode === 'worktree') {
        if (!project) return failed('no_project');
        const created = await workspace.handleCommand({
          ...base,
          id: id(),
          type: 'project.worktree.create',
          payload: { projectId: project.projectId },
        });
        rootPath = expectReply(created, 'project.worktree.created').payload.worktreePath;
      }
      const thread = await chat.handleCommand({
        ...base,
        id: id(),
        type: 'thread.create',
        payload: { title: input.name },
      });
      threadId = expectReply(thread, 'thread.accepted').payload.threadId;
      await this.deps.saveOrigin(threadId, origin);
      if (rootPath) {
        const bound = await chat.handleCommand({
          ...base,
          id: id(),
          type: 'thread.worktree.set',
          payload: { threadId, rootPath },
        });
        expectReply(bound, 'thread.worktree.result');
      }
    }
    if (input.signal.aborted) return CANCELLED;
    input.onThread(threadId);

    const turn = this.watchTurn(threadId, input);
    try {
      const sent = await chat.handleCommand({
        ...base,
        id: id(),
        type: 'thread.send',
        payload: {
          threadId,
          prompt: fillPrompt(action.prompt, input.values),
          presetId: 'builder',
          route: 'acp',
          harnessId,
          ...(action.modelId ? { modelId: action.modelId } : {}),
          permission: PERMISSIONS[action.sandboxPolicy],
          sandboxPolicy: action.sandboxPolicy,
          // Waits for the turn that is running now.
          ...(action.executionMode === 'active_thread' ? { queueMode: 'queue' as const } : {}),
        },
      });
      const accepted = expectReply(sent, 'thread.accepted');
      turn.markSent(accepted.payload.turnId ?? undefined);
      return await turn.done;
    } finally {
      turn.stop();
    }
  }

  private watchTurn(
    threadId: string,
    { signal, onWaiting, activeThreadId }: ExecutionInput,
  ): {
    readonly done: Promise<ExecutionResult>;
    markSent(acceptedTurnId?: string): void;
    stop(): void;
  } {
    const { chat } = this.deps;
    const { promise, resolve } = Promise.withResolvers<ExecutionResult>();
    let turnId: string | undefined;
    let sent = false;
    let stopping = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const stopTurn = (): void => {
      if (!signal.aborted || stopping) return;
      if (!turnId) {
        if (sent || activeThreadId) resolve(CANCELLED);
        return;
      }
      stopping = true;
      void chat
        .handleCommand({
          v: PROTOCOL_VERSION,
          id: `automation-${crypto.randomUUID()}`,
          type: 'turn.stop',
          payload: { threadId, turnId },
        })
        .catch(() => undefined)
        // Also when the stop is refused: a cancelled run must not stay open.
        .finally(() => resolve(CANCELLED));
    };
    const unobserve = chat.observeLifecycle({
      onTurnStarted(thread, turn) {
        if (thread !== threadId) return;
        turnId = turn;
        stopTurn();
      },
      onTurnFinished: (thread, _turn, _status, reason) => {
        // Without `turnId` it is the turn this prompt waits for.
        if (thread !== threadId || !turnId) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (chat.isTurnActive(threadId)) return;
          if (reason === 'completed') resolve({ status: 'succeeded', reason: null, output: null });
          else if (reason === 'requested') resolve(CANCELLED);
          else resolve(failed(reason));
        }, this.deps.settleMs ?? SETTLE_MS);
      },
      onApprovalPending(thread, requestId) {
        if (thread === threadId && pending.add(requestId).size === 1) onWaiting(true);
      },
      onApprovalSettled(thread, requestId) {
        if (thread === threadId && pending.delete(requestId) && pending.size === 0)
          onWaiting(false);
      },
    });
    signal.addEventListener('abort', stopTurn, { once: true });
    return {
      done: promise,
      markSent(acceptedTurnId?: string) {
        sent = true;
        if (!turnId && acceptedTurnId) turnId = acceptedTurnId;
        stopTurn();
      },
      stop() {
        unobserve();
        clearTimeout(timer);
        signal.removeEventListener('abort', stopTurn);
      },
    };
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
