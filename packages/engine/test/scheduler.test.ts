import { describe, expect, test } from 'bun:test';
import { type DisplayBatch, DisplayBatchScheduler } from '../src/stream/scheduler';

describe('DisplayBatchScheduler (Pillar 1 low-GC 16ms batching)', () => {
  test('coincides multi-stream deltas, uses single-chunk fast path, and skips idle flushes', () => {
    const batches: DisplayBatch[] = [];
    const sched = new DisplayBatchScheduler({
      intervalMs: 16,
      maxQueueBytes: 4096,
      onBatch: (b) => batches.push(b),
    });

    // Idle flush should emit nothing.
    sched.flush();
    expect(batches).toHaveLength(0);

    // Single chunk on s1, multiple chunks on s2.
    sched.push('s1', 'hello');
    sched.push('s2', 'foo');
    sched.push('s2', 'bar');
    sched.flush();

    expect(batches).toHaveLength(1);
    expect(batches[0]?.batch).toBe(1);
    expect(batches[0]?.deltas).toEqual([
      { streamId: 's1', byteStart: 0, text: 'hello' },
      { streamId: 's2', byteStart: 0, text: 'foobar' },
    ]);

    // Subsequent idle flush emits nothing; next push advances byteStart accurately.
    sched.flush();
    expect(batches).toHaveLength(1);

    sched.push('s1', '!');
    sched.flush();
    expect(batches).toHaveLength(2);
    expect(batches[1]?.deltas).toEqual([{ streamId: 's1', byteStart: 5, text: '!' }]);
    sched.stop();
  });

  test('triggers onHighWater and resets pending buffer when maxQueueBytes is exceeded', () => {
    const highWater: string[] = [];
    const batches: DisplayBatch[] = [];
    const sched = new DisplayBatchScheduler({
      intervalMs: 16,
      maxQueueBytes: 8,
      onBatch: (b) => batches.push(b),
      onHighWater: (id) => highWater.push(id),
    });

    sched.push('s1', '12345');
    expect(sched.queuedBytes('s1')).toBe(5);
    sched.push('s1', '6789'); // exceeds 8 bytes -> drops pending
    expect(highWater).toEqual(['s1']);
    expect(sched.queuedBytes('s1')).toBe(0);
    sched.flush();
    expect(batches).toHaveLength(0);
    sched.stop();
  });
});
