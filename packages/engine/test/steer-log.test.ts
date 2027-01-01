import { describe, expect, test } from 'bun:test';
import { withSteers } from '../src/context/steer-text';
import { createSliceWriter } from '../src/turns/flush-slices';
import { createSteerLog, takeSteer } from '../src/turns/steer-turn';
import { TurnQueueController } from '../src/turns/turn-queue';

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));

function setup() {
  const saved: string[] = [];
  const fail = { next: false };
  const turn = {
    threadId: 't',
    turnId: 'turn',
    presetId: 'builder',
    thoughtChunks: [] as Uint8Array[],
    thoughtTotalBytes: 0,
    committedSeq: null as string | null,
  };
  const think = (text: string): void => {
    turn.thoughtChunks.push(bytes(text));
    turn.thoughtTotalBytes += bytes(text).length;
  };
  const queue = new TurnQueueController({ isTurnActive: () => true });
  const worker = {
    acpOp: async (_op: string, input: { payload: { prompt: string }; idempotencyKey: string }) => {
      if (fail.next) {
        fail.next = false;
        throw new Error('busy');
      }
      saved.push(`${input.idempotencyKey} ${input.payload.prompt}`);
      return { seq: '7' };
    },
  };
  const log = createSteerLog(worker as never, 'p', queue, turn);
  const writeThoughts = createSliceWriter(async ({ text }) => {
    saved.push(`thought ${text}`);
  });
  const steer = (id: string, prompt: string) =>
    queue.enqueue({ id, threadId: 't', prompt, mode: 'steer' });
  return { saved, fail, turn, think, log, writeThoughts, steer };
}

describe('createSteerLog', () => {
  test('a note is saved between the thinking before it and the thinking after it', async () => {
    const { saved, turn, think, log, writeThoughts, steer } = setup();
    think('before');
    steer('a', 'use blue');
    expect(takeSteer(log)).toContain('use blue');
    think('after');
    expect(log.waiting()).toBe(true);
    await log.write(writeThoughts);
    expect(saved).toEqual(['thought before', 'st:turn:1 use blue', 'thought after']);
    expect(log.waiting()).toBe(false);
    expect(turn.committedSeq).toBe('7');
  });

  test('a note that could not be saved is saved by the next flush, still in place', async () => {
    const { saved, fail, think, log, writeThoughts, steer } = setup();
    think('before');
    steer('a', 'one');
    steer('b', 'two');
    takeSteer(log);
    think('after');
    fail.next = true;
    await expect(log.write(writeThoughts)).rejects.toThrow('busy');
    await log.write(writeThoughts);
    expect(saved).toEqual(['thought before', 'st:turn:1 one', 'st:turn:2 two', 'thought after']);
  });
});

test('later turns still see what the user steered with', () => {
  expect(withSteers('build it', undefined)).toBe('build it');
  expect(withSteers('build it', ['in blue'])).toBe(
    'build it\n\n[Sent while you were working]: in blue',
  );
});
