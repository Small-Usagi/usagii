import './setup-dom';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import type { CommittedRow, PendingApprovalItem } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { SideChatPane } from '../src/components/chat/SideChatPane';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession } from '../src/lib/chat-session';
import type { ChatSessionIpc } from '../src/lib/engine-ipc';
import { createNoopChatIpc } from '../src/lib/noop-ipc';
import type { PassageAnchor } from '../src/lib/passage-anchor';
import { createSideThreadStore } from '../src/lib/side-thread';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

const TID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const ANCHOR: PassageAnchor = {
  messageId: 'm-1',
  revision: 1,
  partOrdinal: 0,
  utf16Start: 0,
  utf16End: 26,
  text: 'The row always sums to 1',
  prefix: '',
  suffix: '',
};

interface FakeState {
  rows: CommittedRow[];
  deltas: Array<{ startByte: number; text: string }>;
  sent: Array<Parameters<ChatSessionIpc['sendTurn']>[0]>;
  stopped: string[];
  responded: Array<{ threadId: string; requestId: string; decision: string }>;
  pending: PendingApprovalItem[];
  createdTitles: string[];
  title: string;
}

const row = (
  seq: number,
  kind: string,
  turnId: string,
  payload: Record<string, unknown>,
): CommittedRow =>
  ({
    seq: String(seq),
    turnId,
    kind,
    presetId: 'builder',
    presetVersion: 1,
    createdAt: seq,
    payloadJson: JSON.stringify(payload),
  }) as CommittedRow;

function createFakeIpc(): { ipc: ChatSessionIpc; state: FakeState } {
  const state: FakeState = {
    rows: [],
    deltas: [],
    sent: [],
    stopped: [],
    responded: [],
    pending: [],
    createdTitles: [],
    title: 'Parallel chat',
  };
  const base = createNoopChatIpc();
  const ipc: ChatSessionIpc = {
    ...base,
    async createThread(title) {
      state.createdTitles.push(title);
      return { threadId: TID, turnId: null, firstSeq: '0', lastSeq: '0' };
    },
    async openThread(threadId) {
      return {
        threadId,
        title: state.title,
        archived: false,
        pinned: false,
        rows: state.rows,
        nextAfterSeq: null,
      };
    },
    async sendTurn(input) {
      state.sent.push(input);
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.started', TURN, {
          prompt: input.prompt,
          model: 'claude-sonnet-4-5',
        }),
      ];
      return { threadId: input.threadId, turnId: TURN, firstSeq: '1', lastSeq: '1' };
    },
    async getTurnDisplay(threadId, turnId) {
      const delta = state.deltas.shift();
      return {
        threadId,
        turnId,
        batch: delta ? 1 : 0,
        committedSeq: null,
        delivery: delta
          ? { kind: 'delta' as const, startByte: delta.startByte, text: delta.text }
          : { kind: 'unchanged' as const },
      };
    },
    async listApprovals() {
      return state.pending;
    },
    async stopTurn(threadId, turnId) {
      state.stopped.push(turnId);
      state.rows = [
        ...state.rows,
        row(state.rows.length + 1, 'turn.ended', TURN, { status: 'stopped' }),
      ];
      return { threadId, turnId, firstSeq: '2', lastSeq: '2' };
    },
    async respondApproval(input) {
      state.responded.push({
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
      });
      return { ...input, applied: true };
    },
  };
  return { ipc, state };
}

afterEach(() => cleanup());

function renderWithI18n(ui: () => JSX.Element) {
  const i18n = createI18n('en');
  return render(() => <PrimitiveI18nProvider i18n={i18n}>{ui()}</PrimitiveI18nProvider>);
}

