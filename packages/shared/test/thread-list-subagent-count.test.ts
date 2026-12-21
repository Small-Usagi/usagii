import { describe, expect, test } from 'bun:test';
import { decodeMessage, PROTOCOL_VERSION } from '../src/index';

const item = (extra: Record<string, unknown>) => ({
  threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Session',
  archived: false,
  pinned: false,
  updatedAt: 1,
  activeTurnId: null,
  ...extra,
});

const frame = (extra: Record<string, unknown>) =>
  JSON.stringify({
    v: PROTOCOL_VERSION,
    id: 'eng-1',
    type: 'thread.list.result',
    payload: { items: [item(extra)], nextCursor: null },
  });

describe('thread.list.result subagentCount', () => {
  test('is optional and a positive integer', () => {
    expect(decodeMessage(frame({})).payload).toEqual({ items: [item({})], nextCursor: null });
    expect(decodeMessage(frame({ subagentCount: 3 })).payload).toEqual({
      items: [item({ subagentCount: 3 })],
      nextCursor: null,
    });
    for (const subagentCount of [0, -1, 1.5, '2']) {
      expect(() => decodeMessage(frame({ subagentCount }))).toThrow();
    }
  });
});
