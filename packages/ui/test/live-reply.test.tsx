import { afterEach, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { MarkdownReplyBody } from '../src/components/chat/timeline/MarkdownReplyBody';

afterEach(cleanup);

test('new thinking text continues in the same element instead of starting over', async () => {
  const [text, setText] = createSignal('First idea, ');
  const view = render(() => (
    <ThinkingBlock live activity={[]} plan={[]} thoughtText={text()} startedAt={Date.now()} />
  ));
  const body = () => view.container.querySelector('[data-streaming-text]');
  await waitFor(() => expect(body()?.textContent).toContain('First idea,'));
  const before = body();
  setText('First idea, then a second one.');
  flush();
  expect(body()).toBe(before);
  expect(body()?.textContent).toContain('First idea,');
  await waitFor(() => expect(body()?.textContent).toContain('second one.'));
});

test('a reply that arrives in one burst grows step by step, a settled one shows at once', async () => {
  const words = 'word '.repeat(80).trim();
  const [text, setText] = createSignal('');
  const [streaming, setStreaming] = createSignal(true);
  const view = render(() => (
    <MarkdownReplyBody turnId="t" text={text()} isStreaming={streaming()} />
  ));
  const shown = () => view.container.querySelector('.ura-chat-markdown')?.textContent?.trim() ?? '';
  setText(words);
  flush();
  await waitFor(() => expect(shown().length).toBeGreaterThan(0));
  expect(shown().length).toBeLessThan(words.length);
  // The end of the stream doesn't make the rest jump in, and nothing is lost.
  setStreaming(false);
  flush();
  expect(shown().length).toBeLessThan(words.length);
  await waitFor(() => expect(shown()).toBe(words), { timeout: 4000 });

  const settled = render(() => <MarkdownReplyBody turnId="u" text={words} />);
  expect(settled.container.textContent?.trim()).toBe(words);
});