describe('SideChatPane with a quote', () => {
  test('opens the thread, shows the collapsible quote card, prefixes the first send and strips it from the bubble', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    let promoted = 0;
    let cleared = 0;
    const { container, getByPlaceholderText, getByRole } = renderWithI18n(() => (
      <SideChatPane
        store={store}
        anchor={ANCHOR}
        onPromote={() => {
          promoted += 1;
        }}
        onClear={() => {
          cleared += 1;
        }}
      />
    ));
    try {
      await waitFor(() => expect(state.createdTitles).toEqual(['Side Chat']));
      const section = container.querySelector('section.ura-sidechat');
      expect(section?.getAttribute('data-sidechat-quote')).toBe('true');
      expect(section?.hasAttribute('data-sidechat-variant')).toBe(false);
      expect(container.querySelector('.ura-sidechat-title')?.textContent).toBe('Side Chat');
      expect(container.querySelector('.ura-sidechat-quote-text')?.textContent).toBe(ANCHOR.text);
      expect(container.querySelector('.ura-sidechat-head-icon')).not.toBeNull();
      expect(container.textContent).toContain(
        'Ask a side question. Answers stay in this side chat.',
      );
      // The full composer either way: the note and a two-row box, no compact variant.
      expect(container.textContent).toContain('Side answers stay in this side chat');
      const box = container.querySelector('.ura-sidechat-composer-input');
      expect(box?.getAttribute('rows')).toBe('2');
      expect(box?.hasAttribute('data-compact')).toBe(false);
      // Without onRemoveQuote the quote card has no Remove quote action.
      expect(container.querySelector('[aria-label="Remove quote"]')).toBeNull();

      fireEvent.click(getByRole('button', { name: 'Collapse Quoted from Main' }));
      expect(container.querySelector('.ura-sidechat-quote')?.getAttribute('data-collapsed')).toBe(
        'true',
      );

      const input = getByPlaceholderText('Ask a side question…') as HTMLTextAreaElement;
      fireEvent.input(input, { target: { value: 'Why does it sum to 1?' } });
      fireEvent.click(getByRole('button', { name: 'Send' }));
      expect(state.sent).toHaveLength(1);
      expect(state.sent[0]?.prompt).toBe(`> ${ANCHOR.text}\n\nWhy does it sum to 1?`);

      await waitFor(() => {
        const bubble = container.querySelector('.ura-chat-user-bubble');
        expect(bubble?.textContent).toBe('Why does it sum to 1?');
      });

      state.deltas.push({ startByte: 0, text: 'Because it is pinned.' });
      await waitFor(() =>
        expect(container.querySelector('.ura-chat-markdown')?.textContent).toContain(
          'Because it is pinned.',
        ),
      );

      fireEvent.click(getByRole('button', { name: 'Stop' }));
      await waitFor(() => expect(state.stopped).toEqual([TURN]));

      // Header actions are IconButton primitives with accessible names.
      const promote = getByRole('button', { name: 'Promote to session' });
      const clear = getByRole('button', { name: 'Clear chat' });
      expect(promote.classList.contains('ura-icon-pressable')).toBe(true);
      expect(clear.classList.contains('ura-icon-pressable')).toBe(true);
      fireEvent.click(promote);
      fireEvent.click(clear);
      expect(promoted).toBe(1);
      expect(cleared).toBe(1);
    } finally {
      store.dispose();
    }
  });

  test('Remove quote unpins the passage and keeps the thread', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    const [anchor, setAnchor] = createSignal<PassageAnchor | null>(ANCHOR);
    let removed = 0;
    const { container, getByRole, getByPlaceholderText } = renderWithI18n(() => (
      <SideChatPane
        store={store}
        anchor={anchor()}
        onRemoveQuote={() => {
          removed += 1;
          setAnchor(null);
        }}
      />
    ));
    try {
      await waitFor(() => expect(store.threadId()).toBe(TID));
      const remove = getByRole('button', { name: 'Remove quote' });
      expect(remove.classList.contains('ura-icon-pressable')).toBe(true);
      fireEvent.click(remove);
      flush();
      expect(removed).toBe(1);
      expect(container.querySelector('.ura-sidechat-quote')).toBeNull();
      expect(
        container.querySelector('section.ura-sidechat')?.hasAttribute('data-sidechat-quote'),
      ).toBe(false);
      // Same thread, and the next first send no longer carries the passage.
      expect(store.threadId()).toBe(TID);
      expect(state.createdTitles).toHaveLength(1);
      const input = getByPlaceholderText('Ask a side question…') as HTMLTextAreaElement;
      fireEvent.input(input, { target: { value: 'Plain question' } });
      fireEvent.click(getByRole('button', { name: 'Send' }));
      expect(state.sent[0]?.prompt).toBe('Plain question');
    } finally {
      store.dispose();
    }
  });

  test('renders pending approvals and answers through the store', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    state.pending = [
      {
        requestId: 'req-7',
        threadId: TID,
        turnId: TURN,
        toolCallId: 'tc-1',
        toolKey: 'run_shell',
        title: 'Run shell command',
        toolKind: 'execute',
      } as unknown as PendingApprovalItem,
    ];
    const { container, getByRole } = renderWithI18n(() => (
      <SideChatPane store={store} anchor={ANCHOR} />
    ));
    try {
      await waitFor(() => expect(container.querySelector('.ura-sa-sc-approval')).not.toBeNull());
      expect(container.textContent).toContain('Run shell command');
      fireEvent.click(getByRole('button', { name: 'Allow' }));
      await waitFor(() =>
        expect(state.responded).toEqual([
          { threadId: TID, requestId: 'req-7', decision: 'allow_once' },
        ]),
      );
      fireEvent.click(getByRole('button', { name: 'Decline' }));
      await waitFor(() =>
        expect(state.responded[1]).toEqual({
          threadId: TID,
          requestId: 'req-7',
          decision: 'reject_once',
        }),
      );
    } finally {
      store.dispose();
    }
  });
});

