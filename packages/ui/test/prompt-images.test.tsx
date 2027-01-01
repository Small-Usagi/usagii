import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { UserPromptBubble } from '../src/components/chat/timeline/UserPromptBubble';
import { createI18n } from '../src/i18n/catalog';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { makeHydratedTurn as makeTurn } from './helpers/chat-session';

const image = {
  kind: 'image',
  digest: 'a'.repeat(64),
  mediaType: 'image/png',
  width: 1,
  height: 1,
  label: 'diagram.png',
} as const;

function view(
  turn: ReturnType<typeof makeTurn>,
  readImage?: (digest: string) => Promise<string | undefined>,
) {
  return render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <UserPromptBubble
        turn={turn}
        stickyHeader={false}
        collapseLongMessages={false}
        expanded
        is12HourTime={false}
        onToggleExpanded={() => undefined}
        readImage={readImage}
      />
    </PrimitiveI18nProvider>
  ));
}

describe('user prompt pictures', () => {
  afterEach(cleanup);

  test('renders a picture chip at its place in the prompt and its thumbnail above the text', async () => {
    const rendered = view(
      makeTurn(1, {
        prompt: 'Before [image: diagram.png] after',
        parts: [
          { ordinal: 0, kind: 'text', text: 'Before ' },
          { ordinal: 1, ...image },
          { ordinal: 2, kind: 'text', text: ' after' },
        ],
      }),
      async () => 'data:image/png;base64,AAAA',
    );
    const message = rendered.container.querySelector('.ura-chat-user');
    if (!message) throw new Error('missing message');
    const bubble = message.querySelector('.ura-chat-user-bubble');
    const chip = bubble?.querySelector('[data-image-reference="diagram.png"]');
    expect(chip?.textContent).toBe('diagram.png');
    expect(message.textContent).toContain('Before diagram.png after');
    expect(bubble?.querySelector('.ura-chat-user-image')).toBeNull();
    if (!bubble) throw new Error('missing bubble');
    expect(bubble.textContent).not.toContain('[image:');
    const thumb = await waitFor(() => {
      const button = message.querySelector('button.ura-chat-user-image');
      if (!button) throw new Error('missing thumbnail');
      return button;
    });
    fireEvent.click(thumb);
    await waitFor(() => screen.getByRole('dialog', { name: 'diagram.png' }));
    expect(document.querySelector('.ura-chat-image-zoom img')?.getAttribute('alt')).toBe(
      'diagram.png',
    );
  });

  test('keeps an [image:] marker typed by hand as words', () => {
    const rendered = view(makeTurn(1, { prompt: 'Look [image: shot.png] here', parts: [] }));
    const bubble = rendered.container.querySelector('.ura-chat-user-bubble');
    if (!bubble) throw new Error('missing bubble');
    expect(bubble.querySelector('[data-image-reference]')).toBeNull();
    expect(bubble.textContent).toContain('Look [image: shot.png] here');
  });
});
