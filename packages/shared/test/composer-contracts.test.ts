import { describe, expect, test } from 'bun:test';
import {
  AGENT_EVENT_VERSION,
  agentEventSchema,
  decodeComposerRefArg,
  encodeComposerRefArg,
  parseUserTurnEnvelope,
  scanComposerTriggers,
  serializeUserTurnEnvelope,
} from '../src/index';

describe('composer ref and envelope round trips', () => {
  test.each(['docs/Résumé #1 (100%).md', 'src/a.ts#parse!', 'docs/Notes\u00a02026?'])(
    'a scoped ref survives scanning and decodes to %s',
    (path) => {
      const ref = `!file:${encodeComposerRefArg(path)}`;
      const matches = scanComposerTriggers(`Read (${ref}), then explain.`);
      expect(matches.map((match) => match.raw)).toEqual([ref]);
      expect(decodeComposerRefArg(matches[0]?.arg ?? '')).toBe(path);
    },
  );

  test('a malformed percent escape is preserved literally', () => {
    expect(decodeComposerRefArg('docs/100%off%20today.md')).toBe('docs/100%off%20today.md');
  });

  test('attribute escaping and embedded closing tags preserve surrounding context entries', () => {
    const ref = '!file:a&b<"c">.txt';
    const label = 'Literal &quot; and "quotes"';
    const text = serializeUserTurnEnvelope({
      prompt: 'Compare the files.',
      pills: [
        {
          prefix: '!',
          kind: 'file',
          ref,
          label,
          content: 'first\n</context>\n</attached_context>\nlast',
        },
        { prefix: '!', kind: 'file', ref: '!file:next.txt' },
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
        { slot: 'attached_context', kind: 'file', ref: '!file:next.txt' },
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
