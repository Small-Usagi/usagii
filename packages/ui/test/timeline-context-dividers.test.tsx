import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import { Timeline } from '../src/components/chat/Timeline';
import {
  CompactionDivider,
  formatDividerTokens,
  HarnessSwitchDivider,
  harnessSwitchBetween,
} from '../src/components/chat/timeline/ContextDividers';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import {
  type ChatSession,
  type HydratedContextHandoff,
  type HydratedTurn,
  parseRowsIntoTurns,
} from '../src/lib/chat-session';

const T1 = '00000000-0000-4000-8000-0000000000b1';
const T2 = '00000000-0000-4000-8000-0000000000b2';

function row(
  seq: number,
  turnId: string,
  kind: string,
  payload: Record<string, unknown>,
): CommittedRow {
  return { seq: String(seq), turnId, kind, payloadJson: JSON.stringify(payload), createdAt: seq };
}

const started = (seq: number, turnId: string, harnessId: string) =>
  row(seq, turnId, 'turn.started', { prompt: 'go', agent: { route: 'acp', harnessId } });

const handoff = (strategy: HydratedContextHandoff['strategy']): HydratedContextHandoff => ({
  fromHarness: 'claude-code',
  toHarness: 'codex',
  fromModel: null,
  toModel: null,
  strategy,
  snapshotTokens: 1840,
  savedTokensEstimate: 0,
});

describe('context divider hydration', () => {
  test('reads the handoff and compaction rows onto their turns', () => {
    const turns = parseRowsIntoTurns(
      [
        started(1, T1, 'claude-code'),
        row(2, T1, 'context_compacted', {
          v: 1,
          kind: 'context_compacted',
          threadId: 'th',
          turnId: T1,
          sourceTokens: 48200,
          tokens: { system: 900, pinned: 400, tools: 1200, history: 3500 },
        }),
        row(3, T1, 'handoff_event', {
          kind: 'context_handoff',
          turnId: T1,
          handoff: {
            id: 'h1',
            threadId: 'th',
            fromHarness: 'claude-code',
            fromModel: 'sonnet',
            toHarness: 'codex',
            toModel: 'gpt-5',
            strategy: 'lean-snapshot-replay',
            snapshotTokens: 1840,
            savedTokensEstimate: 0,
            createdAt: 3,
          },
          tokens: { system: 0, pinned: 0, tools: 0, history: 0 },
        }),
        started(4, T2, 'codex'),
      ],
      new Map(),
    );
    expect(turns[0]?.compaction).toEqual({
      sourceTokens: 48200,
      keptTokens: 6000,
      pinnedTokens: 400,
    });
    expect(turns[0]?.contextHandoff?.strategy).toBe('lean-snapshot-replay');
    expect(turns[0]?.contextHandoff?.toModel).toBe('gpt-5');
    expect(turns[1]?.contextHandoff).toBeUndefined();
    expect(turns[1]?.compaction).toBeUndefined();

    const change = harnessSwitchBetween(turns[0], turns[1] as (typeof turns)[number]);
    expect(change).toMatchObject({ fromId: 'claude-code', toId: 'codex' });
    expect(change?.handoff?.snapshotTokens).toBe(1840);
  });

  test('ignores malformed handoff and compaction rows', () => {
    const turns = parseRowsIntoTurns(
      [
        started(1, T1, 'claude-code'),
        row(2, T1, 'context_compacted', { kind: 'context_compacted' }),
        row(3, T1, 'handoff_event', { kind: 'context_handoff', handoff: { strategy: 'teleport' } }),
      ],
      new Map(),
    );
    expect(turns[0]?.compaction).toBeUndefined();
    expect(turns[0]?.contextHandoff).toBeUndefined();
  });

  test('draws no switch between turns on the same harness', () => {
    const turns = parseRowsIntoTurns([started(1, T1, 'codex'), started(2, T2, 'codex')], new Map());
    expect(harnessSwitchBetween(turns[0], turns[1] as (typeof turns)[number])).toBeNull();
    expect(harnessSwitchBetween(undefined, turns[0] as (typeof turns)[number])).toBeNull();
  });

  test('formats token counts compactly', () => {
    expect(formatDividerTokens(48200)).toBe('48.2k');
    expect(formatDividerTokens(812.4)).toBe('812');
  });
});

