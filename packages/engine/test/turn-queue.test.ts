import { describe, expect, test } from 'bun:test';
import {
  MAX_PENDING_PER_THREAD,
  type QueuedTurnInput,
  TurnQueue,
} from '../src/orchestrator/turn-queue';

const item = (id: string, mode: 'queue' | 'steer' = 'queue'): QueuedTurnInput => ({
  id,
  threadId: 't',
  prompt: id,
  mode,
  createdAt: 1,
});

describe('TurnQueue mid-stream steering vs. queued follow-ups', () => {
  test('drains steer notes FIFO at tool-call boundary without disturbing queued follow-ups', () => {
    const queue = new TurnQueue();
    const threadId = '11111111-1111-4111-8111-111111111111';

    expect(
      queue.enqueue({
        id: 'm1',
        threadId,
        prompt: 'Keep tests green',
        mode: 'steer',
        createdAt: 1,
      }),
    ).toEqual({ accepted: true, position: 0, mode: 'steer' });
    expect(
      queue.enqueue({
        id: 'm2',
        threadId,
        prompt: 'Then update docs',
        mode: 'queue',
        createdAt: 2,
      }),
    ).toEqual({ accepted: true, position: 0, mode: 'queue' });
    expect(
      queue.enqueue({
        id: 'm3',
        threadId,
        prompt: 'Skip formatting unrelated files',
        mode: 'steer',
        createdAt: 3,
      }),
    ).toEqual({ accepted: true, position: 1, mode: 'steer' });

    expect(queue.hasSteerNotes(threadId)).toBe(true);
    const drained = queue.drainSteerNotes(threadId);
    expect(drained.map((n) => n.id)).toEqual(['m1', 'm3']);
    expect(queue.hasSteerNotes(threadId)).toBe(false);
    expect(queue.formatSteerBoundaryInjection(drained)).toBe(
      '[Mid-stream steer 1]: Keep tests green\n[Mid-stream steer 2]: Skip formatting unrelated files',
    );

    // Queued follow-up remains intact until active turn completes.
    expect(queue.list(threadId).queue.map((q) => q.id)).toEqual(['m2']);
    expect(queue.shiftQueuedTurn(threadId)?.id).toBe('m2');
    expect(queue.shiftQueuedTurn(threadId)).toBeUndefined();
  });

  test('enforces bounded per-thread cap and clear()', () => {
    const queue = new TurnQueue();
    const threadId = '22222222-2222-4222-8222-222222222222';
    for (let i = 0; i < MAX_PENDING_PER_THREAD; i += 1) {
      expect(
        queue.enqueue({
          id: `item-${i}`,
          threadId,
          prompt: `msg ${i}`,
          mode: i % 2 === 0 ? 'steer' : 'queue',
          createdAt: i,
        }).accepted,
      ).toBe(true);
    }
    expect(
      queue.enqueue({
        id: 'overflow',
        threadId,
        prompt: 'too many',
        mode: 'queue',
        createdAt: 999,
      }),
    ).toEqual({ accepted: false, position: -1, mode: 'queue' });

    queue.clear(threadId);
    expect(queue.list(threadId)).toEqual({ steer: [], queue: [] });
  });

  test('supports promoteToSteer() and cancel() on buffered items', () => {
    const queue = new TurnQueue();
    const threadId = '33333333-3333-4333-8333-333333333333';

    queue.enqueue({
      id: 'q1',
      threadId,
      prompt: 'First follow-up',
      mode: 'queue',
      createdAt: 1,
    });
    queue.enqueue({
      id: 'q2',
      threadId,
      prompt: 'Second follow-up',
      mode: 'queue',
      createdAt: 2,
    });

    expect(queue.promoteToSteer(threadId, 'q1')).toBe(true);
    expect(queue.promoteToSteer(threadId, 'missing')).toBe(false);
    expect(queue.list(threadId).steer.map((i) => i.id)).toEqual(['q1']);
    expect(queue.list(threadId).queue.map((i) => i.id)).toEqual(['q2']);

    expect(queue.cancel(threadId, 'q2')).toBe(true);
    expect(queue.cancel(threadId, 'q2')).toBe(false);
    expect(queue.list(threadId).queue).toEqual([]);
  });
});

