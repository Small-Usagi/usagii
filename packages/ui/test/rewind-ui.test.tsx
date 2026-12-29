import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createRoot } from 'solid-js';
import { RewindDialog, rewindPromptLine } from '../src/components/chat/rewind/RewindDialog';
import { RewindUndoBanner } from '../src/components/chat/rewind/RewindUndoBanner';
import {
  createRewindActions,
  type RewindChoice,
  type RewindUndo,
} from '../src/components/chat/rewind/rewind-actions';
import { createRewindFlow } from '../src/components/shell/createRewindFlow';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';
import {
  createOrderedDraft,
  type OrderedDraftState,
  toPlainPrompt,
} from '../src/lib/ordered-draft';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

afterEach(cleanup);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const t = createI18n('en').t;

describe('RewindDialog', () => {
  const open = (hasDraft: boolean) => {
    const answers: (RewindChoice | null)[] = [];
    const view = render(() => (
      <RewindDialog
        question={{ turnId: 'turn-1', prompt: 'Fix it', messages: 2, hasDraft }}
        onAnswer={(choice) => answers.push(choice)}
      />
    ));
    return { view, answers };
  };

  test('Files Only is preselected and never touches the composer', () => {
    const { view, answers } = open(false);
    expect(view.queryByRole('checkbox')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    expect(answers).toEqual([{ scope: 'code', restorePrompt: false, messages: 2 }]);
  });

  test('Files + Conversation restores the prompt by default', async () => {
    const { view, answers } = open(false);
    fireEvent.click(view.getByRole('radio', { name: 'Files + Conversation' }));
    await settle();
    expect(view.container.textContent).toContain('Also takes back 2 messages.');
    const box = view.getByRole('checkbox', { name: 'Restore prompt to composer' });
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    expect(answers).toEqual([{ scope: 'both', restorePrompt: true, messages: 2 }]);
  });

  test('a draft is only replaced when the box is ticked', async () => {
    const { view, answers } = open(true);
    fireEvent.click(view.getByRole('radio', { name: 'Files + Conversation' }));
    await settle();
    const box = view.getByRole('checkbox', { name: 'Replace my draft with this prompt' });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(view.getByRole('button', { name: 'Rewind' }));
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(answers).toEqual([{ scope: 'both', restorePrompt: false, messages: 2 }, null]);
  });

  test('the message is shown on one line, cut when long', () => {
    expect(rewindPromptLine('a\n\n b')).toBe('a b');
    expect(rewindPromptLine('x'.repeat(200))).toBe(`${'x'.repeat(140)}…`);
  });
});

test('RewindUndoBanner says what happened and undoes once pressed', () => {
  let undone = 0;
  const view = render(() => (
    <RewindUndoBanner text="Rewound 3 files." note="1 file left." onUndo={() => (undone += 1)} />
  ));
  expect(view.getByRole('status').textContent).toContain('Rewound 3 files. 1 file left.');
  fireEvent.click(view.getByRole('button', { name: 'Undo Rewind' }));
  expect(undone).toBe(1);
});

const rewound = (over: Partial<PayloadOf<'turn.rewind.result'>> = {}) =>
  ({
    threadId: 'thread-1',
    turnId: 'turn-1',
    rewound: true,
    outcome: 'completed',
    restoredFiles: [],
    removedFiles: [],
    skippedFiles: [],
    restoredCount: 2,
    removedCount: 1,
    skippedCount: 0,
    truncated: false,
    keptCount: 1,
    scope: 'both',
    turnsIncluded: 2,
    undoId: 'undo-1',
    restoredPrompt: { prompt: 'Old message', parts: [] },
    ...over,
  }) as PayloadOf<'turn.rewind.result'>;

function actionsWith(result: PayloadOf<'turn.rewind.result'>, draftText = 'my draft') {
  const [draft, setDraft] = createSignal<OrderedDraftState>(createOrderedDraft(draftText));
  const [undo, setUndo] = createSignal<RewindUndo | null>(null);
  const [turns, setTurns] = createSignal<readonly Partial<HydratedTurn>[]>([]);
  const threads: string[] = [];
  const session = {
    activeThread: () => ({ threadId: 'thread-1', turns: turns() }),
    updateDraftForThread: (
      threadId: string,
      change: (prev: OrderedDraftState) => OrderedDraftState,
    ) => {
      threads.push(threadId);
      setDraft(change(draft()));
    },
  } as unknown as ChatSession;
  const choice: RewindChoice = { scope: 'both', restorePrompt: true, messages: 2 };
  const actions = createRoot(() =>
    createRewindActions({
      t,
      session,
      confirmRewind: () => async () => choice,
      onRewindTurn: () => async () => {
        if (result.undoId) setUndo({ undoId: result.undoId, turnId: 'turn-1', scope: 'both' });
        return result;
      },
      undo,
      onUndoRewind: () => async () => {
        setUndo(null);
        return {
          ...rewound(),
          targetTurnId: 'turn-1',
          undone: true,
        } as unknown as PayloadOf<'turn.rewind.undo.result'>;
      },
    }),
  );
  return { actions, draft: () => toPlainPrompt(draft()), setDraft, setUndo, setTurns, threads };
}

describe('createRewindActions', () => {
  test('restores the prompt, names the counts, and undo brings the earlier draft back', async () => {
    const run = actionsWith(rewound());
    await run.actions.rewind('turn-1');
    expect(run.draft()).toBe('Old message');
    expect(run.threads).toEqual(['thread-1']);
    expect(run.actions.banner()).toEqual({
      text: 'Rewound 3 files and 2 messages.',
      note: '1 file was left as it is.',
    });
    await run.actions.undoRewind();
    expect(run.draft()).toBe('my draft');
    expect(run.actions.banner()).toBeNull();
  });

  test('undo leaves a restored prompt alone once it was edited', async () => {
    const run = actionsWith(rewound());
    await run.actions.rewind('turn-1');
    run.setDraft(createOrderedDraft('Old message, but better'));
    await run.actions.undoRewind();
    expect(run.draft()).toBe('Old message, but better');
  });

  test('without a restored prompt the draft stays, and a running turn hides the banner', async () => {
    const { restoredPrompt: _none, ...rest } = rewound({ restoredCount: 0, removedCount: 0 });
    const run = actionsWith(rest as PayloadOf<'turn.rewind.result'>);
    await run.actions.rewind('turn-1');
    expect(run.draft()).toBe('my draft');
    expect(run.actions.banner()?.text).toBe('Rewound 2 messages.');
    run.setTurns([{ status: 'open' }]);
    expect(run.actions.banner()).toBeNull();
  });

  test('after a restart the banner says what was rewound, without counts', () => {
    const run = actionsWith(rewound());
    run.setUndo({ undoId: 'older', turnId: 'turn-1', scope: 'code' });
    expect(run.actions.banner()).toEqual({ text: 'Your files were rewound.' });
  });
});

describe('createRewindFlow', () => {
  const flowWith = () => {
    const [threadId, setThreadId] = createSignal<string | null>('thread-1');
    const lists: string[] = [];
    const sent: unknown[] = [];
    const undo: RewindUndo = { undoId: 'undo-1', turnId: 'turn-2', scope: 'code' };
    const chatSession = {
      activeThreadId: threadId,
      activeThread: () => ({
        threadId: threadId(),
        turns: ['turn-1', 'turn-2', 'turn-3'].map((turnId) => ({
          turnId,
          prompt: `Prompt of ${turnId}`,
          status: 'completed',
        })),
      }),
      currentDraft: () => createOrderedDraft('typed'),
      rewindTurn: async (...args: unknown[]) => {
        sent.push(args);
        return rewound();
      },
    } as unknown as ChatSession;
    const root = createRoot((dispose) => ({
      dispose,
      flow: createRewindFlow({
        chatSession,
        chatIpc: {
          listCheckpoints: async (id) => {
            lists.push(id);
            return { threadId: id, turnIds: ['turn-2'], ...(id === 'thread-1' ? { undo } : {}) };
          },
        },
      }),
    }));
    return { ...root, setThreadId, lists, sent, undo };
  };

  test('asks with the prompt, the messages it takes back and whether a draft is open', async () => {
    const { flow, dispose, sent } = flowWith();
    const answer = flow.confirmRewind('turn-2');
    await settle();
    expect(flow.pendingRewind()).toMatchObject({
      turnId: 'turn-2',
      prompt: 'Prompt of turn-2',
      messages: 2,
      hasDraft: true,
    });
    const choice: RewindChoice = { scope: 'both', restorePrompt: false, messages: 2 };
    flow.settleRewindConfirm(choice);
    expect(await answer).toBe(choice);
    await flow.rewindTurn('turn-2', choice, 'thread-1');
    expect(sent).toEqual([
      ['turn-2', { scope: 'both', restorePromptToComposer: false }, 'thread-1'],
    ]);
    dispose();
  });

  test('a newer question and a thread switch both answer the open one with no', async () => {
    const { flow, dispose, setThreadId } = flowWith();
    await settle();
    const first = flow.confirmRewind('turn-1');
    const second = flow.confirmRevertFile('src/a.ts');
    expect(await first).toBeNull();
    setThreadId('thread-2');
    expect(await second).toBe(false);
    expect(flow.pendingRewind()).toBeNull();
    dispose();
  });

  test('undo belongs to the open thread', async () => {
    const { flow, dispose, setThreadId, undo } = flowWith();
    await waitFor(() => expect(flow.rewindUndo()).toEqual(undo));
    expect([...(flow.checkpointTurnIds() ?? [])]).toEqual(['turn-2']);
    setThreadId('thread-2');
    await settle();
    expect(flow.rewindUndo()).toBeNull();
    dispose();
  });
});
