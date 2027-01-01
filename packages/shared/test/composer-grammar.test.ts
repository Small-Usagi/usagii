import { describe, expect, test } from 'bun:test';
import {
  COMPOSER_TRIGGER_KINDS,
  codeRanges,
  composerMentionKindSchema,
  escapeComposerText,
  findActiveTrigger,
  parseShellSubmission,
  scanComposerTriggers,
  unescapeComposerText,
} from '../src/index';

/** The trigger a caret at the end of `text` is typing, as `prefix + query`. */
const typing = (text: string): string | null => {
  const trigger = findActiveTrigger(text, text.length);
  return trigger && `${trigger.prefix}${trigger.query}`;
};
const raws = (text: string): string[] => scanComposerTriggers(text).map((token) => token.raw);

describe('triggers while typing', () => {
  test.each([
    ['/', '/'],
    ['/comp', '/comp'],
    ['/spawn:ex', '/spawn:ex'],
    ['one\n/re', '/re'],
    ['／re', '/re'],
    ['@', '@'],
    ['see @src/a.t', '@src/a.t'],
    ['@.env', '@.env'],
    ['@file:docs/Release%20No', '@file:docs/Release%20No'],
    ['@symbol:src/a.ts#par', '@symbol:src/a.ts#par'],
    ['(@src', '@src'],
    ['看一下、@メモ', '@メモ'],
    ['＠src', '@src'],
    ['$', '$'],
    ['use $ui-prim', '$ui-prim'],
    ['#pr-review', '#pr-review'],
    ['Run #pr-review', '#pr-review'],
  ])('%j opens %j', (text, expected) => {
    expect(typing(text)).toBe(expected);
  });

  test.each([
    'packages/ui/src',
    'x /comp',
    '  /comp',
    'user@domain.com',
    '$20',
    '$100',
    '${var}',
    '$ARGUMENTS',
    '$ ',
    '#',
    '# ',
    '# Heading',
    '## Heading',
    '##tag',
    'docs.md#section',
    '[text](#section',
    'repo#191',
    '#191',
    '#11100E',
    '!',
    '!file:src',
    'Fix this!',
    '`@src',
    '```\n@src',
    '~~~\n@src',
    '\\/comp',
    '\\@src',
    '\\$ui',
    '\\#pr',
    '\\\\#pr',
  ])('%j opens nothing', (text) => {
    expect(typing(text)).toBeNull();
  });

  test('the colon keeps a scope, and a path keeps its colon', () => {
    expect(scanComposerTriggers('@commit:ab12, @src/a.ts:42')).toMatchObject([
      { raw: '@commit:ab12', name: 'commit', arg: 'ab12' },
      { raw: '@src/a.ts:42', name: 'src/a.ts:42' },
    ]);
    expect(raws('Ask @agent:explore. Use $tdd! Then `@no` and /mid')).toEqual([
      '@agent:explore',
      '$tdd',
    ]);
  });

  test('each kind belongs to one prefix, and ! has none', () => {
    const all = Object.values(COMPOSER_TRIGGER_KINDS).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(COMPOSER_TRIGGER_KINDS['!']).toEqual([]);
    expect(COMPOSER_TRIGGER_KINDS.$).toEqual(['skill']);
    expect(COMPOSER_TRIGGER_KINDS['#']).toEqual(['snippet']);
    expect(all.every((kind) => composerMentionKindSchema.safeParse(kind).success)).toBe(true);
  });
});

