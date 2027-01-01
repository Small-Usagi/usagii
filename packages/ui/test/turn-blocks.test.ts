import { expect, test } from 'bun:test';
import { finishSentences } from '../src/components/chat/thinking/finish-sentences';
import {
  createTurnBlocks,
  type TurnBlock,
  type TurnBlocksSource,
  type WorkRow,
} from '../src/components/chat/thinking/turn-blocks';
import { splitReply } from '../src/components/chat/thinking/turn-text';
import { copySource } from '../src/components/chat/timeline/reply-copy';
import type { HydratedActivity } from '../src/lib/chat-session';

const thought = (id: string, text: string, createdAt?: number): HydratedActivity => ({
  kind: 'thought',
  id,
  text,
  ...(createdAt !== undefined ? { createdAt } : {}),
});
const message = (id: string, text: string, createdAt?: number): HydratedActivity => ({
  kind: 'message',
  id,
  text,
  ...(createdAt !== undefined ? { createdAt } : {}),
});
const tool = (
  id: string,
  toolKind: string,
  extra: Partial<Extract<HydratedActivity, { kind: 'tool' }>> = {},
): HydratedActivity => ({
  kind: 'tool',
  id,
  toolCallId: id,
  title: id,
  toolKind,
  status: 'completed',
  ...extra,
});
const source = (
  activity: readonly HydratedActivity[],
  extra: Partial<TurnBlocksSource> = {},
): TurnBlocksSource => ({
  live: false,
  replying: false,
  activity,
  plan: [],
  thoughtText: '',
  ...extra,
});
const rowsOf = (block: TurnBlock | undefined): readonly WorkRow[] =>
  block?.kind === 'group' ? block.rows : [];
const shape = (blocks: readonly TurnBlock[]) =>
  blocks.map((block) =>
    block.kind === 'message' || block.kind === 'steer'
      ? block.text
      : block.rows.map((row) => row.kind).join(' '),
  );

test('thinking and tool calls share a group until the agent writes a message', () => {
  const blocks = createTurnBlocks()(
    source([
      thought('a', 'First. '),
      thought('b', 'Second.'),
      tool('r1', 'read', { paths: ['a.ts'] }),
      tool('r2', 'read', { paths: ['b.ts'] }),
      tool('x1', 'execute', { command: 'ls' }),
      tool('x2', 'execute', { command: 'pwd', exitCode: 1 }),
      message('m', 'Found it.'),
      thought('blank', '\n'),
      message('m2', ' Fixing now.'),
      tool('e', 'edit', { paths: ['a.ts'] }),
    ]),
  );
  // Joined thoughts, joined reads, one row per command; blank thinking splits nothing.
  expect(shape(blocks)).toEqual(['thought step step step', 'Found it. Fixing now.', 'step']);
  const first = blocks[0];
  expect(first?.kind === 'group' && [...first.counts]).toEqual([
    ['thought', 1],
    ['read', 2],
    ['execute', 2],
  ]);
  expect(first?.kind === 'group' && first.failures).toBe(1);
  expect(rowsOf(first)[0]).toMatchObject({ kind: 'thought', text: 'First. Second.' });
});

test('a file edited twice counts once, and multi-path edits count every distinct path', () => {
  const [group] = createTurnBlocks()(
    source([
      tool('1', 'edit', { paths: ['a.ts', 'b.ts'] }),
      tool('2', 'edit', { paths: ['a.ts'] }),
      tool('3', 'edit', { paths: ['b.ts', 'c.ts'] }),
    ]),
  );
  expect(rowsOf(group)).toHaveLength(3);
  expect(group?.kind === 'group' && group.counts.get('edit')).toBe(3);
});

test('only the newest row changes while the model thinks', () => {
  const split = createTurnBlocks();
  const items = [tool('r', 'read', { paths: ['a.ts'] }), message('m', 'Hm.'), thought('t', 'One')];
  const before = split(source(items, { live: true }));
  const after = split(source([...items.slice(0, 2), thought('t', 'One two')], { live: true }));
  expect(after[0]).toBe(before[0] as TurnBlock);
  expect(after[1]).toBe(before[1] as TurnBlock);
  expect(after[2]).not.toBe(before[2] as TurnBlock);
  expect(rowsOf(after[2])[0]).toMatchObject({ text: 'One two', live: true });
});

test('a thought is over once a tool call follows, and the group once the agent writes', () => {
  const items = [thought('t', 'Plan.'), tool('x', 'execute', { command: 'ls' })];
  const [working] = createTurnBlocks()(source(items, { live: true }));
  expect(rowsOf(working)[0]).toMatchObject({ live: false });
  expect(working?.kind === 'group' && working.active).toBe(true);
  const [written] = createTurnBlocks()(source(items, { live: true, replying: true }));
  expect(written?.kind === 'group' && written.active).toBe(false);
});

