import type { AdapterContract } from '../adapters/contract';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { TurnQueueController } from './turn-queue';

interface SteerNote {
  readonly id: string;
  readonly prompt: string;
}

interface SteeredTurn {
  readonly queue: Pick<TurnQueueController, 'atToolBoundary' | 'canInject' | 'items'>;
  readonly threadId: string;
  readonly turnId: string;
  /** Saves the user's notes in the turn, at the point where the harness got them. */
  readonly record: (notes: readonly SteerNote[]) => void;
}

/** Takes the user's steer notes for a harness that is ready for them, and shows them in the turn. */
export function takeSteer(turn: SteeredTurn, toolCallId?: string): string | null {
  const { queue, threadId, turnId } = turn;
  // Read before they are taken: these are the user's own words, without what hooks added.
  const notes = queue.items(threadId).filter((item) => item.mode === 'steer');
  const text = queue.atToolBoundary(threadId, { turnId, ...(toolCallId ? { toolCallId } : {}) });
  if (text) turn.record(notes.map(({ id, prompt }) => ({ id, prompt })));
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

interface SteerLogTurn {
  readonly threadId: string;
  readonly turnId: string;
  readonly presetId: string;
  readonly thoughtChunks: readonly Uint8Array[];
  readonly thoughtTotalBytes: number;
  committedSeq: string | null;
}

/**
 * @primitive createSteerLog
 * @invariants
 * - Each note the harness took is one `turn.steer` event, saved after the thinking before it and before
 *   the thinking after it, so the chat can draw it where it arrived.
 * - A note whose write failed stays in front and is written again under the same key.
 * - The caller saves waiting notes (`waiting`) before it saves the turn's next event.
 * @consumers `DurableChatService`
 */
export function createSteerLog(
  worker: Pick<SqliteWorkerClient, 'acpOp'>,
  principalId: string,
  queue: SteeredTurn['queue'],
  turn: SteerLogTurn,
) {
  const notes: (SteerNote & { chunks: number; bytes: number; number: number })[] = [];
  let count = 0;
  const { threadId, turnId, presetId } = turn;
  return {
    queue,
    threadId,
    turnId,
    record: (taken: readonly SteerNote[]): void => {
      for (const note of taken) {
        count += 1;
        const at = { chunks: turn.thoughtChunks.length, bytes: turn.thoughtTotalBytes };
        notes.push({ ...note, ...at, number: count });
      }
    },
    waiting: (): boolean => notes.length > 0,
    /** Saves the turn's new thinking and its notes, in order. */
    write: async (
      writeThoughts: (chunks: readonly Uint8Array[], totalBytes: number) => Promise<void>,
    ): Promise<void> => {
      for (let note = notes[0]; note; note = notes[0]) {
        await writeThoughts(turn.thoughtChunks.slice(0, note.chunks), note.bytes);
        const key = `st:${turnId.slice(0, 32)}:${note.number}`;
        const saved = await worker.acpOp<{ seq: string }>('appendAcpEvent', {
          principalId,
          threadId,
          turnId,
          presetId,
          kind: 'turn.steer',
          eventId: `ev-${key}`,
          idempotencyKey: key,
          payload: { itemId: note.id, prompt: note.prompt },
        });
        turn.committedSeq = saved.seq;
        notes.shift();
      }
      await writeThoughts(turn.thoughtChunks, turn.thoughtTotalBytes);
    },
  };
}
