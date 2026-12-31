import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { ContextItem } from '@usagii/shared';
import { ContextInspectorPane } from '../src/features/context-inspector';
import type { ContextItemsIpc, PayloadOf } from '../src/lib/engine-ipc';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

afterEach(cleanup);

const item = (eventId: string, over: Partial<ContextItem> = {}): ContextItem => ({
  eventId,
  partKey: '',
  turnId: 'turn-1',
  kind: 'tool',
  label: eventId,
  tokens: 1_000,
  pinned: false,
  rootGoal: false,
  compacted: false,
  exclusion: null,
  ...over,
});
type Excluded = NonNullable<ContextItem['exclusion']>;
const excluded = (state: Excluded['state'], id = 'x'): Excluded => ({
  id,
  state,
  recallPolicy: 'allow_recall',
  tokensSaved: 980,
});

function open(start: readonly ContextItem[], reported = true) {
  let items = [...start];
  let appliedMode: 'next_turn' | 'pending_reseed' = 'next_turn';
  let answer: Partial<PayloadOf<'context.exclusion.result'>> = { outcome: 'excluded' };
  const sent: [string, unknown][] = [];
  let lists = 0;
  const previews: string[] = [];
  const jumps: string[] = [];
  const [threadId, setThreadId] = createSignal<string | null>('thread-1');
  const [running, setRunning] = createSignal(false);
  const [hidden, setHidden] = createSignal(false);
  const set = (eventId: string, exclusion: ContextItem['exclusion']): void => {
    items = items.map((i) => (i.eventId === eventId ? { ...i, exclusion } : i));
  };
  const ipc: ContextItemsIpc = {
    listItems: async (id) => {
      lists += 1;
      const active = items.filter((i) => i.exclusion?.state === 'active');
      const staged = items.filter((i) => i.exclusion?.state === 'staged');
      return {
        threadId: id,
        items: id === 'thread-1' ? items : [],
        truncated: false,
        totalTokens: items.reduce((n, i) => n + i.tokens, 0),
        fileTokens: items
          .filter((i) => i.kind === 'attachment' && i.exclusion?.state !== 'active')
          .reduce((n, i) => n + i.tokens, 0),
        prunedTokens: active.reduce((n, i) => n + (i.exclusion?.tokensSaved ?? 0), 0),
        stagedTokens: staged.reduce((n, i) => n + (i.exclusion?.tokensSaved ?? 0), 0),
        appliedMode,
        reseedTokens: 12_000,
      };
    },
    previewItem: async (input) => {
      previews.push(input.eventId);
      return { ...input, text: `The start of ${input.eventId}`, length: 15_480 };
    },
    excludeItem: async (input) => {
      sent.push(['exclude', input]);
      if (answer.outcome === 'excluded') {
        const state = input.applyNow ? 'active' : (answer.state ?? 'active');
        set(input.eventId, { ...excluded(state), recallPolicy: input.recallPolicy });
        if (state === 'active') appliedMode = 'pending_reseed';
      }
      return { ...input, ...answer } as PayloadOf<'context.exclusion.result'>;
    },
    restoreItem: async (input) => {
      sent.push(['restore', input]);
      set(input.eventId, null);
      return { ...input, outcome: 'restored' } as PayloadOf<'context.exclusion.result'>;
    },
    reseed: async (id) => {
      sent.push(['reseed', id]);
      appliedMode = 'next_turn';
      return { threadId: id, reseeded: true, activated: 0 };
    },
  };
  const usage = {
    system: 6_000,
    tools: 14_000,
    files: 0,
    messages: 0,
    contextWindow: 200_000,
    estimated: false,
  };
  const turns = () => [
    {
      turnId: 'turn-1',
      status: running() ? ('open' as const) : ('completed' as const),
      ...(reported ? { contextUsage: usage } : {}),
    },
    { turnId: 'turn-2', status: 'completed' as const },
  ];
  const view = render(() => (
    <ContextInspectorPane
      chat={{ activeThreadId: threadId, activeThread: () => ({ turns: turns() }) }}
      modelWindow={50_000}
      onGoToMessage={(turnId) => jumps.push(turnId)}
      hidden={hidden()}
      contextSession={{ items: ipc, lastCompaction: () => null }}
    />
  ));
  const row = (label: string): HTMLElement =>
    view.getByText(label).closest('.ura-prune-item') as HTMLElement;
  return {
    view,
    /** Changes sent to the engine, and how often the list was read. */
    sent,
    lists: () => lists,
    previews,
    jumps,
    setHidden,
    row,
    setThreadId,
    setRunning,
    answer: (next: typeof answer) => (answer = { outcome: 'excluded', ...next }),
  };
}

/** The controls that change an item, unlike the row itself, which opens it. */
const CHANGES = /^(Remove|Undo)/;

