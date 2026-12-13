import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { Composer } from '../src/components/chat/Composer';
import { type GenUiQuotedReference, GenUiReferenceChips } from '../src/features/genui';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';

afterEach(cleanup);

const REFS: readonly GenUiQuotedReference[] = [
  { id: 'r1', blockId: 'b1', kind: 'StatRow', title: 'Spend summary', comment: 'Split by region' },
  { id: 'r2', blockId: 'b2', kind: 'DataTable', title: 'Vendors', comment: '' },
];

test('quoted references render as chips inside the shell, with the context ring and mode in their new places', () => {
  Object.defineProperty(window, 'webkitSpeechRecognition', {
    configurable: true,
    value: class SpeechRecognitionStub {},
  });
  const chat = createChatSession(
    createEngineIpc(async () => {
      throw new Error('Unexpected engine request');
    }),
  );
  const view = render(() => <Composer session={chat} quotedReferences={REFS} />);
  try {
    const shell = view.container.querySelector('.ura-chat-composer-shell') as HTMLElement;
    const chips = view.getByRole('list', { name: 'Referenced blocks (2)' });
    expect(shell.contains(chips)).toBe(true);
    expect(view.container.querySelector('.ura-genui-refs-tray')).toBeNull();

    const ring = view.getByRole('img', { name: /context/i });
    const actions = view.container.querySelector('.ura-chat-composer-actions') as HTMLElement;
    const controls = view.container.querySelector('.ura-chat-composer-controls') as HTMLElement;
    expect(actions.contains(ring)).toBe(true);
    expect(controls.contains(ring)).toBe(false);

    const mode = controls.querySelector('.ura-chat-composer-mode') as HTMLElement;
    expect(mode.textContent).toContain('Builder');
    expect(mode.nextElementSibling?.classList.contains('ura-cmp-capsule')).toBe(true);
  } finally {
    view.unmount();
    chat.dispose();
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  }
});

test('a chip shows its comment on focus, closes on blur, and removing it closes the popover', async () => {
  const removed: string[] = [];
  let cleared = 0;
  const view = render(() => (
    <GenUiReferenceChips
      references={REFS}
      onRemove={(id) => removed.push(id)}
      onClearAll={() => {
        cleared += 1;
      }}
    />
  ));
  const spend = view.getByRole('button', { name: 'Spend summary' });
  fireEvent.focus(spend);
  expect(view.getByRole('tooltip').textContent).toContain('Split by region');
  fireEvent.blur(spend);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(spend.getAttribute('aria-describedby')).toBeNull();

  const vendors = view.getByRole('button', { name: 'Vendors' });
  fireEvent.pointerEnter(vendors);
  expect(view.getByRole('tooltip').textContent).toContain('No comment added');

  fireEvent.click(view.getByRole('button', { name: 'Remove reference Vendors' }));
  expect(removed).toEqual(['r2']);
  expect(vendors.getAttribute('aria-describedby')).toBeNull();

  fireEvent.click(view.getByRole('button', { name: 'Clear' }));
  expect(cleared).toBe(1);
});
