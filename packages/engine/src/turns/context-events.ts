import {
  AGENT_EVENT_VERSION,
  type ContextTokenBreakdown,
  type ContextUsage,
  type HandoffRecord,
} from '@usagii/shared';
import type { TokenCounter } from '../context/tokenizer';

/** The part of the database worker these events need. */
interface AcpEventWriter {
  acpOp<T>(method: string, input: unknown): Promise<T>;
}

/** A prompt message as the turn builds it: pinned ones are references and checkpoints. */
interface ContextMessage {
  readonly content: string;
  readonly pinned?: boolean;
}

const CHECKPOINT_OPEN = '<context_checkpoint>';

/** A handoff event's own arguments: the turn, the record, its token split and any overflow. */
export type ContextHandoffArgs = [
  turnId: string,
  handoff: HandoffRecord,
  tokens: ContextTokenBreakdown,
  overflowTokens?: number,
];

/** Records which handoff strategy a turn used and what its prompt held, by category. */
export async function appendContextHandoffEvent(
  worker: AcpEventWriter,
  principalId: string,
  ...[turnId, handoff, tokens, overflowTokens]: ContextHandoffArgs
): Promise<void> {
  const id = `handoff:${handoff.id}`;
  await worker.acpOp('appendAcpEvent', {
    principalId,
    threadId: handoff.threadId,
    turnId,
    presetId: 'builder',
    kind: 'handoff_event',
    eventId: id,
    idempotencyKey: id,
    payload: {
      v: AGENT_EVENT_VERSION,
      kind: 'context_handoff',
      turnId,
      handoff,
      tokens,
      ...(overflowTokens ? { overflowTokens } : {}),
    },
  });
}

/**
 * Splits a turn's measured input into the composer's four categories. Files are the pinned
 * references (`@file`, `@symbol`, pins) other than the compaction checkpoint, which counts as
 * messages because it stands in for the earlier turns.
 */
export function measureContextUsage(input: {
  readonly counter: TokenCounter;
  readonly family: string;
  readonly context: readonly ContextMessage[];
  /** Messages, pins, replay prefix and the new prompt, as the engine already counted them. */
  readonly inputTokens: number;
  readonly systemTokens: number;
  readonly toolTokens: number;
  readonly contextWindow?: number | undefined;
}): ContextUsage {
  const files = input.context
    .filter((message) => message.pinned && !message.content.startsWith(CHECKPOINT_OPEN))
    .reduce(
      (sum, message) => sum + 4 + input.counter.countTokens(message.content, input.family),
      0,
    );
  const filesTokens = Math.min(files, input.inputTokens);
  return {
    system: Math.max(0, input.systemTokens),
    tools: Math.max(0, input.toolTokens),
    files: filesTokens,
    messages: Math.max(0, input.inputTokens - filesTokens),
    ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
    estimated: true,
  };
}

/**
 * Rescales the local counts so they add up to the provider's reported input total, keeping each
 * category's share. The provider only reports one total, so the split stays the engine's own.
 */
export function reconcileContextUsage(
  usage: ContextUsage,
  providerInputTokens: number,
): ContextUsage {
  const local = usage.system + usage.tools + usage.files + usage.messages;
  if (!(providerInputTokens > 0) || local <= 0) return usage;
  const total = Math.round(providerInputTokens);
  const scale = total / local;
  const system = Math.min(total, Math.round(usage.system * scale));
  const tools = Math.min(total - system, Math.round(usage.tools * scale));
  const files = Math.min(total - system - tools, Math.round(usage.files * scale));
  return {
    ...usage,
    system,
    tools,
    files,
    messages: total - system - tools - files,
    estimated: false,
  };
}

/** Records a turn's context usage; the reconciled row replaces the estimate in the app. */
export async function appendContextUsageEvent(
  worker: AcpEventWriter,
  principalId: string,
  threadId: string,
  turnId: string,
  usage: ContextUsage,
): Promise<void> {
  const id = `context_usage:${turnId}:${usage.estimated ? 'estimate' : 'reported'}`;
  await worker.acpOp('appendAcpEvent', {
    principalId,
    threadId,
    turnId,
    presetId: 'builder',
    kind: 'context_usage',
    eventId: id,
    idempotencyKey: id,
    payload: { v: AGENT_EVENT_VERSION, kind: 'context_usage', turnId, usage },
  });
}

/**
 * One turn's usage rows: `measure` records the engine's estimate as the prompt is built, and
 * `reconcile` records it again rescaled to the provider's reported input total. Write failures are
 * dropped, since the ring only falls back to an older count.
 */
export function createContextUsageRecorder(
  worker: AcpEventWriter,
  principalId: string,
  threadId: string,
  turnId: string,
): {
  measure: (input: Parameters<typeof measureContextUsage>[0]) => void;
  reconcile: (providerInputTokens: number) => void;
} {
  let measured: ContextUsage | undefined;
  const write = (usage: ContextUsage): void => {
    void appendContextUsageEvent(worker, principalId, threadId, turnId, usage).catch(
      () => undefined,
    );
  };
  return {
    measure: (input) => {
      measured = measureContextUsage(input);
      write(measured);
    },
    reconcile: (providerInputTokens) => {
      if (measured && providerInputTokens > 0)
        write(reconcileContextUsage(measured, providerInputTokens));
    },
  };
}