describe('ContextInspectorPane', () => {
  test('by prompt, groups items under what was asked and counts what is always sent', async () => {
    const { view, row } = open([
      item('Fix the `login`', { kind: 'prompt' }),
      item('Log'),
      item('Later', { turnId: 'turn-2' }),
    ]);
    await waitFor(() => row('Log'));
    fireEvent.click(view.getByRole('button', { name: 'By Prompt' }));
    expect(view.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Fix the login2k',
      'No prompt1k',
      'Always sent20k',
    ]);
    // The words are in the heading; the row below it still opens and removes the prompt.
    view.getByRole('button', { name: 'Prompt' });
    view.getByRole('button', { name: 'Remove Fix the login' });
    view.getByRole('button', { name: /^Tool\s*Log$/ });
    expect(view.container.querySelector('.ura-prune-head')?.textContent).toContain('23k');
    expect(view.container.querySelector('.ura-prune-head')?.textContent).toContain(
      'of 200k tokens',
    );
  });

  test('prunes an item, offers the new session, and undoes', async () => {
    const { view, row, sent: calls } = open([item('Big log')]);
    await waitFor(() => row('Big log'));
    fireEvent.click(view.getByRole('button', { name: 'Remove Big log' }));
    await waitFor(() => within(row('Big log')).getByText('Saves 980'));
    expect(calls[0]?.[1]).toMatchObject({ threadId: 'thread-1', eventId: 'Big log', partKey: '' });
    expect(view.container.textContent).toContain('up to 12k tokens of this chat');
    fireEvent.click(view.getByRole('button', { name: 'Apply' }));
    await waitFor(() => view.getByText('Applied. Your next message starts the new session.'));
    fireEvent.click(within(row('Big log')).getByRole('button', { name: /^Undo/ }));
    await waitFor(() => view.getByRole('button', { name: 'Remove Big log' }));
    expect(calls.map(([name]) => name)).toEqual(['exclude', 'reseed', 'restore']);
  });

  test('hides a removed item from the agent, and allows it again', async () => {
    const { view, row, sent } = open([item('Old file')]);
    await waitFor(() => row('Old file'));
    expect(view.queryByRole('button', { name: 'Hide It' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Remove Old file' }));
    fireEvent.click(await view.findByRole('button', { name: 'Hide It' }));
    await waitFor(() => within(row('Old file')).getByText('Hidden from the agent'));
    fireEvent.click(view.getByRole('button', { name: 'Allow' }));
    await waitFor(() => within(row('Old file')).getByText('The agent can still look it up'));
    expect(sent.map(([, input]) => (input as { recallPolicy: string }).recallPolicy)).toEqual([
      'allow_recall',
      'block_recall',
      'allow_recall',
    ]);
  });

  test('a pruned item that a summary replaced has one lookup control and no undo', async () => {
    const {
      view,
      row,
      sent: calls,
    } = open([
      item('Old log', { compacted: true, exclusion: excluded('active') }),
      item('Old talk', { compacted: true }),
    ]);
    await waitFor(() => row('Old log'));
    const names = view.getAllByRole('button').map((button) => button.textContent);
    expect(names.filter((name) => name === 'Hide It')).toHaveLength(1);
    expect(within(row('Old talk')).queryAllByRole('button', { name: CHANGES })).toEqual([]);
    expect(within(row('Old log')).queryByRole('button', { name: /^Undo/ })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Hide It' }));
    await waitFor(() => within(row('Old log')).getByText('Hidden from the agent'));
    expect(calls).toMatchObject([['exclude', { recallPolicy: 'block_recall' }]]);
  });

  test('a staged item says what it avoids and can be pruned at once', async () => {
    const { view, row, answer, sent: calls } = open([item('Old file')]);
    await waitFor(() => row('Old file'));
    answer({
      state: 'staged',
      impact: {
        recommendation: 'stage_for_cold',
        netDeltaTokens: -10,
        cacheBustSuffixTokens: 41_000,
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Remove Old file' }));
    await waitFor(() =>
      view.getByText('Leaves later. Now, the agent would have to read 41k again.'),
    );
    expect(view.container.textContent).toContain(
      '1 item (980 tokens) leaves with the next fresh start, compaction or agent switch.',
    );
    expect(view.queryByRole('button', { name: 'Apply' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Hide It' }));
    await waitFor(() => within(row('Old file')).getByText('Hidden from the agent'));
    expect(calls[1]?.[1]).toMatchObject({ applyNow: false, recallPolicy: 'block_recall' });
    fireEvent.click(view.getByRole('button', { name: 'Remove Now' }));
    await waitFor(() => view.getByText('Saves 980'));
    expect(calls[2]?.[1]).toMatchObject({ applyNow: true, recallPolicy: 'block_recall' });
  });

  test('shows staged token total in the stale Apply footer when items are also waiting', async () => {
    const { view, row, answer } = open([item('Active log'), item('Waiting file')]);
    await waitFor(() => row('Active log'));
    fireEvent.click(view.getByRole('button', { name: 'Remove Active log' }));
    await waitFor(() => view.getByRole('button', { name: 'Apply' }));
    answer({
      state: 'staged',
      impact: {
        recommendation: 'stage_for_cold',
        netDeltaTokens: -10,
        cacheBustSuffixTokens: 20_000,
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Remove Waiting file' }));
    await waitFor(() =>
      expect(view.container.textContent).toContain(
        '1 more item (980 tokens) leaves with this fresh start.',
      ),
    );
  });

  test('pinned items and the first message ask before they go', async () => {
    const {
      view,
      row,
      sent: calls,
    } = open([
      item('The goal', { kind: 'prompt', rootGoal: true }),
      item('The plan', { kind: 'plan', pinned: true }),
    ]);
    await waitFor(() => row('The goal'));
    fireEvent.click(view.getByRole('button', { name: 'Remove The plan' }));
    await waitFor(() => view.getByText('This item is pinned.'));
    fireEvent.click(view.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(view.queryByText('This item is pinned.')).toBeNull());
    fireEvent.click(view.getByRole('button', { name: 'Remove The goal' }));
    await waitFor(() => view.getByText('This message says what the chat is for.'));
    expect(calls).toEqual([]);
    fireEvent.click(view.getByRole('button', { name: 'Remove It Anyway' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.[1]).toMatchObject({ confirmRootGoal: true, forceUnpin: false });
  });

  test('an attachment pruned with its message, and a summarized item, have no control', async () => {
    const { view, row } = open([
      item('Message', { kind: 'prompt', exclusion: excluded('active') }),
      item('shot.png', { kind: 'attachment', partKey: 'image:0', exclusion: excluded('active') }),
      item('Ancient', { compacted: true }),
    ]);
    await waitFor(() => row('Ancient'));
    expect(within(row('shot.png')).queryAllByRole('button', { name: CHANGES })).toHaveLength(0);
    expect(within(row('Ancient')).queryAllByRole('button', { name: CHANGES })).toHaveLength(0);
    expect(view.getAllByRole('button', { name: /^Undo/ })).toHaveLength(1);
  });

  test('a running turn holds the new session back, and another chat clears the list', async () => {
    const { view, row, setRunning, setThreadId } = open([item('Big log')]);
    await waitFor(() => row('Big log'));
    fireEvent.click(view.getByRole('button', { name: 'Remove Big log' }));
    const apply = await waitFor(() => view.getByRole('button', { name: 'Apply' }));
    setRunning(true);
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(true));
    setThreadId('thread-2');
    await waitFor(() => view.getByText('Send a message to see what fills the context.'));
  });

  test('puts the largest first, keeps a removed row in place, and ends with what is always sent', async () => {
    const { view, row } = open([
      item('Small', { tokens: 10 }),
      item('Ancient', { tokens: 90_000, compacted: true }),
      item('Large', { tokens: 9_000 }),
      item('Middle', { tokens: 500 }),
    ]);
    const labels = () =>
      [...view.container.querySelectorAll('.ura-prune-label')].map((el) => el.textContent);
    const inOrder = ['Large', 'Middle', 'Small', 'Ancient', 'System prompt', 'Tools'];
    await waitFor(() => row('Large'));
    expect(labels()).toEqual(inOrder);
    const button = view.getByRole('button', { name: 'Remove Large' });
    fireEvent.click(button);
    // The same button turns into Undo, so focus stays on it.
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Undo removing Large'));
    expect(labels()).toEqual(inOrder);
  });

  test('says once that a summary replaced all of a prompt, and on each row when only some', async () => {
    const { view, row } = open([
      item('Old question', { kind: 'prompt', compacted: true }),
      item('Old log', { compacted: true }),
      item('Half', { turnId: 'turn-2', compacted: true }),
      item('Other half', { turnId: 'turn-2' }),
    ]);
    await waitFor(() => row('Half'));
    fireEvent.click(view.getByRole('button', { name: 'By Prompt' }));
    expect(view.getAllByRole('heading')[0]?.textContent).toBe('Old questionIn the summary');
    expect(within(row('Old log')).queryByText('In the summary')).toBeNull();
    within(row('Half')).getByText('In the summary');
  });

  test('groups by type, largest group first, and shows a few of each until asked for more', async () => {
    const { view, row } = open([
      item('Hello', { kind: 'reply', tokens: 50 }),
      ...Array.from({ length: 30 }, (_, n) => item(`Item ${n}`, { tokens: 1_000 - n })),
    ]);
    await waitFor(() => row('Item 0'));
    const headings = () => view.getAllByRole('heading').map((h) => h.textContent);
    expect(headings()).toEqual(['Tool3029.6k', 'Reply150', 'Always sent20k']);
    expect(view.queryByText('Item 5')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Show 20 More' }));
    row('Item 24');
    expect(view.queryByText('Item 25')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Show 5 More' }));
    row('Item 29');
    expect(view.queryByRole('button', { name: /^Show/ })).toBeNull();
  });

  test('a list of thousands mounts only the rows near the viewport', async () => {
    const { view, row } = open(
      Array.from({ length: 5_000 }, (_, n) => item(`Item ${n}`, { turnId: `turn-${n}` })),
    );
    await waitFor(() => row('Item 0'));
    fireEvent.click(view.getByRole('button', { name: 'By Prompt' }));
    const rows = view.container.querySelectorAll('.ura-prune-list > li');
    expect(rows.length).toBeLessThan(60);
    // A heading and a row for each, then what is always sent.
    expect(rows[0]?.getAttribute('aria-setsize')).toBe('10003');
  });

  test('the control waits for its change without losing focus', async () => {
    const { view, row } = open([item('One')]);
    await waitFor(() => row('One'));
    const control = view.getByRole('button', { name: 'Remove One' }) as HTMLButtonElement;
    control.focus();
    fireEvent.click(control);
    expect(control.getAttribute('aria-disabled')).toBe('true');
    expect(control.disabled).toBe(false);
    await waitFor(() => view.getByRole('button', { name: 'Undo removing One' }));
    await waitFor(() => expect(control.getAttribute('aria-disabled')).toBeNull());
    expect(document.activeElement).toBe(control);
  });

  test('removals in a row are all sent, one after another, and read back once', async () => {
    const { view, row, sent, lists } = open([item('One'), item('Two'), item('Three')]);
    await waitFor(() => row('One'));
    const before = lists();
    for (const name of ['One', 'Two', 'Two', 'Three']) {
      fireEvent.click(view.getByRole('button', { name: `Remove ${name}` }));
    }
    await waitFor(() => expect(view.getAllByRole('button', { name: /^Undo/ })).toHaveLength(3));
    expect(sent.map(([, input]) => (input as { eventId: string }).eventId)).toEqual([
      'One',
      'Two',
      'Three',
    ]);
    expect(lists()).toBe(before + 1);
  });

  test("measures the bar against the picked model's window until a turn reports one", async () => {
    const { view, row } = open([item('Log', { tokens: 10_000 })], false);
    await waitFor(() => row('Log'));
    expect(view.container.querySelector('.ura-prune-head')?.textContent).toContain('of 50k tokens');
    expect(view.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('20');
  });

  test('a row opens to the start of its text, one at a time, and leads to its message', async () => {
    const { view, row, previews, jumps } = open([
      item('`Big` **log**', { eventId: 'big', turnId: 'turn-1' }),
      item('Gone', { eventId: 'gone', turnId: 'turn-9' }),
    ]);
    await waitFor(() => row('Big log'));
    expect(previews).toEqual([]);
    const big = view.getByRole('button', { name: /^Big log/ });
    expect(big.textContent).toBe('Big log');
    fireEvent.click(big);
    await waitFor(() => within(row('Big log')).getByText('The start of big'));
    within(row('Big log')).getByText('15,480 characters');
    fireEvent.click(view.getByRole('button', { name: 'Go to Message' }));
    expect(jumps).toEqual(['turn-1']);
    fireEvent.click(view.getByRole('button', { name: /^Gone/ }));
    await waitFor(() => within(row('Gone')).getByText('The start of gone'));
    expect(big.getAttribute('aria-expanded')).toBe('false');
    // The chat does not show that message, so there is nowhere to go.
    expect(within(row('Gone')).queryByRole('button', { name: 'Go to Message' })).toBeNull();
    expect(previews).toEqual(['big', 'gone']);
  });

  test('an empty chat still shows how much room there is', async () => {
    const { view } = open([], false);
    await waitFor(() => view.getByText('of 50k tokens'));
    expect(view.container.querySelector('.ura-prune-head')).not.toBeNull();
    expect(view.queryByRole('button', { name: 'By Prompt' })).toBeNull();
  });

  test('a hidden pane reads nothing until it is shown', async () => {
    const { row, lists, setRunning, setHidden } = open([item('Big log')]);
    await waitFor(() => row('Big log'));
    setHidden(true);
    setRunning(true);
    setRunning(false);
    await Promise.resolve();
    expect(lists()).toBe(1);
    setHidden(false);
    await waitFor(() => expect(lists()).toBe(2));
    setRunning(true);
    await waitFor(() => expect(lists()).toBe(3));
  });
});
