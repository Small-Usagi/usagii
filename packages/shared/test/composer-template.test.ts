import { describe, expect, test } from 'bun:test';
import {
  canonicalComposerRef,
  commandValues,
  fileRefPath,
  listTemplateVariables,
  missingRequiredArguments,
  normalizeCommandTemplate,
  parseTemplate,
  templateTabStops,
  templateTakesArguments,
} from '../src/index';

/** Nodes as short strings: `text`, `{name}`, `!command`, `@ref`. */
const shape = (template: string, declared: readonly string[] = []): string[] =>
  parseTemplate(template, declared).map((node) =>
    node.type === 'text'
      ? node.text
      : node.type === 'variable'
        ? `{${node.name}}`
        : node.type === 'shell'
          ? `!${node.command}`
          : `${node.type} ${node.token.raw}`,
  );

describe('parseTemplate', () => {
  test('splits a command file into its active parts', () => {
    expect(
      shape('Fix {{arguments}} on {{ git.branch }}: !`git status` @src/a.ts $tdd #tone'),
    ).toEqual([
      'Fix ',
      '{arguments}',
      ' on ',
      '{git.branch}',
      ': ',
      '!git status',
      ' ',
      'mention @src/a.ts',
      ' ',
      'skill $tdd',
      ' ',
      'snippet #tone',
    ]);
  });

  test('an escaped token is text without its backslash', () => {
    expect(shape('\\{{arguments}} \\!`ls` \\@a.ts \\$tdd \\#tone\n\\/compact')).toEqual([
      '{{arguments}} !`ls` @a.ts $tdd #tone\n/compact',
    ]);
    expect(shape('\\\\{{a}} \\\\!`ls`')).toEqual(['\\{{a}} \\!`ls`']);
  });

  test('code spans are literal, and typed arguments never reach a shell command', () => {
    expect(shape('`{{arguments}} @a $b` and\n```\n!`ls` {{x}}\n```')).toEqual([
      '`{{arguments}} @a $b` and\n```\n!`ls` {{x}}\n```',
    ]);
    expect(shape('!`echo {{arguments}} $ARGUMENTS`')).toEqual(['!echo {{arguments}} $ARGUMENTS']);
  });

  test('headings, plain ! and links are not tokens', () => {
    const text = '# Title #tone\nFix this! user!`x` [a](#tone) ``!`ls` ``';
    expect(shape(text)).toEqual([text]);
  });

  test('a longer run of backticks at the end closes no command', () => {
    expect(parseTemplate('!`echo ok```').some((node) => node.type === 'shell')).toBe(false);
  });

  test('an argument may be called like something every object has', () => {
    const def = { argumentsSchema: [{ name: 'constructor', required: true, default: 'x' }] };
    expect(commandValues(def, { values: {} })('constructor')).toBe('x');
    expect(
      missingRequiredArguments({ argumentsSchema: [{ name: 'toString', required: true }] }, {}),
    ).toEqual(['toString']);
  });

  test('older placeholders still work, also in backticks', () => {
    expect(shape('Run `$ARGUMENTS` in $file, not $file-name or \\$ARGUMENTS', ['file'])).toEqual([
      'Run `',
      '{arguments}',
      '` in ',
      '{file}',
      ', not ',
      'skill $file-name',
      ' or \\$ARGUMENTS',
    ]);
  });
});

describe('command placeholders', () => {
  test('$ARGUMENTS and declared $names are shown as {{…}}', () => {
    expect(
      normalizeCommandTemplate('Review $ARGUMENTS in $file. Keep `$ARGUMENTS`, $other, $20.', [
        'file',
      ]),
    ).toBe('Review {{arguments}} in {{file}}. Keep `$ARGUMENTS`, $other, $20.');
    expect(normalizeCommandTemplate('\\$ARGUMENTS \\\\$file $file', ['file'])).toBe(
      '\\$ARGUMENTS \\\\$file {{file}}',
    );
    const start = performance.now();
    normalizeCommandTemplate('\\'.repeat(100_000), []);
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(templateTakesArguments('a $ARGUMENTS')).toBe(true);
    expect(templateTakesArguments('a {{1}}')).toBe(true);
    expect(templateTakesArguments('a {{file}}')).toBe(false);
  });

  test('values come from the fields, the words, then the defaults', () => {
    const def = {
      argumentsSchema: [
        { name: 'file', required: true },
        { name: 'focus', default: 'tests' },
      ],
    };
    const typed = commandValues(def, { args: ' a.ts  now ' });
    expect(['file', 'focus', 'arguments', '1', '3', 'other'].map(typed)).toEqual([
      'a.ts',
      'now',
      'a.ts  now',
      'a.ts',
      '',
      undefined,
    ]);
    const filled = commandValues(def, { values: { file: 'b.ts', focus: ' ' } });
    expect(filled('focus')).toBe('tests');
    expect(filled('arguments')).toBe('b.ts tests');
    expect(missingRequiredArguments(def, {})).toEqual(['file']);
  });

  test('tab stops skip code and escaped placeholders', () => {
    expect(templateTabStops('{{a}} `{{b}}` \\{{c}} {{project.name}}')).toEqual([
      { name: 'a', start: 0, end: 5 },
      { name: 'project.name', start: 21, end: 37 },
    ]);
    expect(listTemplateVariables('Hi {{name}}, {{ name }} and {{other}}')).toEqual([
      'name',
      'other',
    ]);
  });
});

describe('refs from before this grammar', () => {
  test.each([
    ['!file:src/a.ts', 'file', '@file:src/a.ts'],
    ['!diff', 'diff', '@diff'],
    ['#thread:t1', 'thread', '@thread:t1'],
    ['#billing', 'project', '@project:billing'],
    ['#diff', 'thread', '@thread:diff'],
    ['@explore', 'agent', '@agent:explore'],
    ['@codex', 'harness', '@agent:codex'],
    ['@agent:codex', 'harness', '@agent:codex'],
    ['$tdd', 'skill', '$tdd'],
    ['@file:src/a.ts', 'file', '@file:src/a.ts'],
  ])('%s (%s) reads as %s', (ref, kind, expected) => {
    expect(canonicalComposerRef(ref, kind)).toBe(expected);
  });

  test('a file ref gives its path in either form', () => {
    expect(fileRefPath('!file:docs/Release%20Notes.md')).toBe('docs/Release Notes.md');
    expect(fileRefPath('@file:a.ts')).toBe('a.ts');
    expect(fileRefPath('@folder:src')).toBeNull();
  });
});
