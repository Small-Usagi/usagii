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

function open(start: readonly ContextItem[]) {
  let items = [...start];
  let appliedMode: 'next_turn' | 'pending_reseed' = 'next_turn';
  let answer: Partial<PayloadOf<'context.exclusion.result'>> = { outcome: 'excluded' };
  const calls: [string, unknown][] = [];
  const [threadId, setThreadId] = createSignal<string | null>('thread-1');
  const [running, setRunning] = createSignal(false);
  const set = (eventId: string, exclusion: ContextItem['exclusion']): void => {
    items = items.map((i) => (i.eventId === eventId ? { ...i, exclusion } : i));
  };
  const ipc: ContextItemsIpc = {
    listItems: async (id) => {
      const active = items.filter((i) => i.exclusion?.state === 'active');
      return {
        threadId: id,
        items: id === 'thread-1' ? items : [],
        truncated: false,
        totalTokens: items.reduce((n, i) => n + i.tokens, 0),
        prunedTokens: active.reduce((n, i) => n + (i.exclusion?.tokensSaved ?? 0), 0),
        stagedTokens: 0,
        appliedMode,
        reseedTokens: 12_000,
      };
    },
    excludeItem: async (input) => {
      calls.push(['exclude', input]);
      if (answer.outcome === 'excluded') {
        const state = input.applyNow ? 'active' : (answer.state ?? 'active');
        set(input.eventId, { ...excluded(state), recallPolicy: input.recallPolicy });
        if (state === 'active') appliedMode = 'pending_reseed';
      }
      return { ...input, ...answer } as PayloadOf<'context.exclusion.result'>;
    },
    restoreItem: async (input) => {
      calls.push(['restore', input]);
      set(input.eventId, null);
      return { ...input, outcome: 'restored' } as PayloadOf<'context.exclusion.result'>;
    },
    reseed: async (id) => {
      calls.push(['reseed', id]);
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
      contextUsage: usage,
    },
    { turnId: 'turn-2', status: 'completed' as const },
  ];
  const view = render(() => (
    <ContextInspectorPane
      chat={{ threadId, turns }}
      contextSession={{ items: ipc, lastCompaction: () => null }}
    />
  ));
  const row = (label: string): HTMLElement =>
    view.getByText(label).closest('.ura-prune-item') as HTMLElement;
  return {
    view,
    calls,
    row,
    setThreadId,
    setRunning,
    answer: (next: typeof answer) => (answer = { outcome: 'excluded', ...next }),
  };
}

