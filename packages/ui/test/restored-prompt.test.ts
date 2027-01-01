import { describe, expect, test } from 'bun:test';
import { serializeUserTurnEnvelope } from '@usagii/shared';
import { draftShellCommand } from '../src/features/composer/shell-draft';
import { createOrderedDraft, toPlainPrompt, toWireParts } from '../src/lib/ordered-draft';
import {
  draftFromRestoredPrompt,
  draftHasContent,
  type RestoredPrompt,
} from '../src/lib/restored-prompt';

const image = (label: string, digit: string): RestoredPrompt['parts'][number] => ({
  kind: 'image',
  digest: digit.repeat(64),
  mediaType: 'image/png',
  width: 10,
  height: 20,
  label,
});
const kinds = (restored: RestoredPrompt) =>
  draftFromRestoredPrompt(restored).parts.map((part) =>
    part.kind === 'text' ? part.text : part.kind,
  );

describe('draftFromRestoredPrompt', () => {
  test('plain text comes back as it was typed', () => {
    expect(kinds({ prompt: 'Fix the loop\n\nand test it', parts: [] })).toEqual([
      'Fix the loop\n\nand test it',
    ]);
  });

  test('a message that reads like a shell line or a command stays a message', () => {
    for (const prompt of ['!rm -rf build', '/compact now', 'Keep \\@a.ts and \\$tdd']) {
      const draft = draftFromRestoredPrompt({ prompt, parts: [] });
      expect(draftShellCommand(draft)).toBeNull();
      expect(toPlainPrompt(draft)).toBe(prompt);
    }
    expect(kinds({ prompt: '!rm -rf build', parts: [] })).toEqual(['\\!rm -rf build']);
    expect(kinds({ prompt: '/compact now', parts: [] })).toEqual(['\\/compact now']);
  });

  test('a line break in the name of a picture does not turn a message into a command', () => {
    const prompt = '!echo hello [image: shot\n.png]';
    const draft = draftFromRestoredPrompt({ prompt, parts: [image('shot\n.png', 'a')] });
    expect(draftShellCommand(draft)).toBeNull();
    expect(toPlainPrompt(draft)).toBe(prompt);
  });

  test('a second mention of an attached issue stays text and is sent the same', () => {
    const prompt = 'See [issue 12: Escape \\@name] and [issue 12: Escape \\@name]';
    const draft = draftFromRestoredPrompt({
      prompt,
      parts: [
        {
          kind: 'forge_ref',
          refId: '12',
          label: 'Escape \\@name',
          resourceKind: 'issue',
          caret: 0,
        },
      ],
    });
    expect(toPlainPrompt(draft)).toBe(prompt);
  });

  test('pictures and issues return to their places and can be sent again', () => {
    const draft = draftFromRestoredPrompt({
      prompt: 'See [image: shot.png] and [issue 12: Login loop] again [image: shot.png]',
      parts: [
        image('shot.png', 'a'),
        image('shot.png', 'b'),
        { kind: 'forge_ref', refId: '12', label: 'Login loop', resourceKind: 'issue', caret: 0 },
      ],
    });
    expect(draft.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([
      'See ',
      'image',
      ' and ',
      'forge_ref',
      ' again ',
      'image',
    ]);
    expect(toPlainPrompt(draft)).toBe(
      'See [image: shot.png] and [issue 12: Login loop] again [image: shot.png]',
    );
    const digests = toWireParts(draft).flatMap((p) => (p.kind === 'image' ? [p.digest] : []));
    expect(digests).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
  });

  test('an old mention is a chip again in the form written now, without the content that was sent then', () => {
    const prompt = serializeUserTurnEnvelope({
      prompt: 'Read !file:src/a.ts and !file:src/a.tsx',
      pills: [
        { prefix: '!', kind: 'file', ref: '!file:src/a.ts', label: 'a.ts', content: 'old text' },
        { prefix: '!', kind: 'file', ref: '!file:src/a.tsx', label: 'a.tsx', content: 'older' },
      ],
    });
    const draft = draftFromRestoredPrompt({ prompt, parts: [] });
    const mentions = draft.parts.filter((p) => p.kind === 'mention');
    expect(mentions.map((p) => p.ref)).toEqual(['@file:src/a.ts', '@file:src/a.tsx']);
    expect(mentions.every((p) => p.content === undefined)).toBe(true);
    expect(new Set(draft.parts.map((p) => p.id)).size).toBe(draft.parts.length);
  });

  test('a picture without a place in the text goes to the end', () => {
    expect(kinds({ prompt: 'Look', parts: [image('x', 'c')] })).toEqual(['Look', 'image']);
  });
});

test('only words or attachments count as a draft', () => {
  expect(draftHasContent(createOrderedDraft())).toBe(false);
  expect(draftHasContent(createOrderedDraft('  \n'))).toBe(false);
  expect(draftHasContent(createOrderedDraft('hi'))).toBe(true);
  expect(draftHasContent(draftFromRestoredPrompt({ prompt: '', parts: [image('x', 'd')] }))).toBe(
    true,
  );
});
