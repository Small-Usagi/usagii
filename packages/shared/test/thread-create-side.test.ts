import { describe, expect, test } from 'bun:test';
import { decodeMessage, PROTOCOL_VERSION } from '../src/index';

const frame = (payload: Record<string, unknown>) =>
  JSON.stringify({
    v: PROTOCOL_VERSION,
    id: 'ui-req-test-1',
    type: 'thread.create',
    payload,
  });

describe('thread.create side kind', () => {
  test('accepts a plain session and a side thread with or without a parent', () => {
    expect(decodeMessage(frame({ title: 'Session' })).payload).toEqual({ title: 'Session' });
    expect(decodeMessage(frame({ title: 'Side chat', kind: 'side' })).payload).toEqual({
      title: 'Side chat',
      kind: 'side',
    });
    const parentThreadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(
      decodeMessage(frame({ title: 'Side chat', kind: 'side', parentThreadId })).payload,
    ).toEqual({ title: 'Side chat', kind: 'side', parentThreadId });
  });

  test('rejects any other kind, a non-uuid parent and unknown keys', () => {
    for (const payload of [
      { title: 'x', kind: 'session' },
      { title: 'x', kind: 'side', parentThreadId: 'nope' },
      { title: 'x', extra: true },
    ]) {
      expect(() => decodeMessage(frame(payload))).toThrow();
    }
  });
});