describe('ContextInspectorPane', () => {
  test('groups items by message and counts the system prompt and tools', async () => {
    const { view, row } = open([item('Prompt'), item('Later', { turnId: 'turn-2' })]);
    await waitFor(() => row('Prompt'));
    expect(view.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'First Message',
      'Message 2',
    ]);
    expect(view.container.querySelector('.ura-prune-head')?.textContent).toContain('22k');
    expect(view.container.querySelector('.ura-prune-head')?.textContent).toContain(
      'of 200k tokens',
    );
  });

  test('prunes an item, offers the new session, and undoes', async () => {
    const { view, row, calls } = open([item('Big log')]);
    await waitFor(() => row('Big log'));
    fireEvent.click(view.getByRole('button', { name: 'Prune Big log' }));
    await waitFor(() => within(row('Big log')).getByText('Saves ~980 tok'));
    expect(calls[0]?.[1]).toMatchObject({ threadId: 'thread-1', eventId: 'Big log', partKey: '' });
    expect(view.container.textContent).toContain('up to 12k tokens of this chat');
    fireEvent.click(view.getByRole('button', { name: 'Apply & Re-seed Session' }));
    await waitFor(() => view.getByText('Applied. Your next message starts the new session.'));
    fireEvent.click(within(row('Big log')).getByRole('button', { name: 'Undo' }));
    await waitFor(() => view.getByRole('button', { name: 'Prune Big log' }));
    expect(calls.map(([name]) => name)).toEqual(['exclude', 'reseed', 'restore']);
  });

  test('blocks and allows looking up a pruned item, and pruning it now keeps the choice', async () => {
    const { view, row, calls, answer } = open([item('Old file')]);
    await waitFor(() => row('Old file'));
    expect(view.queryByRole('button', { name: 'Block Lookup' })).toBeNull();
    answer({ state: 'staged' });
    fireEvent.click(view.getByRole('button', { name: 'Prune Old file' }));
    fireEvent.click(await view.findByRole('button', { name: 'Block Lookup' }));
    await waitFor(() => within(row('Old file')).getByText('Lookup blocked'));
    fireEvent.click(view.getByRole('button', { name: 'Prune Now Anyway' }));
    await waitFor(() => within(row('Old file')).getByText('Saves ~980 tok'));
    fireEvent.click(view.getByRole('button', { name: 'Allow Lookup' }));
    await waitFor(() => expect(view.queryByText('Lookup blocked')).toBeNull());
    expect(calls.map(([, input]) => (input as { recallPolicy: string }).recallPolicy)).toEqual([
      'allow_recall',
      'block_recall',
      'block_recall',
      'allow_recall',
    ]);
  });

  test('a pruned item that a summary replaced has one lookup control and no undo', async () => {
    const { view, row, calls } = open([
      item('Old log', { compacted: true, exclusion: excluded('active') }),
      item('Old talk', { compacted: true }),
    ]);
    await waitFor(() => row('Old log'));
    const names = view.getAllByRole('button').map((button) => button.textContent);
    expect(names.filter((name) => name === 'Block Lookup')).toHaveLength(1);
    expect(within(row('Old talk')).queryAllByRole('button')).toEqual([]);
    expect(within(row('Old log')).queryByRole('button', { name: 'Undo' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Block Lookup' }));
    await waitFor(() => within(row('Old log')).getByText('Lookup blocked'));
    expect(calls).toMatchObject([['exclude', { recallPolicy: 'block_recall' }]]);
  });

  test('a staged item says what it avoids and can be pruned at once', async () => {
    const { view, row, calls, answer } = open([item('Old file')]);
    await waitFor(() => row('Old file'));
    answer({
      state: 'staged',
      impact: {
        recommendation: 'stage_for_cold',
        netDeltaTokens: -10,
        cacheBustSuffixTokens: 41_000,
      },
    });
    fireEvent.click(view.getByRole('button', { name: 'Prune Old file' }));
    await waitFor(() => view.getByText('Staged — avoids 41k-tok cache bust'));
    expect(view.container.textContent).toContain('1 staged. It goes out with');
    expect(view.queryByRole('button', { name: 'Apply & Re-seed Session' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Prune Now Anyway' }));
    await waitFor(() => view.getByText('Saves ~980 tok'));
    expect(calls[1]?.[1]).toMatchObject({ applyNow: true });
  });

  test('pinned items and the first message ask before they go', async () => {
    const { view, row, calls } = open([
      item('The goal', { kind: 'prompt', rootGoal: true }),
      item('The plan', { kind: 'plan', pinned: true }),
    ]);
    await waitFor(() => row('The goal'));
    fireEvent.click(view.getByRole('button', { name: 'Prune The plan' }));
    await waitFor(() => view.getByText('This item is pinned.'));
    fireEvent.click(view.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(view.queryByText('This item is pinned.')).toBeNull());
    fireEvent.click(view.getByRole('button', { name: 'Prune The goal' }));
    await waitFor(() => view.getByText('This message says what the chat is for.'));
    expect(calls).toEqual([]);
    fireEvent.click(view.getByRole('button', { name: 'Prune It Anyway' }));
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
    expect(within(row('shot.png')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('Ancient')).queryAllByRole('button')).toHaveLength(0);
    expect(view.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
  });

  test('a running turn holds the new session back, and another chat clears the list', async () => {
    const { view, row, setRunning, setThreadId } = open([item('Big log')]);
    await waitFor(() => row('Big log'));
    fireEvent.click(view.getByRole('button', { name: 'Prune Big log' }));
    const apply = await waitFor(() =>
      view.getByRole('button', { name: 'Apply & Re-seed Session' }),
    );
    setRunning(true);
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(true));
    setThreadId('thread-2');
    await waitFor(() => view.getByText('Send a message to see what fills the context.'));
  });
});
