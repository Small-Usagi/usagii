import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import { COMPACTION_SUMMARY_MAX_CHARS } from '@usagii/shared';
import { createNoopChatIpc } from '../src/AppShell';
import {
  CompactingBlock,
  CompactionDivider,
  formatCompactingElapsed,
} from '../src/components/chat/timeline/ContextDividers';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession, parseRowsIntoTurns } from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';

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

describe('CompactionDivider summary panel', () => {
  const base = { sourceTokens: 48200, keptTokens: 6000, pinnedTokens: 400 };

  test('no View summary button when the row has no summary', () => {
    const { container } = withI18n(() => <CompactionDivider compaction={base} />);
    expect(container.querySelector('.ura-timeline-compaction-toggle')).toBeNull();
  });

  test('View summary opens the document, which mounts only once opened', () => {
    const { container, getByRole } = withI18n(() => (
      <CompactionDivider
        compaction={{
          ...base,
          summaryMd: '## Goal\n\nShip the dividers',
          stage: 'stage2',
          modelUsed: 'openrouter:qwen-small',
          manual: true,
        }}
      />
    ));
    const toggle = getByRole('button', { name: 'View summary' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const panel = container.querySelector('.ura-timeline-compaction-panel');
    expect(panel?.getAttribute('data-open')).toBe('false');
    expect(panel?.textContent).not.toContain('Ship the dividers');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain('Hide summary');
    expect(panel?.getAttribute('data-open')).toBe('true');
    expect(panel?.textContent).toContain('Compacted context');
    expect(panel?.textContent).toContain('Summarised by qwen-small');
    expect(panel?.textContent).toContain('You started it');
    expect(panel?.textContent).toContain('Ship the dividers');
  });

  test('a snapshot summary says no model was used, and a cut summary says so', () => {
    const { container } = withI18n(() => (
      <CompactionDivider
        defaultOpen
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
});

describe('CompactingBlock', () => {
  test('formats elapsed time', () => {
    expect(formatCompactingElapsed(0)).toBe('0:00');
    expect(formatCompactingElapsed(42_400)).toBe('0:42');
    expect(formatCompactingElapsed(3_725_000)).toBe('1:02:05');
    expect(formatCompactingElapsed(-5)).toBe('0:00');
  });

  test('a live status row that says why it is running', () => {
    const { getByRole, unmount } = withI18n(() => (
      <CompactingBlock compaction={{ manual: false, startedAt: 1_000 }} now={() => 13_000} />
    ));
    const status = getByRole('status');
    expect(status.textContent).toContain('Compacting context…');
    expect(status.textContent).toContain('This chat got long');
    expect(status.textContent).toContain('0:12');
    unmount();
    const manual = withI18n(() => (
      <CompactingBlock compaction={{ manual: true, startedAt: 0 }} now={() => 0} />
    ));
    expect(manual.getByRole('status').textContent).toContain('as you asked');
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
});
