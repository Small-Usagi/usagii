import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { sideChatDocs } from '../src/dev/kit/docs/sideChat';
import { createKitSideThreadStore } from '../src/dev/kit/side-chat-demo';

afterEach(() => {
  cleanup();
});

const byId = (id: string) => {
  const entry = sideChatDocs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing kit page ${id}`);
  return entry;
};

describe('kit side chat pages', () => {
  test('documents the four side chat parts, with one Side chat pane', () => {
    expect(sideChatDocs.map((doc) => doc.id)).toEqual([
      'side-chat-pane',
      'subagent-side-chat-pane',
      'side-chat-composer',
      'side-chat-model-capsule',
    ]);
    for (const doc of sideChatDocs) {
      expect(doc.section).toBe('side-chat');
      expect(doc.guidelines?.doUse.length ?? 0).toBeGreaterThan(0);
      expect(doc.props?.length ?? 0).toBeGreaterThan(0);
    }
  });

  test('every playground renders', () => {
    for (const doc of sideChatDocs) {
      const view = render(() => doc.playground());
      expect(view.container.textContent?.length ?? 0).toBeGreaterThan(0);
      cleanup();
    }
  });

  test('the Side chat pane opens on the seeded answer with the passage pinned on top', async () => {
    const view = render(() => byId('side-chat-pane').playground());
    await waitFor(() => {
      expect(view.container.textContent).toContain('room to compact before a refusal');
      expect(view.container.textContent).toContain('80%');
    });
    const section = view.container.querySelector('section.ura-sidechat');
    expect(section?.getAttribute('data-sidechat-quote')).toBe('true');
    // Always the full composer, quote or not.
    expect(view.container.querySelector('[data-sidechat-composer]')).not.toBeNull();
  });

  test('Remove quote unpins the passage and keeps the conversation', async () => {
    const view = render(() => byId('side-chat-pane').playground());
    // '80%' is in the quote too; wait on text only the seeded answer has.
    await waitFor(() => expect(view.container.textContent).toContain('not at the limit'));
    fireEvent.click(view.getByRole('button', { name: 'Remove quote' }));
    await waitFor(() =>
      expect(view.container.textContent).not.toContain('room to compact before a refusal'),
    );
    expect(view.container.textContent).toContain('not at the limit');
    expect(
      view.container.querySelector('section.ura-sidechat')?.hasAttribute('data-sidechat-quote'),
    ).toBe(false);
  });

  test('the same pane opens without a quote', async () => {
    const view = render(() => byId('side-chat-pane').playground());
    fireEvent.click(view.getByText('No quote'));
    await waitFor(() => expect(view.container.textContent).toContain('80%'));
    expect(view.container.textContent).not.toContain('room to compact before a refusal');
    expect(view.container.querySelector('[data-sidechat-composer]')).not.toBeNull();
  });

  test('the composer swaps send for Stop while running', async () => {
    const view = render(() => byId('side-chat-composer').playground());
    const hasStop = () =>
      Array.from(view.container.querySelectorAll('button')).some((b) =>
        /stop/i.test(`${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`),
      );
    expect(hasStop()).toBe(false);
    fireEvent.click(view.getByText('Running'));
    await waitFor(() => expect(hasStop()).toBe(true));
  });
});

// Short timings keep these unit tests well under the 2s budget.
const FAST = { pollIntervalMs: 5, completionRecheckMs: 10 } as const;

describe('kit side thread', () => {
  test('a send streams the canned reply and then settles', async () => {
    const store = createKitSideThreadStore('empty', FAST);
    try {
      await store.open('Kit');
      expect(await store.send('How does this work?')).toBe(true);
      await waitFor(() => {
        const turn = store.turns()[0];
        expect(turn?.status).toBe('completed');
        expect(turn?.assistantText).toContain('own engine thread');
      });
    } finally {
      store.dispose();
    }
  });

  test('a send made while an answer streams runs after it, and both finish', async () => {
    const store = createKitSideThreadStore('empty', FAST);
    try {
      await store.open('Kit');
      expect(await store.send('First')).toBe(true);
      expect(await store.send('Second')).toBe(true);
      await waitFor(() => {
        const turns = store.turns();
        expect(turns.length).toBe(2);
        expect(turns.every((t) => t.status === 'completed')).toBe(true);
      });
    } finally {
      store.dispose();
    }
  });

  test('Stop keeps the part already shown, and Retry answers again', async () => {
    const store = createKitSideThreadStore('empty', FAST);
    try {
      await store.open('Kit');
      expect(await store.send('Stop me')).toBe(true);
      await waitFor(() => {
        const id = store.turns()[0]?.turnId ?? '';
        expect(store.streamingText()[id] ?? '').not.toBe('');
      });
      await store.stop();
      await waitFor(() => {
        const turn = store.turns()[0];
        expect(turn?.status).toBe('stopped');
        expect(turn?.assistantText ?? '').not.toBe('');
      });
      const stoppedId = store.turns()[0]?.turnId ?? '';
      await store.retry(stoppedId);
      await waitFor(() => {
        const done = store.turns().filter((t) => t.status === 'completed');
        expect(done.length).toBe(1);
        expect(done[0]?.assistantText).toContain('own engine thread');
      });
    } finally {
      store.dispose();
    }
  });
});
