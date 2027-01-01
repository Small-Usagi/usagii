import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { ComposerStatus } from '../src/components/chat/composer/ComposerStatus';
import { Timeline } from '../src/components/chat/Timeline';
import { createI18n } from '../src/i18n/catalog';
import type { HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { trackLayoutMotion } from '../src/primitives/motion';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createVirtualizer } from '../src/primitives/virtual';
import { makeFakeChatSession, makeHydratedTurn } from './helpers/chat-session';

afterEach(cleanup);

const chat = (name: string, count: number): HydratedTurn[] =>
  Array.from({ length: count }, (_, i) => makeHydratedTurn(i + 1, { turnId: `${name}-${i + 1}` }));

/** Ids of every turn that was added to the page while `run` ran, also those removed again. */
async function turnsBuilt(root: Element, run: () => void): Promise<string[]> {
  const built: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element)
          for (const el of [node, ...node.querySelectorAll('[data-turn-id]')]) {
            const id = el.getAttribute('data-turn-id');
            if (id) built.push(id);
          }
  });
  observer.observe(root, { childList: true, subtree: true });
  run();
  flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  observer.disconnect();
  return built;
}

describe('opening a chat', () => {
  test('builds only its newest turns, each once', async () => {
    const [thread, setThread] = createSyncedSignal({ threadId: 'a', turns: chat('a', 2) });
    const session = makeFakeChatSession({
      overrides: { activeThread: thread, activeThreadId: () => thread().threadId },
    });
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));
    const built = await turnsBuilt(container, () =>
      setThread({ threadId: 'b', turns: chat('b', 60) }),
    );
    expect(built).toContain('b-60');
    expect(built).not.toContain('b-1');
    expect(new Set(built).size).toBe(built.length);
    // Rows stack in flow, so a wrong height guess cannot put one over another.
    for (const row of container.querySelectorAll<HTMLElement>('[data-index]')) {
      expect(row.style.position).toBe('relative');
      expect(row.style.transform).toBe('');
    }
  });

  test('builds only its newest turns when the page itself is new', async () => {
    const session = makeFakeChatSession({
      overrides: {
        activeThread: () => ({ threadId: 'b', turns: chat('b', 60) }),
        activeThreadId: () => 'b',
      },
    });
    const built = await turnsBuilt(document.body, () => {
      render(() => (
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <Timeline session={session} />
        </PrimitiveI18nProvider>
      ));
    });
    expect(built).toContain('b-60');
    expect(built).not.toContain('b-1');
  });

  test('shows the other chat when both have as many turns', async () => {
    const [thread, setThread] = createSyncedSignal({ threadId: 'a', turns: chat('a', 2) });
    const session = makeFakeChatSession({
      overrides: { activeThread: thread, activeThreadId: () => thread().threadId },
    });
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));
    const built = await turnsBuilt(container, () =>
      setThread({ threadId: 'b', turns: chat('b', 2) }),
    );
    expect(built).toEqual(['b-1', 'b-2']);
  });

  test('following the end from now on does not move a list that is being read', () => {
    const scroller = document.createElement('div');
    const [follow, setFollow] = createSyncedSignal(false);
    let list: ReturnType<typeof createVirtualizer<HTMLElement, HTMLElement>> | undefined;
    render(() => {
      list = createVirtualizer<HTMLElement, HTMLElement>({
        count: 100,
        listKey: 'a',
        get startAtEnd() {
          return follow();
        },
        getScrollElement: () => scroller,
        estimateSize: () => 100,
        initialRect: { width: 800, height: 600 },
        observeElementRect: (_, cb) => cb({ width: 800, height: 600 }),
      });
      return null;
    });
    flush();
    expect(list?.getVirtualItems()[0]?.index).toBe(0);
    setFollow(true);
    flush();
    expect(list?.getVirtualItems()[0]?.index).toBe(0);
  });

  test('a resize the browser reports while a pane slides waits as well', async () => {
    let report: ((size: number) => void) | undefined;
    const native = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        report = (size) =>
          callback(
            [
              {
                target: row,
                borderBoxSize: [{ blockSize: size, inlineSize: 800 }],
              } as unknown as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    window.ResizeObserver = globalThis.ResizeObserver;
    const row = document.createElement('div');
    row.setAttribute('data-index', '0');
    Object.defineProperty(row, 'offsetHeight', { get: () => 500 });
    const scroller = document.createElement('div');
    scroller.append(row);
    document.body.append(scroller);
    let list: ReturnType<typeof createVirtualizer<HTMLElement, HTMLElement>> | undefined;
    render(() => {
      list = createVirtualizer<HTMLElement, HTMLElement>({
        count: 1,
        getScrollElement: () => scroller,
        estimateSize: () => 100,
        initialRect: { width: 800, height: 600 },
        observeElementRect: (_, cb) => cb({ width: 800, height: 600 }),
      });
      return null;
    });
    flush();
    list?.measureElement(row);
    report?.(300);
    flush();
    expect(list?.getTotalSize()).toBe(300);
    const settle = trackLayoutMotion();
    try {
      report?.(500);
      flush();
      expect(list?.getTotalSize()).toBe(300);
    } finally {
      settle();
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    flush();
    expect(list?.getTotalSize()).toBe(500);
    scroller.remove();
    globalThis.ResizeObserver = native;
    window.ResizeObserver = native;
  });

  test('measures a new row while a pane slides, and an old one only afterwards', async () => {
    let height = 300;
    const row = document.createElement('div');
    row.setAttribute('data-index', '0');
    const scroller = document.createElement('div');
    scroller.append(row);
    document.body.append(scroller);
    let list: ReturnType<typeof createVirtualizer<HTMLElement, HTMLElement>> | undefined;
    render(() => {
      list = createVirtualizer<HTMLElement, HTMLElement>({
        count: 1,
        getScrollElement: () => scroller,
        estimateSize: () => 100,
        initialRect: { width: 800, height: 600 },
        observeElementRect: (_, cb) => cb({ width: 800, height: 600 }),
        measureElement: () => height,
      });
      return null;
    });
    flush();
    const settle = trackLayoutMotion();
    try {
      list?.measureElement(row);
      flush();
      expect(list?.getTotalSize()).toBe(300);
      height = 500;
      list?.measureElement(row);
      flush();
      expect(list?.getTotalSize()).toBe(300);
    } finally {
      settle();
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    flush();
    expect(list?.getTotalSize()).toBe(500);
    scroller.remove();
  });
});

describe('scroll-to-bottom jump button', () => {
  test('clicking the jump button scrolls to the bottom, hides the button, and keeps auto-scroll pinned', () => {
    const turns = chat('jump', 5);
    const [thread] = createSyncedSignal({ threadId: 'jump', turns });
    const [goToEnd, setGoToEnd] = createSyncedSignal<(() => void) | undefined>(undefined);
    const session = makeFakeChatSession({
      overrides: { activeThread: thread, activeThreadId: () => thread().threadId },
    });

    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} onAwayFromEnd={(go) => setGoToEnd(() => go)} />
        <ComposerStatus
          turns={thread().turns}
          waitingForUser={false}
          modelName={() => 'Test model'}
          onGoToEnd={goToEnd()}
        />
      </PrimitiveI18nProvider>
    ));

    const feed = container.querySelector('.ura-chat-feed') as HTMLElement;
    expect(feed).toBeTruthy();

    Object.defineProperty(feed, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(feed, 'clientHeight', { value: 500, configurable: true });
    feed.scrollTop = 100;
    fireEvent.scroll(feed);
    flush();

    const jumpBtn = container.querySelector('.ura-chat-jump-btn') as HTMLButtonElement | null;
    expect(jumpBtn).not.toBeNull();

    // Clicking the button scrolls to the bottom and hides it immediately.
    fireEvent.click(jumpBtn as HTMLButtonElement);
    flush();

    expect(feed.scrollTop).toBe(2000);
    expect(goToEnd()).toBeUndefined();
    expect(container.querySelector('.ura-chat-jump-btn')).toBeNull();
  });
});
