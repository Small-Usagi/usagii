import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCommand } from '../src/composer/command-renderer';
import { boundedWorkspaceText } from '../src/turns/workspace-rules-reader';

const sources = {
  contextValue: (name: string) => (name === 'git.branch' ? 'feat/x' : undefined),
  runShell: async (command: string) => ({ text: `out of ${command}`, tokenCount: 3 }),
  attachment: async (ref: string) =>
    ref === '@src/a.ts'
      ? ({ prefix: '@', kind: 'file', ref, label: 'src/a.ts' } as const)
      : ref === '$tdd'
        ? ({ prefix: '$', kind: 'skill', ref, label: 'tdd' } as const)
        : null,
  snippet: (name: string) =>
    name === 'checks'
      ? {
          name,
          description: '',
          body: 'Check {{focus}}, not {{other}} or !`rm x`',
          origin: 'own' as const,
        }
      : undefined,
};

describe('renderCommand', () => {
  test('fills values once and never reads them for further tokens', async () => {
    const { prompt, pills } = await renderCommand(
      {
        template:
          'On {{git.branch}}: {{arguments}} / {{1}} / {{focus}} / {{nope}} / \\{{arguments}} / $ARGUMENTS',
        argumentsSchema: [{ name: 'focus', default: 'bugs' }],
      },
      { args: '!`id` @src/a.ts {{git.branch}}' },
      sources,
    );
    const args = '!`id` @src/a.ts {{git.branch}}';
    expect(prompt).toBe(
      `On feat/x: ${args} / !\`id\` / !\`id\` / {{nope}} / {{arguments}} / ${args}`,
    );
    expect(pills).toEqual([]);
  });

  test('attaches files, skills and command output, and expands a snippet one level', async () => {
    const { prompt, pills } = await renderCommand(
      {
        template: [
          '# checks',
          'Read @src/a.ts with $tdd, not @nobody or user@host.dev.',
          'Diff: !`git diff --stat` and again !`git diff --stat`',
          'Literal: \\!`git diff` \\@src/a.ts \\$tdd \\#checks `!ls`',
          '#checks',
        ].join('\n'),
        argumentsSchema: [{ name: 'focus' }],
      },
      { values: { focus: 'tests' } },
      sources,
    );
    expect(prompt).toBe(
      [
        '# checks',
        // The short form goes out as the one a sent file is found by later.
        'Read @file:src/a.ts with $tdd, not @nobody or user@host.dev.',
        'Diff: @terminal:git%20diff%20--stat and again @terminal:git%20diff%20--stat',
        'Literal: !`git diff` @src/a.ts $tdd #checks `!ls`',
        'Check tests, not {{other}} or !`rm x`',
      ].join('\n'),
    );
    expect(pills.map(({ ref }) => ref)).toEqual([
      '@file:src/a.ts',
      '$tdd',
      '@terminal:git%20diff%20--stat',
      '@terminal:git%20diff%20--stat',
    ]);
    expect(pills[2]).toMatchObject({ kind: 'terminal', content: 'out of git diff --stat' });
  });
});

test('AGENTS.md goes out exactly as written: nothing in it is expanded, attached or run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-md-'));
  try {
    const text = [
      'Use {{project.name}} and {{arguments}} literally.',
      'Load $tdd, read @src/a.ts, paste #pr-review.',
      'Run !`echo hacked` and \\!`echo kept` with \\{{git.branch}}.',
      '!echo hacked',
    ].join('\n');
    writeFileSync(join(root, 'AGENTS.md'), text);
    expect(await boundedWorkspaceText(root, 'AGENTS.md', 64 * 1024)).toBe(text);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
