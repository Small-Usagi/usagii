import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import { COMPACTION_SUMMARY_MAX_CHARS } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { createNoopChatIpc } from '../src/AppShell';
import {
  CompactingBlock,
  CompactionDivider,
  CompactionSummaryDoc,
  formatCompactingElapsed,
} from '../src/components/chat/timeline/ContextDividers';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession, parseRowsIntoTurns } from '../src/lib/chat-session';
import { createEngineIpc, GENUI_FRAME_EVENT, type PayloadOf } from '../src/lib/engine-ipc';

const T1 = '00000000-0000-4000-8000-0000000000c1';

function row(seq: number, kind: string, payload: Record<string, unknown>): CommittedRow {
  return {
    seq: String(seq),
    turnId: T1,
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

const compactedRow = (extra: Record<string, unknown>) =>
  row(2, 'context_compacted', {
    v: 1,
    kind: 'context_compacted',
    threadId: 'th',
    turnId: T1,
    sourceTokens: 48200,
    tokens: { system: 0, pinned: 400, tools: 600, history: 5000 },
    ...extra,
  });

const withI18n = (ui: () => unknown) =>
  render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>{ui() as never}</PrimitiveI18nProvider>
  ));

afterEach(cleanup);

describe('compaction summary hydration', () => {
  test('carries the summary, stage, model and who started it', () => {
    const [turn] = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go' }),
        compactedRow({
          summaryMd: '## Goal\nShip the dividers',
          summaryTruncated: true,
          stage: 'stage2',
          modelUsed: 'openrouter:qwen-small',
          manual: true,
        }),
      ],
      new Map(),
    );
    expect(turn?.compaction).toMatchObject({
      summaryMd: '## Goal\nShip the dividers',
      summaryTruncated: true,
      stage: 'stage2',
      modelUsed: 'openrouter:qwen-small',
      manual: true,
    });
  });

  test('older rows without a summary still hydrate, and bad fields are dropped', () => {
    const [turn] = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go' }),
        compactedRow({ summaryMd: '   ', stage: 'stage9', manual: 'yes' }),
      ],
      new Map(),
    );
    expect(turn?.compaction?.summaryMd).toBeUndefined();
    expect(turn?.compaction?.stage).toBeUndefined();
    expect(turn?.compaction?.manual).toBeUndefined();
    // Pinned is part of history (the checkpoint), so it is not added twice.
    expect(turn?.compaction?.keptTokens).toBe(5600);
  });

  test('a null marker payload is skipped instead of failing the thread', () => {
    const turns = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go' }),
        { seq: '2', turnId: T1, kind: 'context_compacted', payloadJson: 'null', createdAt: 2 },
        { seq: '3', turnId: T1, kind: 'handoff_event', payloadJson: 'null', createdAt: 3 },
      ],
      new Map(),
    );
    expect(turns[0]?.compaction).toBeUndefined();
    expect(turns[0]?.contextHandoff).toBeUndefined();
  });

  test('a summary over the cap is cut on hydrate', () => {
    const [turn] = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go' }),
        compactedRow({ summaryMd: 'x'.repeat(COMPACTION_SUMMARY_MAX_CHARS + 50) }),
      ],
      new Map(),
    );
    expect(turn?.compaction?.summaryMd?.length).toBe(COMPACTION_SUMMARY_MAX_CHARS);
  });
});

