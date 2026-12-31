import type { AdapterContract } from '../adapters/contract';
import type { TurnQueueController } from './turn-queue';

interface SteeredTurn {
  readonly queue: TurnQueueController;
  readonly threadId: string;
  readonly turnId: string;
  /** Adds text to the turn's thoughts, where the user sees what the harness was told. */
  readonly record: (text: string) => void;
}

/** Takes the user's steer notes for a harness that is ready for them, and shows them in the turn. */
export function takeSteer(turn: SteeredTurn, toolCallId?: string): string | null {
  const { queue, threadId, turnId } = turn;
  const text = queue.atToolBoundary(threadId, { turnId, ...(toolCallId ? { toolCallId } : {}) });
  if (text) turn.record(`\n${text}\n`);
  return text;
}

/** After a step of the turn: offers the harness the notes. Those it doesn't take stay in the queue. */
export function steerAfterStep(
  adapter: AdapterContract,
  turn: SteeredTurn,
  toolCallId: string,
): void {
  if (turn.queue.canInject(turn.threadId)) adapter.steer?.(() => takeSteer(turn, toolCallId));
}
