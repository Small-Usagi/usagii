import { expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { UserPromptBubble } from '../src/components/chat/timeline/UserPromptBubble';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import type { HydratedTurn } from '../src/lib/chat-session';

test('a user message offers a hover-row Copy button that copies its text', async () => {
  const writeText = mock(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  const turn = {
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
  } as HydratedTurn;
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
  expect(meta?.querySelector('.ura-chat-user-time')).not.toBeNull();
  const copy = meta?.querySelector<HTMLButtonElement>('.ura-chat-user-copy');
  expect(copy?.getAttribute('aria-label')).toBe('Copy message');
  expect(copy?.classList.contains('ura-chat-quiet-action')).toBe(true);
  fireEvent.click(copy as HTMLButtonElement);
  await Promise.resolve();
  flush();
  expect(writeText).toHaveBeenCalledWith('Hello there');
  view.unmount();
});