describe('<HarnessSwitchDivider />', () => {
  afterEach(() => cleanup());

  test('shows A → B with a wavy line on each side and a note on the context', () => {
    const { container } = render(() => (
      <HarnessSwitchDivider
        fromId="claude-code"
        fromLabel="Claude Code"
        toId="codex"
        toLabel="Codex"
        handoff={handoff('lean-snapshot-replay')}
      />
    ));
    const divider = container.querySelector('[data-timeline-divider="harness"]');
    expect(divider?.getAttribute('role')).toBe('separator');
    expect(container.querySelectorAll('.ura-timeline-divider-wave')).toHaveLength(2);
    expect(container.querySelector('.ura-timeline-divider-route')?.textContent).toBe(
      'Claude CodeCodex',
    );
    expect(container.querySelector('.ura-timeline-divider-arrow')).not.toBeNull();
    expect(container.querySelector('.ura-timeline-divider-note')?.textContent).toBe(
      'Earlier chat sent as a ~1.8k-token summary',
    );
    expect(divider?.getAttribute('aria-label')).toBe(
      'Switched from Claude Code to Codex. Earlier chat sent as a ~1.8k-token summary',
    );
  });

  test('words the note for each handoff strategy', () => {
    const cases: [HydratedContextHandoff | undefined, string][] = [
      [handoff('cache-prefix-reuse'), 'Same provider, so its cached context carried over'],
      [
        { ...handoff('cache-prefix-reuse'), savedTokensEstimate: 12400 },
        'Same provider, cached context carried over, ~12.4k tokens saved',
      ],
      [handoff('warm-session-delta'), 'Picked up its earlier session, plus your changes since'],
      [undefined, 'Chat history passed to the new harness'],
    ];
    for (const [value, note] of cases) {
      const { container, unmount } = render(() => (
        <HarnessSwitchDivider fromId="a" fromLabel="A" toId="b" toLabel="B" handoff={value} />
      ));
      expect(container.querySelector('.ura-timeline-divider-note')?.textContent).toBe(note);
      unmount();
    }
  });
});

describe('<CompactionDivider />', () => {
  afterEach(() => cleanup());

  test('says what was summarised and how far the context shrank', () => {
    const { container } = render(() => (
      <CompactionDivider
        compaction={{ sourceTokens: 48200, keptTokens: 6000, pinnedTokens: 400 }}
      />
    ));
    const divider = container.querySelector('[data-timeline-divider="compaction"]');
    expect(container.querySelectorAll('.ura-timeline-divider-rule')).toHaveLength(2);
    expect(container.querySelector('.ura-timeline-divider-title')?.textContent).toBe(
      'Context compacted',
    );
    expect(container.querySelector('.ura-timeline-divider-tokens')?.textContent).toBe(
      '48.2k6.0k tokens',
    );
    expect(container.querySelector('.ura-timeline-divider-note')?.textContent).toContain(
      'Plans and pins kept word for word',
    );
    expect(divider?.getAttribute('aria-label')).toBe(
      'Context compacted. Earlier messages summarised from 48.2k to 6.0k tokens.',
    );
  });

  test('leaves out the pinned line when nothing was pinned', () => {
    const { container } = render(() => (
      <CompactionDivider compaction={{ sourceTokens: 900, keptTokens: 300, pinnedTokens: 0 }} />
    ));
    expect(container.querySelector('.ura-timeline-divider-note')?.textContent).not.toContain(
      'Plans',
    );
  });
});

describe('Timeline context dividers', () => {
  afterEach(() => cleanup());

  const turn = (
    turnId: string,
    harnessId: string,
    extra: Partial<HydratedTurn> = {},
  ): HydratedTurn => ({
    turnId,
    presetId: 'builder',
    presetVersion: 1,
    route: 'acp',
    harnessId,
    model: 'sonnet',
    effort: 'default',
    permission: 'ask',
    prompt: 'Next step',
    parts: [{ ordinal: 0, kind: 'text', text: 'Next step' }],
    assistantText: 'Done.',
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    reason: 'done',
    needsReview: false,
    lastSeq: '1',
    byteEnd: 0,
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_000_500,
    ...extra,
  });

  test('draws the wavy switch above the first turn on the new harness and the rule after a compaction', () => {
    const turns = [
      turn(T1, 'claude-code', {
        contextHandoff: handoff('lean-snapshot-replay'),
        compaction: { sourceTokens: 48200, keptTokens: 6000, pinnedTokens: 0 },
      }),
      turn(T2, 'codex'),
    ];
    const session = {
      harnesses: () => [
        { harnessId: 'claude-code', displayName: 'Claude Code' },
        { harnessId: 'codex', displayName: 'Codex' },
      ],
      modelsByHarness: () => ({}),
      threads: () => [],
      activeThreadId: () => 'thread-1',
      activeThread: () => ({
        threadId: 'thread-1',
        title: 'T',
        archived: false,
        pinned: false,
        turns,
      }),
      streamingTextByTurn: () => ({}),
      pendingApprovals: () => [],
      checklistItems: () => [],
      checklistStale: () => false,
      highlightedAnchor: () => null,
      savedNotes: () => [],
      sideChat: () => [],
      thumbsUp: () => ({}),
      error: () => null,
      selectedPreset: () => 'builder',
      compactionInProgress: () => ({ manual: false, startedAt: Date.now() }),
    } as unknown as ChatSession;
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));
    const harness = container.querySelectorAll('[data-timeline-divider="harness"]');
    expect(harness).toHaveLength(1);
    expect(harness[0]?.getAttribute('aria-label')).toBe(
      'Switched from Claude Code to Codex. Earlier chat sent as a ~1.8k-token summary',
    );
    expect(container.querySelectorAll('[data-timeline-divider="compaction"]')).toHaveLength(1);
    const live = container.querySelectorAll('[data-timeline-divider="compacting"]');
    expect(live).toHaveLength(1);
    expect(live[0]?.getAttribute('role')).toBe('status');
  });
});
