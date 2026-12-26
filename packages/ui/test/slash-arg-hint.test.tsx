import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { SlashCommandMenu } from '../src/components/chat/composer/SlashCommandMenu';
import { formatSlashArguments, slashArgumentHint } from '../src/features/composer/slash-arg-hint';
import { createI18n } from '../src/i18n/catalog';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(() => cleanup());

const group = { id: 'custom', label: () => 'Custom' };
const reviewArgs = [
  { name: 'number', required: true },
  { name: 'focus', required: false },
] as const;

function registry() {
  const r = createSlashCommandRegistry();
  r.register({
    id: 'review',
    command: 'review:pr',
    group,
    acceptsArgs: true,
    argumentsSchema: reviewArgs,
    run: () => true,
  });
  r.register({ id: 'rewind', command: 'rewind', group, run: () => true });
  return r;
}

describe('slash command argument hints', () => {
  test('formats required arguments in angle brackets and optional ones in square brackets', () => {
    expect(formatSlashArguments(reviewArgs)).toBe('<number> [focus]');
  });

  test('shows the arguments still to type after a typed command', () => {
    const r = registry();
    expect(slashArgumentHint(r, '/review:pr', false)).toBe(' <number> [focus]');
    expect(slashArgumentHint(r, '/review:pr ', false)).toBe('<number> [focus]');
    // A newline means the draft is past the command line: no hint.
    expect(slashArgumentHint(r, '/review:pr\n', false)).toBeUndefined();
    // The composer passes its draft parts as typed, untrimmed.
    expect(slashArgumentHint(r, [{ kind: 'text', text: '/review:pr ' }], false)).toBe(
      '<number> [focus]',
    );
    expect(slashArgumentHint(r, '/review:pr 12', false)).toBe(' [focus]');
    expect(slashArgumentHint(r, '/review:pr 12 tests', false)).toBeUndefined();
    // The open arguments bar already shows the fields; commands without arguments get nothing.
    expect(slashArgumentHint(r, '/review:pr ', true)).toBeUndefined();
    expect(slashArgumentHint(r, '/rewind', false)).toBeUndefined();
    expect(slashArgumentHint(r, 'hello', false)).toBeUndefined();
  });

  test('the / menu lists a command with its usage line', () => {
    const r = registry();
    const matches = r.match('/') ?? [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <SlashCommandMenu
          open
          matches={matches}
          activeIndex={0}
          anchorEl={() => document.body}
          onHover={() => undefined}
          onPick={() => undefined}
          onClose={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));
    const row = document.querySelector('[data-slash-command="review:pr"]');
    expect(row?.querySelector('.ura-slash-args')?.textContent).toBe('<number> [focus]');
    expect(document.querySelector('[data-slash-command="rewind"] .ura-slash-args')).toBeNull();
    view.unmount();
  });
});
