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
  test('documents the five side chat parts', () => {
    expect(sideChatDocs.map((doc) => doc.id)).toEqual([
      'side-chat-quote-pane',
      'side-chat-parallel-pane',
      'subagent-side-chat-pane',
      'side-chat-composer',
      'side-chat-model-capsule',
    ]);
    for (const doc of sideChatDocs) {
      expect(doc.section).toBe('chat');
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

  test('the quote pane shows the quoted passage', async () => {
    const view = render(() => byId('side-chat-quote-pane').playground());
    await waitFor(() =>
      expect(view.container.textContent).toContain('room to compact before a refusal'),
    );
  });

  test('the parallel pane opens on the seeded answer', async () => {
    const view = render(() => byId('side-chat-parallel-pane').playground());
    await waitFor(() => expect(view.container.textContent).toContain('80%'));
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

describe('kit side thread', () => {
  test('a send streams the canned reply and then settles', async () => {
    const store = createKitSideThreadStore('empty');
    try {
      await store.open('Kit');
      expect(await store.send('How does this work?')).toBe(true);
      await waitFor(
        () => {
          const turn = store.turns()[0];
          expect(turn?.status).toBe('completed');
          expect(turn?.assistantText).toContain('own engine thread');
        },
        { timeout: 5000 },
      );
    } finally {
      store.dispose();
    }
  });
});
