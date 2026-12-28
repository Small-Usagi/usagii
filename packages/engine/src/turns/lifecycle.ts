import type { ApprovalDecision } from '@usagii/shared';
import { ExtensionHookError, type ExtensionHost } from '../extensions/extension-host';

/** One tool event of a running turn. Later events of a call may leave out what an earlier one said. */
export interface ToolActivity {
  readonly toolCallId: string;
  readonly status?: string | undefined;
  readonly title?: string | undefined;
  readonly toolKind?: string | undefined;
  readonly paths?: readonly string[] | undefined;
}

/** A moment a chat waits at. */
export type ChatGate =
  | { readonly at: 'before_prompt' | 'turn_stop'; readonly threadId: string }
  | {
      readonly at: 'before_tool';
      readonly threadId: string;
      readonly tool: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    };

/**
 * @primitive DurableChatLifecycle
 * @invariants Observers are told, in order, and can't break a turn by throwing. Only `gate` can hold one up: a
 * returned text refuses the prompt or tool call. The end of a turn can wait for a gate but not be refused.
 * @consumers `DurableChatService.observeLifecycle`: notifications, usage, automations, the AHP arbitrator
 */
export interface DurableChatLifecycle {
  /** A new chat, before its folder is set. Side chats are left out. */
  onThreadCreated?(threadId: string): void;
  onTurnStarted?(threadId: string, turnId: string, harnessId?: string): void;
  /**
   * Called after the canonical `finishTurn` (status and reason) is written, so the durable log
   * always records why a turn ended before any mirror reports it.
   */
  onTurnFinished?(
    threadId: string,
    turnId: string,
    status: 'completed' | 'stopped',
    reason: 'completed' | 'requested' | 'interrupted' | 'adapter_failed',
  ): void;
  onToolActivity?(threadId: string, activity: ToolActivity): void;
  /** Usagii starts summarizing a long chat. A harness that does it by itself doesn't say so. */
  onCompacting?(threadId: string): void;
  /** `title` is what the harness asks to do. */
  onApprovalPending?(threadId: string, requestId: string, title: string): void;
  onApprovalSettled?(threadId: string, requestId: string, decision: ApprovalDecision): void;
  /** The agent asked the user something and waits for the answer. */
  onQuestionPending?(threadId: string, question: string, blockId?: string): void;
  /** A pending agent question was answered or cancelled. */
  onQuestionSettled?(threadId: string, blockId: string): void;
  /** The project's checks failed after this turn and no automatic retry follows. */
  onChecksFailed?(threadId: string, turnId: string): void;
  gate?(gate: ChatGate): Promise<string | null>;
}

/** The first refusal, or null. A gate that breaks refuses: it may be there to protect something. */
export async function askGates(
  observers: Iterable<DurableChatLifecycle>,
  gate: ChatGate,
): Promise<string | null> {
  for (const observer of observers) {
    try {
      const refusal = await observer.gate?.(gate);
      if (refusal) return refusal;
    } catch (error) {
      console.error(
        `usagii-engine: ${gate.at} gate failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'A check before this step failed.';
    }
  }
  return null;
}

export interface GatedToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export type ToolCallVerdict =
  | {
      readonly blocked: false;
      readonly arguments: Record<string, unknown>;
      /** True when at least one hook replaced the arguments. */
      readonly rewritten: boolean;
    }
  | { readonly blocked: true; readonly reason: string; readonly answer?: string };

/**
 * Runs extension `tool.call` hooks and then the gates for a tool about to execute. Returns the (possibly
 * rewritten) arguments, or a block decision. A failing required hook blocks (fail closed).
 */
export async function checkToolCall(
  host: ExtensionHost,
  observers: Iterable<DurableChatLifecycle>,
  threadId: string,
  call: GatedToolCall,
): Promise<ToolCallVerdict> {
  try {
    const outcome = await host.onBeforeToolCall(call);
    if (outcome.blocked) {
      return {
        blocked: true,
        reason: outcome.reason ?? 'blocked by extension',
        ...(outcome.answer !== undefined ? { answer: outcome.answer } : {}),
      };
    }
    const args = outcome.payload.arguments;
    const reason = await askGates(observers, {
      at: 'before_tool',
      threadId,
      tool: call.name,
      arguments: args,
    });
    return reason
      ? { blocked: true, reason }
      : { blocked: false, arguments: args, rewritten: outcome.applied.length > 0 };
  } catch (err) {
    if (err instanceof ExtensionHookError) {
      return { blocked: true, reason: `required extension "${err.pluginId}" failed` };
    }
    throw err;
  }
}
