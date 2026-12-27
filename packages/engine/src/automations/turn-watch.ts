import { PROTOCOL_VERSION } from '@usagii/shared';
import type { AutomationExecutorDeps, ExecutionInput } from './automation-executor';
import { CANCELLED, type ExecutionResult, failed } from './outcome';

/** An automatic follow-up, such as a fix after failed checks, starts right after a turn and is part of the run. */
const SETTLE_MS = 400;
/** A prompt that left the queue and still has no turn was refused, for example by a hook. */
const START_WAIT_MS = 60_000;

interface Watched extends Pick<ExecutionInput, 'signal' | 'onWaiting'> {
  readonly threadId: string;
  /** The session was there before, so its other turns are not part of the run. */
  readonly existing: boolean;
  /** Of the `thread.send`, which is also the prompt's id in the queue. */
  readonly commandId: string;
  readonly settleMs: number | undefined;
}

/**
 * Follows one prompt from before it is sent to the end of its turn, also through the queue of a busy session. Only
 * that turn is ever stopped: a prompt that still waits is taken off the queue instead.
 */
export function watchTurn(
  chat: AutomationExecutorDeps['chat'],
  { threadId, existing, commandId, signal, onWaiting, settleMs = SETTLE_MS }: Watched,
): { readonly done: Promise<ExecutionResult>; stop(): void } {
  const { promise, resolve } = Promise.withResolvers<ExecutionResult>();
  let turnId: string | undefined;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Set<string>();

  const cancel = (): void => {
    if (!signal.aborted) return;
    if (!turnId) {
      if (queued) chat.cancelQueuedTurn(threadId, commandId);
      // One that isn't queued is about to start, and is stopped then.
      if (queued || existing) resolve(CANCELLED);
      return;
    }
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

  const stopQueue = existing
    ? chat.subscribeQueueEvents((event) => {
        if (event.kind === 'turn_steered' && event.threadId === threadId) {
          // The user moved it into the turn that runs now.
          if (event.itemIds.includes(commandId)) turnId = event.turnId;
          return;
        }
        if (event.kind !== 'turn_queued_updated' || event.threadId !== threadId) return;
        const waits = event.items.some(({ id }) => id === commandId);
        if (waits) {
          clearTimeout(timer);
          queued = true;
          turnId = undefined;
          return;
        }
        if (!queued) return;
        queued = false;
        if (turnId) return;
        if (event.reason !== 'dispatched') {
          resolve(CANCELLED);
          return;
        }
        timer = setTimeout(() => {
          if (!turnId) resolve(failed('not_started'));
        }, START_WAIT_MS);
      })
    : undefined;

  const unobserve = chat.observeLifecycle({
    onTurnStarted(thread, turn) {
      if (thread !== threadId || queued || (existing && turnId !== undefined)) return;
      clearTimeout(timer);
      turnId = turn;
      cancel();
    },
    onTurnFinished(thread, finishedTurn, _status, reason) {
      // Without `turnId` it is a turn this prompt waits for.
      if (thread !== threadId || !turnId || (existing && finishedTurn !== turnId)) return;
      clearTimeout(timer);
      const finish = (): void => {
        // In an existing session the next turn is the user's.
        if (!existing && chat.isTurnActive(threadId)) return;
        if (reason === 'completed') resolve({ status: 'succeeded', reason: null, output: null });
        else if (reason === 'requested') resolve(CANCELLED);
        else resolve(failed(reason));
      };
      if (existing) {
        finish();
        return;
      }
      timer = setTimeout(finish, settleMs);
    },
    onApprovalPending(thread, requestId) {
      if (thread === threadId && turnId && pending.add(requestId).size === 1) onWaiting(true);
    },
    onApprovalSettled(thread, requestId) {
      if (thread === threadId && pending.delete(requestId) && pending.size === 0) onWaiting(false);
    },
  });
  signal.addEventListener('abort', cancel, { once: true });
  return {
    done: promise,
    stop() {
      stopQueue?.();
      unobserve();
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    },
  };
}