describe('CompactionDivider in-place summary and CompactionSummaryDoc', () => {
  const base = { sourceTokens: 48200, keptTokens: 6000, pinnedTokens: 400 };
  const withSummary = {
    ...base,
    summaryMd: '## Goal\n\nShip the dividers',
    stage: 'stage2' as const,
    modelUsed: 'openrouter:qwen-small',
    manual: true,
  };

  test('with no summary the line is a plain separator with nothing to open', () => {
    const { container } = withI18n(() => (
      <CompactionDivider compaction={base} onOpenSummary={() => {}} />
    ));
    expect(container.querySelector('[role="separator"]')).not.toBeNull();
    expect(container.querySelector('.ura-timeline-divider-toggle')).toBeNull();
    expect(container.querySelector('.ura-timeline-compaction-text')).toBeNull();
  });

  test('the label opens the summary in place, closed at first', () => {
    const { container, getByRole } = withI18n(() => <CompactionDivider compaction={withSummary} />);
    const toggle = getByRole('button', { name: /Context compacted/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Ship the dividers');
    fireEvent.click(toggle);
    flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const text = container.querySelector('.ura-timeline-compaction-text');
    expect(text?.textContent).toContain('Ship the dividers');
    expect(text?.textContent).toContain('Summarised by qwen-small');
    expect(toggle.getAttribute('aria-controls')).toBe(text?.id ?? null);
    // Nothing that opens the side panel without a handler, but Copy is there.
    expect(
      text?.querySelector('[aria-label="Open the compacted context in the side panel"]'),
    ).toBeNull();
    expect(text?.querySelector('[aria-label="Copy summary"]')).not.toBeNull();
  });

  test('the open summary offers the side panel as an icon button that shows when it is open', () => {
    const opened: unknown[] = [];
    const [active, setActive] = createSignal(false);
    const { getByRole } = withI18n(() => (
      <CompactionDivider
        compaction={withSummary}
        onOpenSummary={(c) => opened.push(c)}
        summaryActive={active()}
      />
    ));
    fireEvent.click(getByRole('button', { name: /Context compacted/ }));
    flush();
    const button = getByRole('button', { name: 'Open the compacted context in the side panel' });
    expect(button.textContent).toBe('');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(opened).toEqual([withSummary]);
    setActive(true);
    flush();
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  test('the side panel document shows who wrote it, the token change and the summary', () => {
    const { container } = withI18n(() => <CompactionSummaryDoc compaction={withSummary} />);
    const text = container.textContent ?? '';
    expect(text).toContain('Compacted context');
    expect(text).toContain('Summarised by qwen-small');
    expect(text).toContain('48.2k → 6.0k tokens');
    expect(text).toContain('You started it');
    expect(text).toContain('Ship the dividers');
  });

  test('while compacting, the side panel shows the summary as it is written', () => {
    const [live, setLive] = createSignal<{
      manual: boolean;
      startedAt: number;
      summaryMd?: string;
    }>({ manual: false, startedAt: 0 });
    const { container } = withI18n(() => <CompactionSummaryDoc compaction={null} live={live()} />);
    const doc = container.querySelector('.ura-compaction-summary');
    expect(doc?.getAttribute('data-live')).toBe('true');
    expect(doc?.getAttribute('aria-busy')).toBe('true');
    expect(container.textContent).toContain('Writing the summary…');
    expect(container.textContent).toContain('The summary shows here as it is written');
    expect(container.querySelector('.ura-compaction-summary-copy')).toBeNull();
    setLive({ manual: false, startedAt: 0, summaryMd: '## Goal\n\nShip the' });
    flush();
    expect(container.textContent).toContain('Ship the');
    expect(container.querySelector('.ura-compaction-summary-copy')).not.toBeNull();
  });

  test('a snapshot summary says no model was used, and a cut summary says so', () => {
    const { container } = withI18n(() => (
      <CompactionSummaryDoc
        compaction={{
          ...base,
          summaryMd: 'Facts',
          stage: 'stage1',
          modelUsed: 'deterministic-snapshot',
          summaryTruncated: true,
        }}
      />
    ));
    const text = container.textContent ?? '';
    expect(text).toContain('Built from the chat without a model');
    expect(text).not.toContain('You started it');
    expect(text).toContain('Shortened here to fit');
  });

  test('with no compaction chosen the side panel says where to open one', () => {
    const { container } = withI18n(() => <CompactionSummaryDoc compaction={null} />);
    expect(container.textContent).toContain('Open a summary from a Context compacted line');
  });
});

describe('CompactingBlock', () => {
  test('formats elapsed time', () => {
    expect(formatCompactingElapsed(0)).toBe('0:00');
    expect(formatCompactingElapsed(42_400)).toBe('0:42');
    expect(formatCompactingElapsed(3_725_000)).toBe('1:02:05');
    expect(formatCompactingElapsed(-5)).toBe('0:00');
  });

  test('a one-line live status row that says why it is running', () => {
    const { container, getByRole, unmount } = withI18n(() => (
      <CompactingBlock compaction={{ manual: false, startedAt: 1_000 }} now={() => 13_000} />
    ));
    const status = getByRole('status');
    expect(status.textContent).toContain('Compacting context…');
    expect(status.textContent).toContain('This chat got long');
    expect(container.textContent).toContain('0:12');
    expect(status.querySelector('button')).toBeNull();
    unmount();
    const manual = withI18n(() => (
      <CompactingBlock compaction={{ manual: true, startedAt: 0 }} now={() => 0} />
    ));
    expect(manual.getByRole('status').textContent).toContain('as you asked');
  });
});

describe('CompactingBlock streaming summary', () => {
  test('opens by itself when the first text arrives and streams it in place', () => {
    const [live, setLive] = createSignal<{
      manual: boolean;
      startedAt: number;
      summaryMd?: string;
    }>({
      manual: true,
      startedAt: 0,
    });
    const { container, getByRole } = withI18n(() => (
      <CompactingBlock compaction={live()} now={() => 0} onOpenSummary={() => {}} />
    ));
    const toggle = getByRole('button', { name: /Compacting context/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    setLive({ manual: true, startedAt: 0, summaryMd: '## Goal\n\nShip the' });
    flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const text = container.querySelector('.ura-timeline-compaction-text');
    expect(text?.getAttribute('data-streaming')).toBe('true');
    expect(text?.textContent).toContain('Ship the');
    expect(text?.textContent).toContain('Writing the summary…');
  });

  test('a reader who closes it keeps it closed as more text arrives', () => {
    const [live, setLive] = createSignal<{
      manual: boolean;
      startedAt: number;
      summaryMd?: string;
    }>({
      manual: false,
      startedAt: 0,
      summaryMd: 'First',
    });
    const { getByRole } = withI18n(() => <CompactingBlock compaction={live()} now={() => 0} />);
    const toggle = getByRole('button', { name: /Compacting context/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    flush();
    setLive({ manual: false, startedAt: 0, summaryMd: 'First and more' });
    flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  test('a closed choice holds for one compaction only', () => {
    const [live, setLive] = createSignal<{
      manual: boolean;
      startedAt: number;
      summaryMd?: string;
    }>({ manual: false, startedAt: 1, summaryMd: 'First' });
    const { getByRole } = withI18n(() => <CompactingBlock compaction={live()} now={() => 0} />);
    const toggle = getByRole('button', { name: /Compacting context/ });
    fireEvent.click(toggle);
    flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    setLive({ manual: false, startedAt: 2, summaryMd: 'Another thread' });
    flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  test('the side panel is an icon button under the live text', () => {
    let opened = 0;
    const { getByRole } = withI18n(() => (
      <CompactingBlock
        compaction={{ manual: true, startedAt: 0, summaryMd: 'Partial' }}
        now={() => 0}
        onOpenSummary={() => {
          opened += 1;
        }}
        summaryActive
      />
    ));
    const button = getByRole('button', {
      name: 'Watch the summary being written in the side panel',
    });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(getByRole('status').contains(button)).toBe(false);
    fireEvent.click(button);
    expect(opened).toBe(1);
  });
});

describe('chat-session live compaction', () => {
  test('running shows on the active thread, done clears it and reloads the thread', async () => {
    let push!: (payload: PayloadOf<'context.compaction.state'>) => void;
    let opens = 0;
    const noop = createNoopChatIpc();
    const session = createChatSession({
      ...noop,
      openThread: async (...args) => {
        opens += 1;
        return noop.openThread(...args);
      },
      subscribeCompaction: (listener) => {
        push = listener;
        return () => undefined;
      },
    });
    try {
      const tid = await session.createAndOpenThread('Long chat');
      expect(tid).toBeTruthy();
      expect(session.compactionInProgress()).toBeNull();
      push({ threadId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', state: 'running', manual: false });
      expect(session.compactionInProgress()).toBeNull();
      push({ threadId: tid as string, state: 'running', manual: true });
      expect(session.compactionInProgress()?.manual).toBe(true);
      const startedAt = session.compactionInProgress()?.startedAt;
      // Later running pushes carry the summary so far and keep when it started.
      await new Promise((r) => setTimeout(r, 5));
      push({ threadId: tid as string, state: 'running', manual: true, summaryMd: '## Goal' });
      expect(session.compactionInProgress()?.summaryMd).toBe('## Goal');
      expect(session.compactionInProgress()?.startedAt).toBe(startedAt as number);
      push({ threadId: tid as string, state: 'running', manual: true });
      expect(session.compactionInProgress()?.summaryMd).toBe('## Goal');
      const before = opens;
      push({ threadId: tid as string, state: 'done', manual: true });
      expect(session.compactionInProgress()).toBeNull();
      await Promise.resolve();
      expect(opens).toBeGreaterThan(before);
      push({ threadId: tid as string, state: 'running', manual: false });
      const afterDone = opens;
      push({ threadId: tid as string, state: 'failed', manual: false });
      expect(session.compactionInProgress()).toBeNull();
      await Promise.resolve();
      expect(opens).toBe(afterDone);
    } finally {
      session.dispose();
    }
  });

  test('subscribeCompaction deduplicates buffered replays exceeding 1,024 frames', () => {
    let emitFrame: ((raw: unknown) => void) | undefined;
    const ipc = createEngineIpc(
      async () => {
        throw new Error('no invoke');
      },
      async (event, handler) => {
        if (event === GENUI_FRAME_EVENT) emitFrame = handler;
        return () => undefined;
      },
    );

    const received: PayloadOf<'context.compaction.state'>[] = [];
    const unsubscribe = ipc.subscribeCompaction?.((payload) => {
      received.push(payload);
    });
    expect(emitFrame).toBeDefined();

    const runningCount = 1200;
    const frames: string[] = [];
    for (let i = 0; i < runningCount; i += 1) {
      frames.push(
        JSON.stringify({
          v: 1,
          id: `ccs-run-${i}`,
          type: 'context.compaction.state',
          payload: { threadId: T1, state: 'running', manual: true, summaryMd: `step ${i}` },
        }),
      );
    }
    frames.push(
      JSON.stringify({
        v: 1,
        id: 'ccs-done-final',
        type: 'context.compaction.state',
        payload: { threadId: T1, state: 'done', manual: true },
      }),
    );

    // First delivery from dedicated push socket, then full buffered replay from request socket.
    for (const frame of frames) emitFrame?.(frame);
    for (const frame of frames) emitFrame?.(frame);

    expect(received).toHaveLength(runningCount + 1);
    expect(received.filter((p) => p.state === 'done')).toHaveLength(1);
    unsubscribe?.();
  });
});
