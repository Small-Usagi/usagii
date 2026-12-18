import { expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { serializeUserTurnEnvelope } from '@usagii/shared';
import { flush } from 'solid-js';
import { UserPromptBubble } from '../src/components/chat/timeline/UserPromptBubble';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import type { HydratedTurn } from '../src/lib/chat-session';

function baseTurn(overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: 'turn-user-copy',
    presetId: 'builder',
    presetVersion: 1,
    route: 'fake',
    harnessId: null,
    model: 'fake-v1',
    effort: null,
    permission: null,
    prompt: 'Hello there',
    parts: [{ ordinal: 0, kind: 'text', text: 'Hello there' }],
    assistantText: '',
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    needsReview: false,
    reason: 'done',
    lastSeq: '1',
    byteEnd: 0,
    startedAt: 1_000,
    ...overrides,
  } as HydratedTurn;
}

async function clickCopy(turn: HydratedTurn) {
  const writeText = mock(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <UserPromptBubble
        turn={turn}
        stickyHeader={false}
        collapseLongMessages={false}
        expanded={false}
        is12HourTime={false}
        onToggleExpanded={() => {}}
      />
    </PrimitiveI18nProvider>
  ));
  const meta = view.container.querySelector('.ura-chat-user-meta');
  const copy = meta?.querySelector<HTMLButtonElement>('.ura-chat-user-copy');
  expect(copy?.getAttribute('aria-label')).toBe('Copy message');
  expect(copy?.classList.contains('ura-chat-quiet-action')).toBe(true);
  fireEvent.click(copy as HTMLButtonElement);
  await Promise.resolve();
  flush();
  return { writeText, view };
}

test('a user message copy button copies its text and announces Copied', async () => {
  const { writeText, view } = await clickCopy(baseTurn());
  expect(writeText).toHaveBeenCalledWith('Hello there');
  expect(view.container.querySelector('[role="status"]')?.textContent).toBe('Copied');
  view.unmount();
});

test('user message copy joins text parts and skips non-text parts', async () => {
  const { writeText, view } = await clickCopy(
    baseTurn({
      prompt: 'ignored',
      parts: [
        { ordinal: 0, kind: 'text', text: 'Hello ' },
        { ordinal: 1, kind: 'image', label: 'shot.png' },
        { ordinal: 2, kind: 'text', text: 'world' },
      ],
    }),
  );
  expect(writeText).toHaveBeenCalledWith('Hello world');
  view.unmount();
});

test('user message copy falls back to the envelope-stripped prompt when there are no parts', async () => {
  const envelope = serializeUserTurnEnvelope({
    prompt: 'Explain this',
    pills: [{ prefix: '!', kind: 'file', ref: '!file:a.ts', content: 'secret body' }],
  });
  const { writeText, view } = await clickCopy(baseTurn({ prompt: envelope, parts: [] }));
  expect(writeText).toHaveBeenCalledWith('Explain this');
  view.unmount();
});
