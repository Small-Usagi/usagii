import type { AdapterContract } from '../adapters/contract';
import type { TurnQueueController } from './turn-queue';

/** The part of the database worker this needs. */
interface AcpEventWriter {
  acpOp<T>(method: string, input: unknown): Promise<T>;
}

/**
 * After a step of the turn: hands the harness the user's steer notes, and records them in the chat
 * once it takes them. Notes it doesn't take stay in the queue.
 */
export function steerAfterStep(input: {
  readonly adapter: AdapterContract;
  readonly queue: TurnQueueController;
  readonly worker: AcpEventWriter;
  readonly turn: {
    readonly principalId: string;
    readonly threadId: string;
    readonly turnId: string;
    readonly presetId: string;
  };
  readonly step: {
    readonly sessionId: string;
    readonly toolCallId: string;
    readonly ordinal: number;
  };
}): void {
  const { adapter, queue, turn, step } = input;
  const { threadId, turnId } = turn;
  if (!adapter.steer || !queue.canInject(threadId)) return;
  adapter.steer(() => {
    const text = queue.atToolBoundary(threadId, { turnId, toolCallId: step.toolCallId });
    if (!text) return null;
    const key = `steer:${turnId.slice(0, 16)}:${step.toolCallId.slice(0, 24)}:${step.ordinal}`;
    const event = {
      ...turn,
      kind: 'thought.delta',
      eventId: `ev-${key}`,
      idempotencyKey: key,
      payload: { sessionId: step.sessionId, text: `\n${text}\n` },
    };
    void input.worker.acpOp('appendAcpEvent', event).catch(() => undefined);
    return text;
  });
}
