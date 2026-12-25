import './setup-dom';
import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_AGENTS,
  newAgent,
  parseUserTurnEnvelope,
  type QueuedFollowUpItem,
} from '@usagii/shared';
import { createNoopChatIpc } from '../src/AppShell';
import {
  createChatSession,
  fitSessionContext,
  withoutSessionContext,
} from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';
import {
  createOrderedDraft,
  insertForgeRefAt,
  insertMentionAt,
  toPlainPrompt,
} from '../src/lib/ordered-draft';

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

describe('chat-session agents', () => {
  test('a new chat starts with the default, keeps its own pick, and the next one starts fresh', async () => {
    const sent: string[] = [];
    const noop = createNoopChatIpc();
    const momo = newAgent('momo', 'Momo');
    let menu = [...BUILTIN_AGENTS, momo];
    const session = createChatSession(
      {
        ...noop,
        sendTurn: async (input) => {
          sent.push(input.presetId);
          return noop.sendTurn(input);
        },
      },
      {
        agents: {
          all: () => [...BUILTIN_AGENTS, momo],
          menu: () => menu,
          start: () => 'reviewer',
        },
      },
    );
    try {
      expect(session.preset()).toBe('reviewer');
      session.setPreset('momo');
      session.updateCurrentDraft(() => createOrderedDraft('hi'));
      await session.sendCurrentDraft();
      expect(sent).toEqual(['momo']);
      expect(session.preset()).toBe('momo');
      // Hidden later: this chat keeps it, also in its menu.
      menu = [...BUILTIN_AGENTS];
      expect(session.preset()).toBe('momo');
      expect(session.agents?.().map((agent) => agent.id)).toContain('momo');
      session.startNewSession();
      expect(session.preset()).toBe('reviewer');
      expect(session.agents?.().map((agent) => agent.id)).not.toContain('momo');
    } finally {
      session.dispose();
    }
  });
});

test('a project inside WSL only offers what its own distro has', async () => {
  const harness = (id: string, availability: 'available' | 'unavailable', inUbuntu: boolean) => ({
    harnessId: id,
    displayName: id,
    availability,
    blocker: availability === 'available' ? null : ('binary_not_found' as const),
    verifiedVersion: null,
    enforceableReadOnly: false,
    isCustom: false,
    supportsModel: false,
    supportsEffort: false,
    customEndpointStyles: [],
    wsl: [
      {
        distro: 'Ubuntu',
        availability: inUbuntu ? ('available' as const) : ('unavailable' as const),
        blocker: inUbuntu ? null : ('binary_not_found' as const),
        verifiedVersion: inUbuntu ? '0.0.21' : null,
      },
    ],
  });
  let distro: string | null = null;
  const session = createChatSession(
    {
      ...createNoopChatIpc(),
      listHarnesses: async () => [
        harness('goose', 'available', false),
        harness('fx', 'unavailable', true),
      ],
    },
    { distro: () => distro },
  );
  const usable = () =>
    session
      .harnesses()
      .filter((entry) => entry.availability === 'available')
      .map((entry) => entry.harnessId);
  try {
    await session.refreshHarnesses();
    expect(usable()).toEqual(['goose']);
    expect(session.selectedHarnessId()).toBe('goose');
    distro = 'ubuntu';
    await session.refreshHarnesses();
    expect(usable()).toEqual(['fx']);
    expect(session.selectedHarnessId()).toBe('fx');
    // Not checked yet: nothing is offered, instead of the Windows copy.
    distro = 'Debian';
    expect(usable()).toEqual([]);
  } finally {
    session.dispose();
  }
});

describe('chat-session drafts across a blank-session send', () => {
  test('the first send titles the thread from visible text and retains its attachment in the prompt', async () => {
    const titles: string[] = [];
    const prompts: string[] = [];
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      createThread: async (title) => {
        titles.push(title);
        return noop.createThread(title);
      },
      sendTurn: async (input) => {
        prompts.push(input.prompt);
        return noop.sendTurn(input);
      },
    });
    try {
      const visible = 'Review the implementation and add regression tests for empty inputs.';
      const typed = `${visible} !fi`;
      const fileRef = '!file:src/input.ts';
      const draft = insertMentionAt(
        createOrderedDraft(typed),
        { partIndex: 0, start: visible.length + 1, end: typed.length },
        { prefix: '!', mentionKind: 'file', ref: fileRef, label: 'src/input.ts' },
      );
      session.updateCurrentDraft(() => draft);

      await session.sendCurrentDraft();

      expect(titles).toEqual([visible.slice(0, 64)]);
      expect(prompts.map(parseUserTurnEnvelope)).toEqual([
        {
          prompt: `${visible} ${fileRef}`,
          refs: [
            {
              slot: 'attached_context',
              ref: fileRef,
              kind: 'file',
              label: 'src/input.ts',
            },
          ],
        },
      ]);
    } finally {
      session.dispose();
    }
  });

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
      // The bubble shows the person's words only.
      expect(withoutSessionContext(sent[0] ?? '')).toBe(
        `Summarise this: [session session:${OTHER}: Pricing chat]`,
      );
    } finally {
      session.dispose();
    }
  });
});

