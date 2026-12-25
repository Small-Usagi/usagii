import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { ComposerInlineEditor } from '../src/components/chat/composer/ComposerInlineEditor';
import { MentionChipPopover } from '../src/components/chat/composer/MentionChipPopover';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import {
  createOrderedDraft,
  draftMentions,
  insertMentionAt,
  setMentionResolution,
} from '../src/lib/ordered-draft';

afterEach(cleanup);

describe('<MentionChipPopover />', () => {
  test('a context chip opens to its size, hidden secrets and first lines', () => {
    const [draft, setDraft] = createSignal(
      insertMentionAt(
        createOrderedDraft('See '),
        { partIndex: 0, start: 4, end: 4 },
        { prefix: '!', mentionKind: 'file', ref: '!file:src/a.ts', label: 'a.ts' },
      ),
    );
    const [open, setOpen] = createSignal(false);
    const part = () => draftMentions(draft())[0];
    let anchor: HTMLElement | undefined;
    let sent = 0;
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerInlineEditor
          draft={draft()}
          onUpdateDraft={(update) => setDraft(update)}
          onActivePosChange={() => {}}
          onPaste={() => {}}
          onKeyDown={() => {
            sent += 1;
          }}
          onOpenMention={(_id, el) => {
            anchor = el;
            setOpen(true);
          }}
        />
        <MentionChipPopover
          part={open() ? part() : undefined}
          anchor={() => anchor}
          onClose={() => setOpen(false)}
        />
      </PrimitiveI18nProvider>
    ));
    const chip = screen.getByRole('button', { name: 'Preview !file:src/a.ts' });
    // Enter on the chip opens it and never sends the message.
    fireEvent.keyDown(chip, { key: 'Enter' });
    expect(sent).toBe(0);
    fireEvent.click(chip);
    const card = screen.getByRole('dialog', { name: 'a.ts' });
    // Nothing is claimed before the engine has read the file.
    expect(card.textContent).not.toContain('tokens');
    expect(card.textContent).not.toContain('Secrets');

    setDraft((prev) =>
      setMentionResolution(prev, part()?.id ?? '', {
        tokenCount: 1234,
        secretWarnings: 2,
        preview: { text: 'const key = "{{API_KEY_0a1b2c3d}}";', truncated: false },
      }),
    );
    flush();
    for (const text of [
      'File',
      '!file:src/a.ts',
      'About 1.2k tokens',
      'Secrets hidden: 2',
      'const key',
    ]) {
      expect(card.textContent).toContain(text);
    }
  });
});