describe('code spans', () => {
  test('tilde fences close only on their own kind, and backticks inside do not matter', () => {
    const text = '~~~md\n```\n@a\n~~~\n@b';
    expect(raws(text)).toEqual(['@b']);
    expect(codeRanges('a ~~strike~~ @b')).toEqual([]);
    expect(raws('```\n@a\n~~~\n```\r\n@b')).toEqual(['@b']);
  });

  test('a fence closes after at most three spaces, or where it was opened', () => {
    expect(raws('```\n   ```\n@a')).toEqual(['@a']);
    expect(raws(' ```\n  ```\n@a')).toEqual(['@a']);
    expect(raws('  ```\n```\n@a')).toEqual(['@a']);
    expect(raws('```\n\t```\n@a')).toEqual([]);
    expect(raws('```\n    ```\n@a')).toEqual([]);
    // In a list item both are indented by a tab.
    expect(raws('\t```\n\t@a\n\t```\n@b')).toEqual(['@b']);
  });

  test('an inline span closes only on a run of exactly as many backticks', () => {
    expect(raws('`a ``@b`` c` @d')).toEqual(['@d']);
    expect(raws('``a ` @b ``` @c`` @d')).toEqual(['@d']);
    expect(raws('``a ``` @b\n@c')).toEqual(['@c']);
  });

  test('stays linear on long hostile input', () => {
    const start = performance.now();
    scanComposerTriggers('@ '.repeat(60_000));
    unescapeComposerText('\\'.repeat(100_000));
    unescapeComposerText('\\@a '.repeat(40_000));
    codeRanges('`a` '.repeat(40_000));
    codeRanges(`\`${' ``'.repeat(40_000)}`);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('!cmd', () => {
  test.each([
    ['!bun test', 'bun test'],
    ['!  git status ', 'git status'],
    ['!', ''],
    ['！ls', 'ls'],
    ['!echo $HOME @{u} `date`', 'echo $HOME @{u} `date`'],
    ['![ -f a ] && ls', '[ -f a ] && ls'],
  ])('%j runs %j', (draft, command) => {
    expect(parseShellSubmission(draft)).toEqual({ command });
  });

  test.each([
    'Fix this!',
    'user!.id',
    '#!/bin/sh',
    ' !ls',
    '!ls\nrm x',
    '!ls\r\nrm x',
    '`!ls`',
    '```\n!ls\n```',
    '\\!bun test',
    '\\\\!bun test',
    '!!',
    '!!! urgent',
    '！！重要',
    '![shot](a.png)',
  ])('%j is a message', (draft) => {
    expect(parseShellSubmission(draft)).toBeNull();
  });
});

describe('backslash escapes', () => {
  test.each([
    ['\\/compact', '/compact'],
    ['a\n\\/compact', 'a\n/compact'],
    ['\\@auth.ts', '@auth.ts'],
    ['see \\@auth.ts', 'see @auth.ts'],
    ['\\$ui-primitives', '$ui-primitives'],
    ['\\#pr-review', '#pr-review'],
    ['\\!bun test', '!bun test'],
    ['\\{{arguments}}', '{{arguments}}'],
    ['x\\{{a}}', 'x{{a}}'],
    ['\\\\/compact', '\\/compact'],
    ['\\\\@auth.ts', '\\@auth.ts'],
    ['\\\\$ui-primitives', '\\$ui-primitives'],
    ['\\\\#pr-review', '\\#pr-review'],
    ['\\\\!bun test', '\\!bun test'],
    ['\\$ARGUMENTS-extra', '$ARGUMENTS-extra'],
    ['\\\\{{arguments}}', '\\{{arguments}}'],
  ])('%j is sent as %j', (draft, sent) => {
    expect(unescapeComposerText(draft)).toBe(sent);
  });

  test.each([
    'C:\\Users\\name',
    'packages\\ui\\src',
    '\\\\server\\share',
    'C:\\$Recycle.Bin',
    'C:\\#notes',
    'foo\\@bar',
    '\\# Heading',
    '\\#191',
    '\\$20',
    '\\$ARGUMENTS',
    '\\d+\\w+',
    'say \\!bun',
    '\\!one\ntwo',
    '\\!!',
    'a \\/compact',
    '`echo \\$HOME`',
    '```\n\\@a \\{{b}}\n```',
    '~~~\n\\@a\n~~~',
  ])('%j is left alone', (draft) => {
    expect(unescapeComposerText(draft)).toBe(draft);
  });

  test('a backtick in the name of a chip hides nothing after it', () => {
    const chip = '[image: `a.png]';
    expect(unescapeComposerText(`${chip} \\@a.ts`, [[0, chip.length]])).toBe(`${chip} @a.ts`);
  });

  test('chips whose names overlap hide nothing after them', () => {
    const text = '@file:a @file:abc `literal` \\@z';
    const chips: [number, number][] = [
      [0, 7],
      [8, 15],
      [8, 17],
    ];
    expect(unescapeComposerText(text, chips)).toBe('@file:a @file:abc `literal` @z');
  });

  test('a chip at the start needs no backslash when the message comes back', () => {
    expect(escapeComposerText('!file:src/a.ts', [[0, 14]])).toBe('!file:src/a.ts');
    expect(escapeComposerText('!file:src/a.ts')).toBe('\\!file:src/a.ts');
  });

  test('the backslash in front of a chip stays', () => {
    expect(unescapeComposerText('\\@file:a.ts', [[1, 11]])).toBe('\\@file:a.ts');
  });

  test('a message that goes back into the composer is sent the same again', () => {
    expect(escapeComposerText('!bun test')).toBe('\\!bun test');
    expect(escapeComposerText('/compact now')).toBe('\\/compact now');
    expect(escapeComposerText('ask @explore about $tdd')).toBe('ask @explore about $tdd');
    // Deterministic pseudo-random text over the characters that matter.
    const alphabet = [
      '\\',
      '\\',
      '!',
      '/',
      '@',
      '$',
      '#',
      '{{',
      '`',
      '```',
      '~~~',
      '\n',
      ' ',
      'a',
      'B',
      '1',
      '(',
      '、',
      '＠',
      '！',
    ];
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let round = 0; round < 20_000; round += 1) {
      const text = Array.from({ length: 1 + next(12) }, () => alphabet[next(alphabet.length)]).join(
        '',
      );
      const draft = escapeComposerText(text);
      expect(unescapeComposerText(draft)).toBe(text);
      expect(parseShellSubmission(draft)).toBeNull();
    }
  });
});
