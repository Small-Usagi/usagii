import { expect, test } from 'bun:test';
import { bindCompactSlashCommand } from '../src/lib/compact-slash-command';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

test('/compact shortens the open chat and says why when it does not', async () => {
  const registry = createSlashCommandRegistry();
  const said: string[] = [];
  const asked: string[] = [];
  let thread: string | null = 'chat';
  let reason: string | undefined;
  bindCompactSlashCommand({
    registry,
    activeThreadId: () => thread,
    busy: () => false,
    compact: async (threadId) => {
      asked.push(threadId);
      if (reason === 'broken') return null;
      return {
        threadId,
        compacted: reason === undefined,
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: 0,
        ...(reason ? { reason } : {}),
      };
    },
    t: (key) => key,
    notify: (tone, message) => said.push(`${tone} ${message}`),
  });
  const run = async () => {
    const found = registry.resolve('/compact');
    expect(await found?.entry.run?.({ args: '', text: '/compact' })).not.toBe(false);
  };
  await run();
  expect(asked).toEqual(['chat']);
  expect(said).toEqual([]);
  reason = 'too_few_turns';
  await run();
  reason = 'broken';
  await run();
  thread = null;
  await run();
  expect(asked).toHaveLength(3);
  expect(said).toEqual([
    'info slash.compact.nothing',
    'error slash.compact.failed',
    'info slash.compact.nothing',
  ]);
});
