import { expect, test } from 'bun:test';
import {
  mapToolSteps,
  type ToolActivity,
  visibleThinkingChips,
} from '../src/components/chat/thinking/thinking-steps';

const tool = (id: string, toolKind: string, extra: Partial<ToolActivity> = {}): ToolActivity => ({
  kind: 'tool',
  id,
  toolCallId: id,
  title: id,
  toolKind,
  status: 'completed',
  ...extra,
});

test('joins back-to-back reads, and keeps one step per search or command', () => {
  const steps = mapToolSteps(
    [
      tool('search', 'search', { query: 'Lisbon' }),
      tool('fetch', 'fetch', { urls: ['https://example.com/trips'] }),
      tool('read-1', 'read', { paths: ['src/a.ts'] }),
      tool('read-2', 'read', { paths: ['src/b.ts'] }),
      tool('run-1', 'execute', { command: 'ls' }),
      tool('run-2', 'execute', { command: 'pwd' }),
    ],
    false,
  );
  expect(steps.map(({ kind }) => kind)).toEqual(['search', 'search', 'read', 'execute', 'execute']);
  expect(steps[0]?.chips.map(({ label }) => label)).toEqual(['Lisbon']);
  expect(steps[1]?.chips.map(({ label }) => label)).toEqual(['example.com/trips']);
  expect(steps[2]?.chips.map(({ label }) => label)).toEqual(['a.ts', 'b.ts']);
});

test('marks non-zero execute exit codes as failed and extracts shell description', () => {
  const steps = mapToolSteps(
    [
      tool('sh-1', 'execute', {
        title: 'shell',
        status: 'completed',
        command: 'git status',
        description: 'Check repository status',
        exitCode: 1,
      }),
    ],
    false,
  );
  expect(steps[0]).toMatchObject({
    kind: 'execute',
    state: 'failed',
    failed: true,
    value: 'git status',
    description: 'Check repository status',
    exitCode: 1,
  });
});

test('shows the first four chips and counts the rest', () => {
  const chips = Array.from({ length: 7 }, (_, i) => ({ label: String(i), detail: String(i) }));
  expect(visibleThinkingChips(chips, false)).toEqual({ chips: chips.slice(0, 4), more: 3 });
  expect(visibleThinkingChips(chips, true)).toEqual({ chips, more: 0 });
});

test('grouped tools keep every outputRef deduped by digest, with the singular as first', () => {
  const refA = { digest: 'a'.repeat(64), byteLength: 20_000 };
  const refB = { digest: 'b'.repeat(64), byteLength: 30_000 };
  // Consecutive reads group into one step (executes intentionally split).
  const steps = mapToolSteps(
    [
      tool('read-1', 'read', { paths: ['src/a.ts'], outputRef: refA }),
      tool('read-2', 'read', { paths: ['src/b.ts'], outputRef: refB }),
      tool('read-3', 'read', { paths: ['src/c.ts'], outputRef: refA }),
    ],
    false,
  );
  expect(steps).toHaveLength(1);
  expect(steps[0]?.kind).toBe('read');
  expect(steps[0]?.toolCallCount).toBe(3);
  expect(steps[0]?.outputRefs).toEqual([refA, refB]);
  expect(steps[0]?.outputRef).toEqual(refA);
});

test('a tool waiting to start, e.g. for a permission, is still running while the turn is', () => {
  const activity = [tool('done', 'read'), tool('run', 'execute', { status: 'pending' })];
  expect(mapToolSteps(activity, true).map((step) => step.state)).toEqual(['past', 'current']);
  expect(mapToolSteps(activity, false).at(-1)?.state).toBe('past');
});
