import { describe, expect, test } from 'bun:test';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { liveChat } from './helpers/live-chat';
import { memoryWorker } from './helpers/memory-worker';
import { temps } from './helpers/snapshot-repo';

type Call = (method: string, input?: unknown) => Promise<unknown>;

/** A worker whose writes of `method` (of one `kind`) fail as `plan` says: before they are stored, or after. */
function failing(
  target: 'turn' | 'acpOp',
  method: string,
  plan: ('before' | 'after')[],
  kind?: string,
) {
  const { db, worker } = memoryWorker();
  const real = Reflect.get(worker, target) as Call;
  let failures = 0;
  const call: Call = async (name, input) => {
    const meant =
      name === method && (!kind || (input as { kind?: string } | undefined)?.kind === kind);
    const fail = meant ? plan.shift() : undefined;
    if (fail) failures += 1;
    if (fail === 'before') throw new Error('disk busy');
    const result = await real(name, input);
    if (fail === 'after') throw new Error('answer lost');
    return result;
  };
  Reflect.set(worker, target, call);
  return { db, worker: worker as SqliteWorkerClient, failures: () => failures };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 30));

async function reply(faulty: ReturnType<typeof failing>, kind: 'text.range' | 'thought.range') {
  const live = await liveChat({
    root: temps.make('usagii-flush-'),
    worker: faulty.worker,
    script: async () => {
      await pause();
      return [
        { kind: 'thought', text: 'first idea, ', ordinal: 0 },
        { kind: 'thought', text: 'second idea', ordinal: 1 },
        { kind: 'text', text: 'one ', tokenIndex: 0 },
        { kind: 'text', text: 'two ', tokenIndex: 1 },
      ];
    },
  });
  await live.send('go');
  const rows = (await live.rows()).filter((row) => row.kind === kind);
  faulty.db.close();
  return rows.map((row) => (JSON.parse(row.payloadJson ?? '{}') as { text: string }).text).join('');
}

describe('a reply whose saving fails for a moment', () => {
  test.each([
    ['nothing was stored', ['before'] as ('before' | 'after')[]],
    ['only the answer was lost', ['after'] as ('before' | 'after')[]],
    ['it fails twice', ['before', 'after'] as ('before' | 'after')[]],
  ])('keeps its text whole and once: %s', async (_name, plan) => {
    const faulty = failing('turn', 'appendText', [...plan]);
    expect(await reply(faulty, 'text.range')).toBe('one two reply to go');
    expect(faulty.failures()).toBe(plan.length);
  });

  test.each([
    ['nothing was stored', ['before'] as ('before' | 'after')[]],
    ['only the answer was lost', ['after'] as ('before' | 'after')[]],
  ])('keeps its thoughts whole and once: %s', async (_name, plan) => {
    const faulty = failing('acpOp', 'appendAcpEvent', [...plan], 'thought.range');
    expect(await reply(faulty, 'thought.range')).toBe('first idea, second idea');
    expect(faulty.failures()).toBe(plan.length);
  });
});
