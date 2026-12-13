import './setup-dom';
import { describe, expect, test } from 'bun:test';
import type { QueuedFollowUpItem } from '@usagii/shared';
import { createNoopChatIpc } from '../src/AppShell';
import { createChatSession } from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';
import { createOrderedDraft, insertForgeRefAt, toPlainPrompt } from '../src/lib/ordered-draft';

const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const item = (id: string, prompt: string): QueuedFollowUpItem => ({
  id,
  threadId: THREAD,
  prompt,
  mode: 'queue',
  status: 'queued',
  createdAt: 1,
});

describe('chat-session queue state', () => {
  test('an older queue.list reply never overwrites a newer queue.updated push', async () => {
    let push!: (payload: PayloadOf<'queue.updated'>) => void;
    let resolveList!: (payload: PayloadOf<'queue.items'>) => void;
    const session = createChatSession({
      ...createNoopChatIpc(),
      listQueue: () =>
        new Promise<PayloadOf<'queue.items'>>((resolve) => {
          resolveList = resolve;
        }),
      subscribeQueue: (listener) => {
        push = listener;
        return () => undefined;
      },
    });
    try {
      const listing = session.listQueue(THREAD);
      // The push lands while the list request is in flight…
      push({ threadId: THREAD, items: [item('q-1', 'newer'), item('q-2', 'also newer')] });
      // …then the stale reply arrives.
      resolveList({ threadId: THREAD, items: [] });
      const listed = await listing;
      expect(listed.map((i) => i.id)).toEqual(['q-1', 'q-2']);
    } finally {
      session.dispose();
    }
  });

  test('cancel/promote report the engine changed flag', async () => {
    const session = createChatSession({
      ...createNoopChatIpc(),
      cancelQueued: async (threadId) => ({ threadId, items: [], changed: false }),
      promoteQueued: async (threadId) => ({ threadId, items: [], changed: true }),
    });
    try {
      // No active thread: nothing to act on.
      expect(await session.cancelQueued('q-1')).toBe(false);
      const tid = await session.createAndOpenThread('Queue thread');
      expect(tid).toBeTruthy();
      // Item already dispatched → engine says changed:false → caller must not draft it.
      expect(await session.cancelQueued('q-1')).toBe(false);
      expect(await session.promoteQueued('q-1')).toBe(true);
    } finally {
      session.dispose();
    }
  });

  test('a mid-stream send that became a fresh turn (turn ended first) hydrates the thread', async () => {
    let opens = 0;
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      sendTurn: async (input) => ({
        threadId: input.threadId,
        turnId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        firstSeq: '5',
        lastSeq: '5',
      }),
      openThread: async (...args) => {
        opens += 1;
        return noop.openThread(...args);
      },
    });
    try {
      await session.createAndOpenThread('Race thread');
      const before = opens;
      expect(await session.sendMidStream('queue', 'follow up')).toBe(true);
      expect(opens).toBeGreaterThan(before);
    } finally {
      session.dispose();
    }
  });

  test('older engines without the changed flag count as changed; explicit thread wins', async () => {
    const seen: string[] = [];
    const session = createChatSession({
      ...createNoopChatIpc(),
      promoteQueued: async (threadId) => {
        seen.push(threadId);
        return { threadId, items: [] };
      },
    });
    try {
      expect(await session.promoteQueued('q-1', THREAD)).toBe(true);
      expect(seen).toEqual([THREAD]);
    } finally {
      session.dispose();
    }
  });
});

describe('chat-session drafts across a blank-session send', () => {
  test('a first-message send leaves text typed into a newer blank session alone', async () => {
    let resolveCreate!: (value: { threadId: string }) => void;
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      createThread: () =>
        new Promise((resolve) => {
          resolveCreate = (value) =>
            resolve(value as Awaited<ReturnType<typeof noop.createThread>>);
        }),
    });
    try {
      session.updateCurrentDraft(() => createOrderedDraft('first message'));
      const sending = session.sendCurrentDraft();
      // While the first send waits for its thread, the person opens a new blank session and types.
      session.startNewSession();
      session.updateCurrentDraft(() => createOrderedDraft('second draft'));
      resolveCreate({ threadId: THREAD });
      await sending;
      session.startNewSession();
      expect(toPlainPrompt(session.currentDraft())).toBe('second draft');
    } finally {
      session.dispose();
    }
  });
});

describe('chat-session attached sessions', () => {
  test('an attached session reaches the model as its transcript', async () => {
    const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OTHER_TURN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const otherRow = (seq: string, kind: string, payload: Record<string, unknown>) => ({
      seq,
      turnId: OTHER_TURN,
      kind,
      presetId: 'builder' as const,
      presetVersion: 1,
      createdAt: Number(seq),
      payloadJson: JSON.stringify(payload),
    });
    const sent: string[] = [];
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      openThread: async (threadId, afterSeq, limit) =>
        threadId === OTHER
          ? {
              threadId,
              title: 'Pricing chat',
              archived: false,
              pinned: false,
              rows: [
                otherRow('1', 'turn.started', { prompt: 'What does the pro plan cost?' }),
                otherRow('2', 'text.range', { startByte: 0, text: 'It is 12 a month.' }),
              ],
              nextAfterSeq: null,
            }
          : noop.openThread(threadId, afterSeq, limit),
      sendTurn: async (input) => {
        sent.push(input.prompt);
        return noop.sendTurn(input);
      },
    });
    try {
      session.updateCurrentDraft(() =>
        insertForgeRefAt(createOrderedDraft('Summarise this: '), {
          refId: `session:${OTHER}`,
          label: 'Pricing chat',
          kindTag: 'session',
        }),
      );
      expect(await session.sendCurrentDraft()).not.toBe('rejected');
      expect(sent).toHaveLength(1);
      expect(sent[0]).toStartWith('Summarise this:');
      expect(sent[0]).toContain('Context from the attached session "Pricing chat"');
      expect(sent[0]).toContain('User: What does the pro plan cost?');
      expect(sent[0]).toContain('Assistant: It is 12 a month.');
    } finally {
      session.dispose();
    }
  });
});
