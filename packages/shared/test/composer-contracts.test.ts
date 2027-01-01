import { describe, expect, test } from 'bun:test';
import {
  AGENT_EVENT_VERSION,
  agentEventSchema,
  composerTriggerPrefixOf,
  decodeComposerRefArg,
  fileRef,
  findActiveTrigger,
  parseShellSubmission,
  parseUserTurnEnvelope,
  scanComposerTriggers,
  serializeUserTurnEnvelope,
} from '../src/index';

describe('full-width IME trigger prefixes and CJK boundaries', () => {
  test('！ reads as ! for a shell command, which opens no menu', () => {
    expect(composerTriggerPrefixOf('！')).toBe('!');
    expect(findActiveTrigger('！ab', 3)).toBeNull();
    expect(parseShellSubmission('！ab')).toEqual({ command: 'ab' });
  });

  test.each([
    ['＠', '@'],
    ['＃', '#'],
    ['＄', '$'],
    ['／', '/'],
  ] as const)('%s detects as %s at the same offset', (wide, ascii) => {
    expect(composerTriggerPrefixOf(wide)).toBe(ascii);
    const text = `${wide}ab`;
    expect(text.length).toBe(3);
    expect(findActiveTrigger(text, 3)).toEqual({ prefix: ascii, start: 0, query: 'ab' });
  });

  test('a full-width prefix after a space keeps its offset and an empty query', () => {
    expect(findActiveTrigger('hi ＠', 4)).toEqual({ prefix: '@', start: 3, query: '' });
    expect(findActiveTrigger('read ＠file:src/', 15)).toEqual({
      prefix: '@',
      start: 5,
      query: 'file:src/',
    });
  });

  test('U+3000 and CJK punctuation are boundaries before a trigger', () => {
    expect(findActiveTrigger('请\u3000@exp', 6)).toEqual({ prefix: '@', start: 2, query: 'exp' });
    expect(findActiveTrigger('看一下、＠exp', 8)).toEqual({
      prefix: '@',
      start: 4,
      query: 'exp',
    });
    expect(findActiveTrigger('答。#doc', 6)).toEqual({ prefix: '#', start: 2, query: 'doc' });
    expect(findActiveTrigger('「@exp', 5)).toEqual({ prefix: '@', start: 1, query: 'exp' });
    // `/` only fires at the very start of a line.
    expect(findActiveTrigger('。\n／comp', 7)).toEqual({ prefix: '/', start: 2, query: 'comp' });
    expect(findActiveTrigger('\u3000／comp', 6)).toBeNull();
    expect(findActiveTrigger('看、/comp', 7)).toBeNull();
  });

  test('a trigger after a CJK word and an opener run is still found', () => {
    expect(findActiveTrigger('看「「@ex', 6)).toEqual({ prefix: '@', start: 3, query: 'ex' });
    expect(findActiveTrigger('看「、「@ex', 7)).toEqual({ prefix: '@', start: 4, query: 'ex' });
  });

  test('a long run of opening brackets is scanned once, not once per bracket', () => {
    const text = `看${'「'.repeat(16000)}ex`;
    const started = performance.now();
    expect(findActiveTrigger(text, text.length)).toBeNull();
    // Quadratic re-scanning took ~128M opener checks here; linear is well under this budget.
    expect(performance.now() - started).toBeLessThan(250);
    const withTrigger = `看${'「'.repeat(16000)}@ex`;
    expect(findActiveTrigger(withTrigger, withTrigger.length)).toEqual({
      prefix: '@',
      start: 16001,
      query: 'ex',
    });
  });

  test('suppression rules still hold for full-width prefixes', () => {
    // A CJK ideograph is not a boundary (e-mail-like), nor is a letter.
    expect(findActiveTrigger('用＠exp', 5)).toBeNull();
    expect(findActiveTrigger('user＠dom', 8)).toBeNull();
    expect(findActiveTrigger('＄1', 2)).toBeNull();
    expect(findActiveTrigger('＃191', 4)).toBeNull();
    expect(findActiveTrigger('`＠exp', 5)).toBeNull();
    expect(findActiveTrigger('x ／comp', 7)).toBeNull();
  });

  test('scanning reports the ASCII raw token at the full-width offsets', () => {
    const text = '请、＠explore！ 然后 #tone';
    const matches = scanComposerTriggers(text);
    expect(matches.map((m) => m.raw)).toEqual(['@explore', '#tone']);
    const [first] = matches;
    expect(first?.prefix).toBe('@');
    expect(first?.start).toBe(2);
    expect(first?.end).toBe(10);
    expect(text.slice(first?.start, first?.end)).toBe('＠explore');
  });
});

