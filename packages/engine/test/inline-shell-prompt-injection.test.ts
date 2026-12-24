import { describe, expect, test } from 'bun:test';
import {
  type InlineShellRun,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
} from '@usagii/shared';
import { prependTerminalRunsToPrompt } from '../src/shell/prompt-injection';

function run(overrides: Partial<InlineShellRun> = {}): InlineShellRun {
  return {
    runId: 'cb:turn-1:0:a1',
    threadId: 'thread-1',
    command: 'git status --short',
    cwd: '/workspace/app',
    target: 'bash',
    status: 'success',
    exitCode: 0,
    output: ' M src/index.ts',
    outputTruncated: false,
    tokenCount: 12,
    maskedSecretCount: 0,
    spilledArtifactId: null,
    includeInNextPrompt: true,
    attachedToTurnId: null,
    startedAt: 1,
    completedAt: 2,
    durationMs: 1,
    ...overrides,
  } as InlineShellRun;
}

describe('prependTerminalRunsToPrompt', () => {
  test('leaves the prompt alone when nothing is pending', () => {
    expect(prependTerminalRunsToPrompt('hello', [])).toBe('hello');
  });

  test('a plain prompt reads back as the same text plus the terminal runs', () => {
    const text = prependTerminalRunsToPrompt('why is index.ts modified?', [run()]);
    const parsed = parseUserTurnEnvelope(text);
    expect(parsed.prompt).toBe('why is index.ts modified?');
    expect(parsed.terminalRuns?.map((r) => r.command)).toEqual(['git status --short']);
    expect(parsed.terminalRuns?.[0]?.output).toBe(' M src/index.ts');
  });

  test('joins an existing envelope instead of nesting a second one', () => {
    const withPill = serializeUserTurnEnvelope({
      prompt: 'explain a.ts',
      pills: [{ prefix: '#', kind: 'file', ref: 'src/a.ts', label: 'a.ts' }],
    });
    expect(parseUserTurnEnvelope(withPill).refs).toHaveLength(1);
    const text = prependTerminalRunsToPrompt(withPill, [
      run(),
      run({ runId: 'r2', command: 'ls' }),
    ]);
    const parsed = parseUserTurnEnvelope(text);
    expect(parsed.prompt).toBe('explain a.ts');
    expect(parsed.terminalRuns?.map((r) => r.command)).toEqual(['git status --short', 'ls']);
  });

  test('a prompt that only looks like an envelope stays prompt text', () => {
    const literal = '<attached_context> is a tag name I saw';
    const parsed = parseUserTurnEnvelope(prependTerminalRunsToPrompt(literal, [run()]));
    expect(parsed.prompt).toBe(literal);
    expect(parsed.terminalRuns).toHaveLength(1);
  });

  test('fits multiple large or spilled runs within the turn prompt limit', () => {
    const largeRun1 = run({
      runId: 'r-big-1',
      command: 'npm test',
      output: 'A'.repeat(10_000),
      spilledArtifactId: 'art_1',
    });
    const largeRun2 = run({
      runId: 'r-big-2',
      command: 'npm run build',
      output: 'B'.repeat(10_000),
      llmExcerpt: `${'H'.repeat(16_000)}\n${'T'.repeat(16_000)}`,
      spilledArtifactId: 'art_2',
    });
    const MAX = 16_384;
    const combined = prependTerminalRunsToPrompt('fix the build', [largeRun1, largeRun2], MAX);
    expect(Buffer.byteLength(combined, 'utf8')).toBeLessThanOrEqual(MAX);
    expect(combined).toContain('artifact_id="art_1"');
    expect(combined).toContain('artifact_id="art_2"');
    const parsed = parseUserTurnEnvelope(combined);
    expect(parsed.prompt).toBe('fix the build');
    expect(parsed.terminalRuns).toHaveLength(2);
  });
});