test('the calls of an OpenCode subagent go under the call that started it', () => {
  const [group] = createTurnBlocks()(
    source([
      tool('one', 'think', { title: 'subagent', description: 'Find rules' }),
      tool('two', 'think', { title: 'subagent', description: 'Read docs' }),
      tool('ses_b:1', 'execute', { title: 'Read docs: List the files', command: 'ls' }),
      tool('ses_a:1', 'read', { title: 'Find rules: read', paths: ['a.ts'] }),
      tool('ses_b:2', 'execute', { title: 'Read docs: shell', command: 'pwd' }),
      tool('own', 'execute', { command: 'git status' }),
      tool('ses_c:1', 'execute', { title: 'Unknown: shell', command: 'date' }),
    ]),
  );
  const rows = rowsOf(group);
  expect(rows.map((row) => row.kind)).toEqual(['subagent', 'subagent', 'step', 'step']);
  const nested = rows.map((row) => (row.kind === 'subagent' ? row.rows : []));
  expect(nested[0]?.map((row) => row.kind === 'step' && row.step.kind)).toEqual(['read']);
  expect(nested[1]?.map((row) => row.kind === 'step' && row.step.description)).toEqual([
    'List the files',
    undefined,
  ]);
});

test('child calls with equal parent descriptions are not guessed by arrival order', () => {
  const [group] = createTurnBlocks()(
    source([
      tool('one', 'think', { title: 'subagent', description: 'Search code' }),
      tool('two', 'think', { title: 'subagent', description: 'Search code' }),
      tool('ses_second:1', 'execute', { title: 'Search code: grep', command: 'rg foo' }),
      tool('ses_first:1', 'read', { title: 'Search code: read', paths: ['a.ts'] }),
    ]),
  );
  const rows = rowsOf(group);
  expect(rows.map((row) => row.kind)).toEqual(['subagent', 'subagent', 'step', 'step']);
  expect(rows.filter((row) => row.kind === 'subagent').map((row) => row.rows)).toEqual([[], []]);
});

test('a sentence cut by a tool call ends where it began only within the repair window', () => {
  const items = [
    thought('1', 'Now the Appro', 1_000),
    tool('x', 'execute'),
    thought('2', 'vals core. Then automations.', 2_500),
  ];
  const healed = finishSentences(items);
  expect(healed.map((item) => (item.kind === 'tool' ? '-' : item.text))).toEqual([
    'Now the Approvals core.',
    '-',
    ' Then automations.',
  ]);
  const distant = [
    message('1', 'Checking build', 1_000),
    tool('x', 'execute'),
    message('2', 'tests failed.', 5_000),
  ];
  expect(finishSentences(distant)).toBe(distant);
  const untimed = [
    message('1', 'Checking build'),
    tool('x', 'execute'),
    message('2', 'tests failed.'),
  ];
  expect(finishSentences(untimed)).toBe(untimed);
  const three = [
    message('1', 'Read', 1_000),
    tool('x1', 'execute'),
    message('2', 'ing ', 2_500),
    tool('x2', 'execute'),
    message('3', 'files.', 4_000),
  ];
  expect(finishSentences(three).map((item) => (item.kind === 'tool' ? '-' : item.text))).toEqual([
    'Reading files.',
    '-',
    '-',
  ]);
  const whole = [
    thought('1', 'All done.', 1_000),
    tool('x', 'execute'),
    thought('2', 'next one', 1_500),
  ];
  expect(finishSentences(whole)).toBe(whole);
});

test('splitReply joins the entire trailing message run and keeps earlier messages in work', () => {
  const items = [
    message('early', 'First update.'),
    tool('x', 'execute'),
    message('m1', 'Part one. '),
    thought('blank', '  '),
    message('m2', 'Part two.'),
  ];
  const split = splitReply(items, true);
  expect(split.reply).toBe('Part one. Part two.');
  expect(split.work.map((item) => item.id)).toEqual(['early', 'x']);
});

test('copying a reply keeps every message, each in its own paragraph', () => {
  expect(
    copySource(
      [
        thought('t', 'Hm.'),
        message('1', 'I will **look**.'),
        tool('x', 'execute'),
        message('2', 'Done.'),
      ],
      'I will **look**.Done.',
    ),
  ).toBe('I will **look**.\n\nDone.');
  // Blank text after a tool call does not join the next message to the one before.
  expect(
    copySource(
      [message('1', 'One.'), tool('x', 'execute'), message('b', '\n'), message('2', 'Two.')],
      'One.\nTwo.',
    ),
  ).toBe('One.\n\nTwo.');
});

test('a plan shows in a turn that only has messages', () => {
  const plan = [{ content: 'Look', status: 'completed', priority: 'medium' }] as const;
  expect(shape(createTurnBlocks()(source([message('m', 'Done.')], { plan })))).toEqual([
    // After it, so the message keeps its place when a plan arrives later.
    'Done.',
    'plan',
  ]);
});
