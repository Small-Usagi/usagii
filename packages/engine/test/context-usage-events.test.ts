import { expect, test } from 'bun:test';
import { TokenCounter } from '../src/context/tokenizer';
import {
  createContextUsageRecorder,
  measureContextUsage,
  reconcileContextUsage,
} from '../src/turns/context-events';

const counter = new TokenCounter();

test('pinned references count as files; the checkpoint and the chat count as messages', () => {
  const usage = measureContextUsage({
    counter,
    family: 'openai',
    context: [
      { content: '<context_checkpoint>\nEarlier work\n</context_checkpoint>', pinned: true },
      { content: '<context_pins>\nfile: src/app.ts\n</context_pins>', pinned: true },
      { content: 'Please fix the build', pinned: false },
    ],
    inputTokens: 400,
    systemTokens: 120,
    toolTokens: 80,
    contextWindow: 200_000,
  });
  expect(usage.files).toBeGreaterThan(0);
  expect(usage.files + usage.messages).toBe(400);
  expect(usage).toMatchObject({ system: 120, tools: 80, contextWindow: 200_000, estimated: true });
});

test("reconciling keeps each part's share and adds up to the provider's total", () => {
  const reported = reconcileContextUsage(
    { system: 100, tools: 100, files: 200, messages: 600, estimated: true },
    2_000,
  );
  expect(reported).toMatchObject({ system: 200, tools: 200, files: 400, messages: 1_200 });
  expect(reported.estimated).toBe(false);
  expect(
    reconcileContextUsage({ system: 0, tools: 0, files: 0, messages: 0, estimated: true }, 50)
      .estimated,
  ).toBe(true);
  const rounded = reconcileContextUsage(
    { system: 1, tools: 1, files: 1, messages: 0, estimated: true },
    2,
  );
  expect(rounded.system + rounded.tools + rounded.files + rounded.messages).toBe(2);
  expect(rounded.estimated).toBe(false);
});

test('the recorder writes an estimate, then a reported row for the same turn', async () => {
  const writes: { eventId: string; kind: string; payload: { usage: { estimated: boolean } } }[] =
    [];
  const worker = {
    acpOp: async <T>(_method: string, input: unknown): Promise<T> => {
      writes.push(input as (typeof writes)[number]);
      return undefined as T;
    },
  };
  const recorder = createContextUsageRecorder(worker, 'p1', 't1', 'turn1');
  recorder.reconcile(500);
  expect(writes).toHaveLength(0);
  recorder.measure({
    counter,
    family: 'openai',
    context: [],
    inputTokens: 300,
    systemTokens: 50,
    toolTokens: 50,
  });
  recorder.reconcile(800);
  await Promise.resolve();
  expect(writes.map((w) => w.eventId)).toEqual([
    'context_usage:turn1:estimate',
    'context_usage:turn1:reported',
  ]);
  expect(writes.every((w) => w.kind === 'context_usage')).toBe(true);
  expect(writes[1]?.payload.usage.estimated).toBe(false);
});
