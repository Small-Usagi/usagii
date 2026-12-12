import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { CHOICE_CARDS_PROGRAM, genuiDocs } from '../src/dev/kit/docs/genui';
import { usagiiOpenUiLibrary } from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { OpenUiRenderer } from '../src/primitives/genui/openui-solid';

afterEach(() => cleanup());

const radios = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>('.ura-genui-choice-card[role="radio"]'));

describe('GenUI Choice card grid', () => {
  test('kit playground shows cards with a meta and tag footer and selects by click and arrows', () => {
    const entry = genuiDocs.find((doc) => doc.id === 'genui-choice-cards');
    if (!entry) throw new Error('missing genui-choice-cards page');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>{entry.playground()}</PrimitiveI18nProvider>
    ));
    const cards = radios(view.container);
    expect(cards.length).toBe(3);
    // One shared accent ring slides between cards, as in ChoiceCardGrid.
    expect(view.container.querySelectorAll('.ura-genui-choice-card-highlight').length).toBe(1);
    expect(view.getByText('2 panes')).toBeTruthy();
    expect(view.getByText('Default')).toBeTruthy();
    expect(view.getByText('Use layout')).toBeTruthy();
    expect(cards.every((card) => card.getAttribute('aria-checked') === 'false')).toBe(true);

    fireEvent.click(cards[1] as HTMLElement);
    expect(cards[1]?.getAttribute('aria-checked')).toBe('true');
    expect(cards[1]?.tabIndex).toBe(0);
    expect(cards[0]?.tabIndex).toBe(-1);

    fireEvent.keyDown(cards[1] as HTMLElement, { key: 'ArrowRight' });
    expect(cards[2]?.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(cards[2] as HTMLElement, { key: 'ArrowRight' });
    expect(cards[0]?.getAttribute('aria-checked')).toBe('true');
  });

  test('OpenUI Lang Choice passes meta and tag through to the cards', () => {
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <OpenUiRenderer
          library={usagiiOpenUiLibrary}
          streamText={CHOICE_CARDS_PROGRAM}
          isStreaming={false}
        />
      </PrimitiveI18nProvider>
    ));
    expect(radios(view.container).length).toBe(3);
    expect(view.getByText('3 panes')).toBeTruthy();
    expect(view.getByText('Preview')).toBeTruthy();
  });
});
