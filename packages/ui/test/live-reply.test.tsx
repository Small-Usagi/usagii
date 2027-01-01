import { afterEach, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { createRoot, createSignal, flush } from 'solid-js';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { createTurnPacing, type TurnPacing } from '../src/components/chat/thinking/turn-pacing';
import { joinText } from '../src/components/chat/thinking/turn-text';
import { MarkdownReplyBody } from '../src/components/chat/timeline/MarkdownReplyBody';
import type { HydratedActivity } from '../src/lib/chat-session';

afterEach(cleanup);

test('new thinking text continues in the same element instead of starting over', async () => {
  const [text, setText] = createSignal('First idea, ');
  const view = render(() => (
    <ThinkingBlock live activity={[]} plan={[]} thoughtText={text()} startedAt={Date.now()} />
  ));
  const body = () => view.container.querySelector('.ura-work-thought-text');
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

function pacedTurn(initialThought = '') {
  const [thought, setThought] = createSignal(initialThought);
  const [reply, setReply] = createSignal('');
  const [open, setOpen] = createSignal(true);
  const [instant, setInstant] = createSignal(false);
  let turn!: TurnPacing;
  const dispose = createRoot((stop) => {
    turn = createTurnPacing({
      activity: () => [],
      thoughtText: thought,
      replyText: reply,
      open,
      instant,
    });
    return stop;
  });
  flush();
  const thoughtShown = () => joinText(turn.activity(), 'thought');
  return { turn, thoughtShown, setThought, setReply, setOpen, setInstant, dispose };
}

test('the reply waits for thinking that is still being shown, even when the last of it arrives late', async () => {
  const thinking = 'a thought '.repeat(40);
  const { turn, thoughtShown, setThought, setReply, setOpen, dispose } = pacedTurn('a thought ');
  setReply('The answer.');
  flush();
  expect(turn.replyText()).toBe('');
  setThought(thinking);
  setOpen(false);
  flush();
  await waitFor(() => expect(thoughtShown().length).toBeGreaterThan('a thought '.length));
  expect(thoughtShown().length).toBeLessThan(thinking.length);
  expect(turn.replyText()).toBe('');
  await waitFor(() => expect(thoughtShown()).toBe(thinking), { timeout: 3000 });
  await waitFor(() => expect(turn.replyText()).toBe('The answer.'));
  // Later thinking never takes the reply away again.
  setThought(`${thinking}more`);
  flush();
  expect(turn.replyText()).toBe('The answer.');
  dispose();
});

test('a reply without thinking shows right away, and a stopped turn shows everything', async () => {
  const plain = pacedTurn();
  plain.setReply('Hi');
  flush();
  await waitFor(() => expect(plain.turn.replyText()).toBe('Hi'), { timeout: 100 });
  plain.dispose();

  const stopped = pacedTurn();
  stopped.setThought('one two three '.repeat(30));
  stopped.setReply('Partial');
  flush();
  stopped.setInstant(true);
  flush();
  expect(stopped.thoughtShown()).toBe('one two three '.repeat(30));
  expect(stopped.turn.replyText()).toBe('Partial');
  stopped.dispose();
});

test('a message in the middle shows in place, and only the last one is the reply', () => {
  const [activity, setActivity] = createSignal<HydratedActivity[]>([
    { kind: 'message', id: 'm1', text: 'Looking.' },
  ]);
  const [open, setOpen] = createSignal(true);
  let turn!: TurnPacing;
  const dispose = createRoot((stop) => {
    turn = createTurnPacing({
      activity,
      thoughtText: () => '',
      replyText: () => '',
      open,
      instant: () => true,
    });
    return stop;
  });
  flush();
  expect([turn.activity().length, turn.replyText()]).toEqual([0, 'Looking.']);
  const run: HydratedActivity = {
    kind: 'tool',
    id: 'x',
    toolCallId: 'x',
    title: 'x',
    toolKind: 'execute',
    status: 'completed',
  };
  setActivity((items) => [...items, run]);
  flush();
  expect([turn.activity().map((item) => item.kind), turn.replyText()]).toEqual([
    ['message', 'tool'],
    '',
  ]);
  // The turn stopped on a tool call: its last message is what the reader gets.
  setOpen(false);
  flush();
  expect([turn.activity().map((item) => item.kind), turn.replyText()]).toEqual([
    ['tool'],
    'Looking.',
  ]);
  dispose();
});