describe('fitSessionContext', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  test('long transcripts share the context budget and keep their newest end', () => {
    const out = fitSessionContext('Compare these', [
      { header: 'A:\n', transcript: `old ${'a'.repeat(40_000)} newest-a` },
      { header: 'B:\n', transcript: `old ${'b'.repeat(40_000)} newest-b` },
    ]);
    expect(bytes(out)).toBeLessThanOrEqual(33_000);
    expect(out).toStartWith('Compare these');
    expect(out).toContain('newest-a');
    expect(out).toContain('newest-b');
  });

  test('multi-byte text is cut on a character boundary', () => {
    const out = fitSessionContext('要約して', [
      { header: 'S:\n', transcript: 'あ'.repeat(20_000) },
    ]);
    expect(bytes(out)).toBeLessThanOrEqual(33_000);
    expect(out).not.toContain('\uFFFD');
    expect(out).toContain('S:\n…あ');
  });

  test('a short transcript is kept whole beside a long one', () => {
    const out = fitSessionContext('Hi', [
      { header: 'Short:\n', transcript: 'User: one line' },
      { header: 'Long:\n', transcript: 'x'.repeat(40_000) },
    ]);
    expect(out).toContain('Short:\nUser: one line');
    expect(bytes(out)).toBeLessThanOrEqual(33_000);
  });

  test('no room left keeps the prompt as typed', () => {
    const prompt = 'p'.repeat(131_068);
    expect(fitSessionContext(prompt, [{ header: 'S:\n', transcript: 'more' }])).toBe(prompt);
  });
});

describe('chat-session long attached sessions', () => {
  test('the newest turn of a session past 64 pages reaches the model', async () => {
    const OTHER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const TURNS = 1_100; // 1,100 pages of one row each, well past the 64-page view load
    const sent: string[] = [];
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      openThread: async (threadId, afterSeq, limit) => {
        if (threadId !== OTHER) return noop.openThread(threadId, afterSeq, limit);
        const n = afterSeq === null ? 0 : Number(afterSeq);
        return {
          threadId,
          title: 'Long chat',
          archived: false,
          pinned: false,
          rows: [
            {
              seq: String(n + 1),
              turnId: `turn-${n}`,
              kind: 'turn.started',
              presetId: 'builder' as const,
              presetVersion: 1,
              createdAt: n + 1,
              payloadJson: JSON.stringify({ prompt: `question ${n}` }),
            },
          ],
          nextAfterSeq: n + 1 < TURNS ? String(n + 1) : null,
        };
      },
      sendTurn: async (input) => {
        sent.push(input.prompt);
        return noop.sendTurn(input);
      },
    });
    try {
      session.updateCurrentDraft(() =>
        insertForgeRefAt(createOrderedDraft('Go on from: '), {
          refId: `session:${OTHER}`,
          label: 'Long chat',
          kindTag: 'session',
        }),
      );
      expect(await session.sendCurrentDraft()).not.toBe('rejected');
      expect(sent[0]).toContain(`User: question ${TURNS - 1}`);
    } finally {
      session.dispose();
    }
  });
});

test('reopening shows the session last on screen, not the first in the list', async () => {
  const rows = [THREAD, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'].map((threadId) => ({
    threadId,
    title: threadId,
    archived: false,
    pinned: false,
    updatedAt: 1,
    activeTurnId: null,
  }));
  const last = rows[1]?.threadId ?? '';
  let saved: string | null = null;
  const start = () =>
    createChatSession(
      { ...createNoopChatIpc(), listThreads: async () => ({ items: rows, nextCursor: null }) },
      {
        composerStorage: {
          load: () => saved,
          save: (next) => {
            saved = JSON.stringify(next);
          },
        },
      },
    );
  const first = start();
  await first.load();
  expect(first.activeThreadId()).toBe(THREAD);
  await first.selectThread(last);
  first.dispose();
  const second = start();
  await second.load();
  expect(second.activeThreadId()).toBe(last);
  second.dispose();
});