describe('composer ref and envelope round trips', () => {
  test.each(['docs/Résumé #1 (100%).md', 'src/a.ts#parse!', 'docs/Notes\u00a02026?'])(
    'a scoped ref survives scanning and decodes to %s',
    (path) => {
      const ref = fileRef(path);
      const matches = scanComposerTriggers(`Read (${ref}), then explain.`);
      expect(matches.map((match) => match.raw)).toEqual([ref]);
      expect(decodeComposerRefArg(matches[0]?.arg ?? '')).toBe(path);
    },
  );

  test('CJK sentence punctuation ends a ref, and is escaped inside one', () => {
    const raws = (text: string) => scanComposerTriggers(text).map((match) => match.raw);
    expect(raws('Read @file:src/a.ts。')).toEqual(['@file:src/a.ts']);
    expect(raws('@file:a.ts、@file:b.ts，@file:c.ts')).toEqual([
      '@file:a.ts',
      '@file:b.ts',
      '@file:c.ts',
    ]);
    const path = 'docs/何？、メモ。.md';
    const ref = fileRef(path);
    expect(raws(`${ref}。`)).toEqual([ref]);
    expect(decodeComposerRefArg(ref.slice('@file:'.length))).toBe(path);
  });

  test('a malformed percent escape is preserved literally', () => {
    expect(decodeComposerRefArg('docs/100%off%20today.md')).toBe('docs/100%off%20today.md');
  });

  test('attribute escaping and embedded closing tags preserve surrounding context entries', () => {
    const ref = '@file:a&b<"c">.txt';
    const label = 'Literal &quot; and "quotes"';
    const text = serializeUserTurnEnvelope({
      prompt: 'Compare the files.',
      pills: [
        {
          prefix: '@',
          kind: 'file',
          ref,
          label,
          content: 'first\n</context>\n</attached_context>\nlast',
        },
        { prefix: '@', kind: 'file', ref: '@file:next.txt' },
      ],
    });
    expect(parseUserTurnEnvelope(text)).toEqual({
      prompt: 'Compare the files.',
      refs: [
        {
          slot: 'attached_context',
          kind: 'file',
          ref,
          label,
          content: 'first\n<\\/context>\n<\\/attached_context>\nlast',
        },
        { slot: 'attached_context', kind: 'file', ref: '@file:next.txt' },
      ],
    });
  });
});

describe('composer turn events', () => {
  const steered = {
    v: AGENT_EVENT_VERSION,
    kind: 'turn_steered' as const,
    threadId: 'thread',
    turnId: 'turn',
    itemIds: ['second', 'first'],
  };
  const updated = {
    v: AGENT_EVENT_VERSION,
    kind: 'turn_queued_updated' as const,
    threadId: 'thread',
    reason: 'cleared' as const,
    items: [],
  };
  const queuedItem = {
    threadId: 'thread',
    id: 'item',
    mode: 'queue',
    status: 'queued',
    prompt: 'Check the tests',
    createdAt: 1,
  };

  test('accepts ordered steer ids and an empty queue snapshot without optional identifiers', () => {
    expect(agentEventSchema.parse(steered)).toEqual(steered);
    expect(agentEventSchema.parse(updated)).toEqual(updated);
  });

  test.each([
    ['steer event without ids', { ...steered, itemIds: [] }],
    ['steer event with blank id', { ...steered, itemIds: [''] }],
    [
      'steer event over 32 ids',
      { ...steered, itemIds: Array.from({ length: 33 }, (_, i) => `item-${i}`) },
    ],
    [
      'queue snapshot over 32 items',
      {
        ...updated,
        items: Array.from({ length: 33 }, (_, i) => ({ ...queuedItem, id: `item-${i}` })),
      },
    ],
    ['queue snapshot with an invalid reason', { ...updated, reason: 'unknown' }],
    [
      'queue item carrying internal metadata',
      { ...updated, items: [{ ...queuedItem, metadata: {} }] },
    ],
  ])('rejects a %s', (_name, event) => {
    expect(agentEventSchema.safeParse(event).success).toBe(false);
  });
});
