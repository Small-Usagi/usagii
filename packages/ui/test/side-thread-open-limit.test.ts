import './setup-dom';
import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  PROTOCOL_VERSION,
  THREAD_OPEN_MAX_LIMIT,
} from '@usagii/shared';
import type { ChatSessionIpc } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';
import { createSideThreadStore } from '../src/lib/side-thread';
import { ROW_PAGE_LIMIT } from '../src/lib/side-thread-rows';

const TID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

/**
 * Regression for "Chat error (malformed)": the side thread paged `thread.open` with `limit: 64`
 * while the wire capped it at 16, so the real codec rejected every open. This IPC runs each
 * `openThread` call through the real `encodeMessage` / `decodeMessage`, like the engine pipe does.
 */
function createWireCheckedIpc(): { ipc: ChatSessionIpc; limits: number[] } {
  const limits: number[] = [];
  const ipc: ChatSessionIpc = {
    ...createNoopChatIpc(),
    async createThread() {
      return { threadId: TID, turnId: null, firstSeq: '0', lastSeq: '0' };
    },
    async openThread(threadId, afterSeq, limit, peek) {
      const wire = encodeMessage({
        v: PROTOCOL_VERSION,
        id: `open-${limits.length}`,
        type: 'thread.open',
        payload: {
          threadId,
          afterSeq: afterSeq ?? null,
          // A missing limit encodes as 0, which the codec rejects like an oversized one.
          limit: limit ?? 0,
          ...(peek !== undefined ? { peek } : {}),
        },
      });
      const decoded = decodeMessage(wire);
      if (decoded.type !== 'thread.open') throw new Error('not a thread.open frame');
      limits.push(decoded.payload.limit);
      return {
        threadId,
        title: 'Side chat',
        archived: false,
        pinned: false,
        rows: [],
        nextAfterSeq: null,
      };
    },
  };
  return { ipc, limits };
}

describe('side thread thread.open page size', () => {
  test('pages with the wire maximum', () => {
    expect(ROW_PAGE_LIMIT).toBe(THREAD_OPEN_MAX_LIMIT);
    expect(THREAD_OPEN_MAX_LIMIT).toBe(256);
  });

  test('the real codec rejects a limit above the wire maximum', () => {
    expect(() =>
      encodeMessage({
        v: PROTOCOL_VERSION,
        id: 'too-big',
        type: 'thread.open',
        payload: { threadId: TID, afterSeq: null, limit: THREAD_OPEN_MAX_LIMIT + 1 },
      }),
    ).toThrow();
  });

  test('open and adoptThread send a thread.open the real codec accepts', async () => {
    const { ipc, limits } = createWireCheckedIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    try {
      expect(await store.open('Side chat')).toBe(TID);
      expect(store.errorCode()).toBeNull();
      await store.adoptThread?.(TID);
      expect(store.errorCode()).toBeNull();
      expect(limits.length).toBeGreaterThanOrEqual(2);
      for (const limit of limits) {
        expect(limit).toBeGreaterThanOrEqual(1);
        expect(limit).toBeLessThanOrEqual(THREAD_OPEN_MAX_LIMIT);
      }
    } finally {
      store.dispose();
    }
  });
});