describe('TurnQueue: a repeated id never replaces an active reservation', () => {
  test('restore skips an id that is in flight, so it cannot be shifted a second time', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');

    // A durable replay of the same id while its first delivery is still in flight.
    queue.restore([item('a')]);
    expect(queue.list('t').queue).toEqual([]);
    expect(queue.shiftQueuedTurn('t')).toBeUndefined();

    // The first delivery still holds its own reservation and can return on thread_busy.
    expect(queue.unshiftQueuedTurn(first)).toBe(true);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a']);
  });

  test('restore skips an id buffered as a steer note', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('s', 'steer'));
    queue.restore([item('s')]);
    expect(queue.list('t')).toEqual({ steer: [item('s', 'steer')], queue: [] });
  });

  test('a replayed enqueue of a buffered or in-flight id reuses the acceptance and adds no slot', () => {
    const queue = new TurnQueue();
    expect(queue.enqueue(item('a')).accepted).toBe(true);
    expect(queue.enqueue(item('a'))).toMatchObject({ accepted: true, position: 0 });
    expect(queue.list('t').queue).toHaveLength(1);
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    expect(queue.enqueue(item('a'))).toEqual({ accepted: true, position: 0, mode: 'queue' });
    expect(queue.list('t').queue).toEqual([]);
    // Settling by the delivery releases exactly one slot; a second settle finds none.
    expect(queue.settleQueuedTurn('t', first)).toBe(true);
    expect(queue.settleQueuedTurn('t', first)).toBe(false);
  });

  test('a steer replay of an in-flight id reports the retained queue delivery', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    expect(queue.enqueue(item('a', 'steer'))).toEqual({
      accepted: true,
      position: 0,
      mode: 'queue',
    });
    expect(queue.hasSteerNotes('t')).toBe(false);
  });

  test('every in-flight delivery counts against the cap until it settles', () => {
    const queue = new TurnQueue();
    for (let i = 0; i < MAX_PENDING_PER_THREAD; i += 1) {
      expect(queue.enqueue(item(`q${i}`)).accepted).toBe(true);
    }
    const shifted: QueuedTurnInput[] = [];
    for (let i = 0; i < 2; i += 1) {
      const s = queue.shiftQueuedTurn('t');
      if (!s) throw new Error('expected an item');
      shifted.push(s);
    }
    expect(queue.enqueue(item('over')).accepted).toBe(false);
    queue.restore([item('restored')]);
    expect(queue.list('t').queue.some((q) => q.id === 'restored')).toBe(false);

    expect(queue.settleQueuedTurn('t', shifted[0] as QueuedTurnInput)).toBe(true);
    expect(queue.enqueue(item('over')).accepted).toBe(true);
    // The other delivery still holds its own slot and can be requeued.
    expect(queue.unshiftQueuedTurn(shifted[1] as QueuedTurnInput)).toBe(true);
    expect(queue.list('t').queue[0]?.id).toBe('q1');
  });

  test('TurnQueue drops a late requeue whose reservation a clear (or a newer dispatch) took', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    queue.clear('t');
    expect(queue.unshiftQueuedTurn(first)).toBe(false);
    expect(queue.list('t').queue).toEqual([]);

    // Same id re-queued and shifted again: the old dispatch's callbacks cannot touch the new slot.
    queue.enqueue(item('a'));
    const second = queue.shiftQueuedTurn('t');
    if (!second) throw new Error('expected an item');
    expect(queue.settleQueuedTurn('t', first)).toBe(false);
    expect(queue.unshiftQueuedTurn(first)).toBe(false);
    expect(queue.unshiftQueuedTurn(second)).toBe(true);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a']);
  });

  test('TurnQueue.unshiftQueuedTurn restores an item at the front; its durable row is never dropped', () => {
    const puts: string[] = [];
    const deletes: string[] = [];
    const queue = new TurnQueue({
      put: (entry) => puts.push(entry.id),
      delete: (id) => deletes.push(id),
      clear: () => undefined,
    });
    queue.enqueue(item('a'));
    queue.enqueue({ ...item('b'), createdAt: 2 });
    const shifted = queue.shiftQueuedTurn('t');
    if (!shifted) throw new Error('expected an item');
    queue.unshiftQueuedTurn(shifted);
    queue.unshiftQueuedTurn(shifted);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a', 'b']);
    expect(puts).toEqual(['a', 'b']);
    expect(deletes).toEqual([]);
    const again = queue.shiftQueuedTurn('t');
    if (!again) throw new Error('expected an item');
    queue.settleQueuedTurn('t', again);
    expect(deletes).toEqual(['a']);
  });
});

describe('TurnQueue: an in-flight replay reuses the original acceptance', () => {
  test('a steer replay of an in-flight queued id reports the retained delivery mode', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    expect(queue.shiftQueuedTurn('t')?.id).toBe('a');
    const replay = queue.enqueue(item('a', 'steer'));
    expect(replay).toEqual({ accepted: true, position: 0, mode: 'queue' });
    // No steer note was added for the replay.
    expect(queue.list('t').steer).toEqual([]);
    expect(queue.hasSteerNotes('t')).toBe(false);
  });
});
