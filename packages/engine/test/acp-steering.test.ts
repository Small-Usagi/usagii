import { describe, expect, test } from 'bun:test';
import { AcpSteering, addUsage } from '../src/adapters/acp/steering';
import type { UsageReport } from '../src/adapters/contract';

describe('steering an ACP harness', () => {
  test('a message stays with its owner when the connection ended before it could go out', async () => {
    const notes = ['use bun'];
    const steering = new AcpSteering(() => undefined);
    await steering.run(async () => {
      expect(steering.steer(() => notes.shift() ?? null)).toBe(true);
    });
    const closed = new Error('closed');
    expect(() => steering.next(closed)).toThrow(closed);
    expect(notes).toEqual(['use bun']);
    expect(steering.next()).toEndWith('use bun');
    expect(steering.next(closed)).toBeNull();
  });

  test('adds up the usage of its prompts', () => {
    const none: UsageReport = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
    const a: UsageReport = { inputTokens: 1, outputTokens: 2, provenance: 'reported' };
    const b: UsageReport = { ...a, cacheReadTokens: 4 };
    expect(addUsage(a, b)).toEqual({
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 4,
      contextTokens: 1,
      provenance: 'reported',
    });
    expect(addUsage(a, none)).toBe(a);
    expect(addUsage(none, a)).toBe(a);
  });
});
