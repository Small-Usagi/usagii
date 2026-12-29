import './setup-dom';
import { beforeEach, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { CommittedRow, ContextSettings } from '@usagii/shared';
import { DEFAULT_CONTEXT_SETTINGS } from '@usagii/shared';
import { ComposerContextMeter } from '../src/components/chat/composer/ComposerContextMeter';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import { parseRowsIntoTurns } from '../src/lib/chat-session';
import { latestContextUsage } from '../src/lib/context-rows';
import type { ContextSession } from '../src/lib/context-session';
import type { ContextItemsIpc } from '../src/lib/engine-ipc';
import { createOrderedDraft } from '../src/lib/ordered-draft';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const T1 = '00000000-0000-4000-8000-0000000000c1';
const T2 = '00000000-0000-4000-8000-0000000000c2';

const row = (
  seq: number,
  turnId: string,
  kind: string,
  payload: Record<string, unknown>,
): CommittedRow => ({
  seq: String(seq),
  turnId,
  kind,
  payloadJson: JSON.stringify(payload),
  createdAt: seq,
});
const started = (seq: number, turnId: string) =>
  row(seq, turnId, 'turn.started', { prompt: 'go', agent: { route: 'acp', harnessId: 'codex' } });
const usageRow = (seq: number, turnId: string, estimated: boolean, messages: number) =>
  row(seq, turnId, 'context_usage', {
    v: 1,
    kind: 'context_usage',
    turnId,
    usage: {
      system: 6_200,
      tools: 14_800,
      files: 38_500,
      messages,
      contextWindow: 200_000,
      estimated,
    },
  });

beforeEach(() => {
  document.documentElement.lang = 'en';
});

describe('context usage rows', () => {
  test('the reported row replaces the estimate, and the newest turn wins', () => {
    const turns = parseRowsIntoTurns(
      [
        started(1, T1),
        usageRow(2, T1, true, 1_000),
        usageRow(3, T1, false, 1_200),
        started(4, T2),
        row(5, T2, 'context_usage', { kind: 'context_usage', usage: { system: -1 } }),
      ],
      new Map(),
    );
    expect(turns[0]?.contextUsage).toMatchObject({ messages: 1_200, estimated: false });
    expect(turns[1]?.contextUsage).toBeUndefined();
    expect(latestContextUsage(turns)?.messages).toBe(1_200);
  });
});

function stubSession(turns: readonly HydratedTurn[]) {
  const [override, setOverride] = createSignal<'lean' | 'full' | null>('full');
  const session = {
    activeThread: () => ({ turns }),
    activeThreadId: () => 'thread-1',
    switchReplayOverride: override,
    setSwitchReplayOverride: setOverride,
  } as unknown as ChatSession;
  const [settings, setSettings] = createSignal<ContextSettings>(DEFAULT_CONTEXT_SETTINGS);
  const compacted: string[] = [];
  const contextSession = {
    settings,
    updateSettings: async (patch: Partial<ContextSettings>) => {
      setSettings({ ...settings(), ...patch });
    },
    compactThread: async (threadId: string) => {
      compacted.push(threadId);
      return null;
    },
    compacting: () => false,
  } as unknown as ContextSession;
  return { session, contextSession, settings, override, compacted };
}

describe('ComposerContextMeter', () => {
  test('the ring opens the card with the recorded counts, and the toggle writes the setting', () => {
    const turns = parseRowsIntoTurns([started(1, T1), usageRow(2, T1, false, 9_000)], new Map());
    const stub = stubSession(turns);
    const view = render(() => (
      <ComposerContextMeter
        session={stub.session}
        contextSession={stub.contextSession}
        draft={createOrderedDraft()}
      />
    ));
    const ring = view.getByRole('button', { name: 'Context: 34% (68.5k / 200k)' });
    fireEvent.click(ring);
    expect(ring.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('38.5k');
    expect(document.body.textContent).not.toContain('Estimated');
    fireEvent.click(view.getByRole('button', { name: 'Replay: Full history' }));
    expect(stub.override()).toBeNull();
    expect(stub.settings().switchReplayMode).toBe('lean');
    fireEvent.click(view.getByRole('button', { name: 'Compact now' }));
    expect(stub.compacted).toEqual(['thread-1']);
  });

  test('with no recorded usage, Messages is a rough count and the card says Estimated', () => {
    const stub = stubSession([]);
    const view = render(() => (
      <ComposerContextMeter
        session={stub.session}
        contextSession={stub.contextSession}
        draft={createOrderedDraft('x'.repeat(4_000))}
      />
    ));
    fireEvent.click(view.getByRole('button', { name: 'Context: 1% (1k / 200k)' }));
    expect(document.body.textContent).toContain('Estimated');
  });

  test('See Every Item closes the card and opens the Context Inspector', () => {
    const stub = stubSession([]);
    let opened = 0;
    const view = render(() => (
      <ComposerContextMeter
        session={stub.session}
        contextSession={{ ...stub.contextSession, items: {} as ContextItemsIpc }}
        onOpenInspector={() => {
          opened += 1;
        }}
      />
    ));
    const ring = view.getByRole('button', { name: 'Context: 0% (0 / 200k)' });
    fireEvent.click(ring);
    fireEvent.click(view.getByRole('button', { name: 'See Every Item' }));
    expect(opened).toBe(1);
    expect(ring.getAttribute('aria-expanded')).toBe('false');
  });
});