describe('SideChatPane live status pill', () => {
  test('shows while the model works and hides while its turn waits for an approval', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    const { container, getByPlaceholderText, getByRole } = renderWithI18n(() => (
      <SideChatPane store={store} anchor={ANCHOR} />
    ));
    const pill = () => container.querySelector('[data-live-status-pill="true"]');
    try {
      await waitFor(() => expect(store.threadId()).toBe(TID));
      fireEvent.input(getByPlaceholderText('Ask a side question…'), { target: { value: 'Hi' } });
      fireEvent.click(getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(pill()).not.toBeNull());

      state.pending = [
        {
          requestId: 'req-8',
          threadId: TID,
          turnId: TURN,
          toolCallId: 'tc-2',
          toolKey: 'run_shell',
          title: 'Run shell command',
          toolKind: 'execute',
        } as unknown as PendingApprovalItem,
      ];
      await waitFor(() => expect(container.querySelector('.ura-sa-sc-approval')).not.toBeNull());
      expect(pill()).toBeNull();
    } finally {
      store.dispose();
    }
  });
});

describe('SideChatPane without a quote', () => {
  test('shows the Side chat title, supports attachments, sandboxed permissions, context view, promote, and clear', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    const { createSideModelSelection } = await import('../src/lib/side-thread');
    const modelSelection = createSideModelSelection({
      route: 'acp',
      modelId: 'claude-sonnet-4-5',
      permission: 'ask',
    });
    let cleared = 0;
    let promoted = 0;
    const { container, getByPlaceholderText, getByRole } = renderWithI18n(() => (
      <SideChatPane
        store={store}
        modelSelection={modelSelection}
        pickFile={async () => 'src/auth.ts'}
        onPromote={() => {
          promoted += 1;
        }}
        onClear={() => {
          cleared += 1;
          store.reset();
        }}
      />
    ));
    try {
      await waitFor(() => expect(state.createdTitles).toEqual(['Side Chat']));
      expect(container.querySelector('.ura-sidechat-quote')).toBeNull();
      expect(
        container.querySelector('section.ura-sidechat')?.hasAttribute('data-sidechat-quote'),
      ).toBe(false);
      expect(container.querySelector('.ura-sidechat-title')?.textContent).toBe('Side Chat');
      expect(container.querySelector('.ura-sidechat-head-icon')).not.toBeNull();

      // Promote and Clear start disabled when empty.
      expect(
        (getByRole('button', { name: 'Promote to session' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect((getByRole('button', { name: 'Clear chat' }) as HTMLButtonElement).disabled).toBe(
        true,
      );

      // Switch sandboxed permission to Ask every time.
      fireEvent.click(getByRole('button', { name: 'Permissions' }));
      fireEvent.click(getByRole('menuitemradio', { name: /Ask every time/i }));
      expect(modelSelection.permission()).toBe('always');

      // Attach a file via the composer attach menu.
      fireEvent.click(getByRole('button', { name: 'Attach or link' }));
      fireEvent.click(getByRole('menuitem', { name: /Attach file/i }));
      await waitFor(() => expect(container.textContent).toContain('auth.ts'));

      // Open the interactive Context View popover and verify it lists the attachment.
      fireEvent.click(getByRole('button', { name: 'Side chat context' }));
      const dialog = document.body.querySelector('.ura-sidechat-ctx-popover');
      // Its anchor is the button on the page, not a copy of the toolbar that was thrown away.
      const contextButton = getByRole('button', { name: 'Side chat context' });
      const focused = spyOn(contextButton, 'focus');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(focused).toHaveBeenCalled();
      fireEvent.click(contextButton);
      expect(dialog?.textContent).toContain('auth.ts');

      // Send a message with the attached file and verify permission + parts are forwarded.
      const input = getByPlaceholderText('Ask a side question…') as HTMLTextAreaElement;
      fireEvent.input(input, { target: { value: 'Review auth.ts' } });
      fireEvent.click(getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(state.sent).toHaveLength(1));
      expect(state.sent[0]?.permission).toBe('always');
      expect(state.sent[0]?.parts?.length).toBeGreaterThanOrEqual(2);

      // Promote and Clear become enabled once the sent turn hydrates.
      await waitFor(() =>
        expect(
          (getByRole('button', { name: 'Promote to session' }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      fireEvent.click(getByRole('button', { name: 'Promote to session' }));
      expect(promoted).toBe(1);

      fireEvent.click(getByRole('button', { name: 'Clear chat' }));
      expect(cleared).toBe(1);
      await waitFor(() => expect(state.createdTitles.length).toBe(2));
    } finally {
      store.dispose();
    }
  });
});

describe('SideChatPane reactive wiring', () => {
  test('keeps each turn row mounted when the store re-hydrates its turns', async () => {
    const SECOND_TURN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    state.rows = [
      row(1, 'turn.started', TURN, { prompt: 'First question', model: 'claude-sonnet-4-5' }),
      row(2, 'turn.ended', TURN, { status: 'completed' }),
    ];
    const { container } = renderWithI18n(() => <SideChatPane store={store} />);
    try {
      await waitFor(() => expect(container.querySelectorAll('.ura-sidechat-turn').length).toBe(1));
      const firstRow = container.querySelector('.ura-sidechat-turn');

      // A later turn lands and the store re-reads every row: the parser hands back new turn objects.
      state.rows = [
        ...state.rows,
        row(3, 'turn.started', SECOND_TURN, {
          prompt: 'Second question',
          model: 'claude-sonnet-4-5',
        }),
        row(4, 'turn.ended', SECOND_TURN, { status: 'completed' }),
      ];
      await store.respondApproval('req-none', 'reject_once');

      expect(container.querySelectorAll('.ura-sidechat-turn').length).toBe(2);
      expect(container.querySelector('.ura-sidechat-turn')).toBe(firstRow);
    } finally {
      store.dispose();
    }
  });

  test('shows the sandboxed model capsule as soon as a session is available', async () => {
    const { ipc } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    const [session, setSession] = createSignal<ChatSession>();
    const { container } = renderWithI18n(() => <SideChatPane store={store} session={session()} />);
    try {
      expect(container.querySelector('.ura-cmp-capsule')).toBeNull();
      setSession({
        route: () => 'acp',
        selectedHarnessId: () => null,
        modelId: () => 'claude-sonnet-4-5',
        providerId: () => null,
        effort: () => 'medium',
        permission: () => 'ask',
        harnesses: () => [],
        harnessPicker: () => ({ order: [], hidden: [] }),
        isLocalFavorite: () => false,
        setLocalFavorite: () => undefined,
      } as unknown as ChatSession);
      flush();
      expect(container.querySelector('.ura-cmp-capsule')).not.toBeNull();
    } finally {
      store.dispose();
    }
  });

  test('does not auto-open a new thread when store.autoOpenSuspended() is true', async () => {
    const { ipc, state } = createFakeIpc();
    const store = createSideThreadStore(ipc, { pollIntervalMs: 5, completionRecheckMs: 20 });
    store.reset({ suspendAutoOpen: true });
    renderWithI18n(() => <SideChatPane store={store} />);
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(state.createdTitles).toHaveLength(0);
    } finally {
      store.dispose();
    }
  });
});
