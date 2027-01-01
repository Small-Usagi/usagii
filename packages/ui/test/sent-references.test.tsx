import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { type EnvelopePillInput, serializeUserTurnEnvelope } from '@usagii/shared';
import { MessageText } from '../src/components/chat/timeline/UserPromptBubble';
import { createI18n } from '../src/i18n/catalog';
import { promptWithNames, sentReferences } from '../src/lib/sent-references';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

const pills: readonly EnvelopePillInput[] = [
  { prefix: '#', kind: 'thread', ref: '#thread:01JABC', label: 'Fix the login' },
  { prefix: '@', kind: 'agent', ref: '@custom-3', label: 'Release checker' },
  { prefix: '!', kind: 'commit', ref: '!commit:a1b2c3', label: 'Add a test' },
  { prefix: '!', kind: 'symbol', ref: '!symbol:src/a.ts#parse', label: 'parse' },
  { prefix: '!', kind: 'file', ref: '!file:src/My%20notes', label: 'src/My notes' },
];
const text =
  '@custom-3 look at #thread:01JABC, !commit:a1b2c3 (!symbol:src/a.ts#parse) and !file:src/My%20notes. Not #thread:01JABCD';
const prompt = serializeUserTurnEnvelope({ prompt: text, pills });

const show = (message: string, sent: string) =>
  render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <MessageText text={message} references={sentReferences(sent)} />
    </PrimitiveI18nProvider>
  )).container;

test('a sent message shows names, never the ids behind them', () => {
  const view = show(text, prompt);
  expect(view.textContent).toBe(
    'Release checker look at Fix the login, Add a test (parse) and My notes. Not #thread:01JABCD',
  );
  expect(
    [...view.querySelectorAll('[data-reference]')].map((el) => el.getAttribute('data-reference')),
  ).toEqual(['agent', 'thread', 'commit', 'symbol', 'file']);
});

test('a file reference typed by hand stays text; an older chat keeps its chips', () => {
  const typed = 'Write `@file:src/a.ts` or @file:src/b.ts';
  const view = show(typed, typed);
  expect(view.textContent).toBe(typed);
  expect(view.querySelector('[data-reference]')).toBeNull();
  expect(show('see !file:src/a.ts', '').querySelector('[data-reference="file"]')).not.toBeNull();
});

test('an attached file is a chip in the sentence and stays code inside a code block', () => {
  const pill: EnvelopePillInput = {
    prefix: '@',
    kind: 'file',
    ref: '@file:src/a.ts',
    label: 'src/a.ts',
  };
  const message = 'Read @file:src/a.ts\n```\nsee @file:src/a.ts\n```';
  const view = show(message, serializeUserTurnEnvelope({ prompt: message, pills: [pill] }));
  expect(view.querySelectorAll('[data-reference]')).toHaveLength(1);
  expect(view.textContent).toEndWith('a.ts\n```\nsee @file:src/a.ts\n```');
});

test('only a session stays a chip in code, as nobody types its id', () => {
  const sent = serializeUserTurnEnvelope({
    prompt: 'x',
    pills: [
      { prefix: '@', kind: 'diff', ref: '@diff', label: 'diff' },
      { prefix: '@', kind: 'thread', ref: '@thread:01JABC', label: 'Fix the login' },
    ],
  });
  const view = show('Read @diff\n```\n@diff @thread:01JABC\n```', sent);
  expect(
    [...view.querySelectorAll('[data-reference]')].map((el) => el.getAttribute('data-reference')),
  ).toEqual(['diff', 'thread']);
});

test('a waiting message reads the same way', () => {
  expect(promptWithNames(prompt)).toContain('look at Fix the login, Add a test (parse)');
});

test('a session sent without its name says Session', () => {
  const sent = serializeUserTurnEnvelope({
    prompt: 'see #thread:01JABC',
    pills: [{ prefix: '#', kind: 'thread', ref: '#thread:01JABC' }],
  });
  expect(show('see #thread:01JABC', sent).textContent).toBe('see Session');
});
