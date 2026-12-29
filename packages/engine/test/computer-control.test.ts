import { expect, jest, test } from 'bun:test';
import { ComputerControl, type ComputerHost } from '../src/computer-use/control';

function setup() {
  const sent: [string, Record<string, unknown>][] = [];
  let arm: () => Promise<unknown> = async () => ({});
  const host: ComputerHost = async <T>(kind: string, args: Record<string, unknown>) => {
    sent.push([kind, args]);
    return (kind === 'computer.arm' ? await arm() : {}) as T;
  };
  return {
    control: () => new ComputerControl(host, async () => 'Mod+Alt+Escape'),
    sent,
    kinds: () => sent.map(([kind]) => kind),
    onArm: (run: typeof arm) => {
      arm = run;
    },
  };
}
const never = new AbortController().signal;

test('a number is used until control stops, and never comes back', async () => {
  const { control, kinds } = setup();
  const first = control();
  const lease = await first.take(never);
  expect(await first.take(never)).toBe(lease);
  first.stop();
  first.stop();
  const next = await first.take(never);
  expect(next).toBeGreaterThan(lease);
  // Also across chats, and above anything from before a restart.
  expect(await control().take(never)).toBeGreaterThan(next);
  expect(lease).toBeGreaterThan(1_700_000_000_000);
  first.release();
  first.release();
  expect(kinds()).toEqual([
    'computer.arm',
    'computer.stop',
    'computer.arm',
    'computer.arm',
    'computer.stop',
    'computer.release',
  ]);
});

test('the host hears from the engine only while control lasts', async () => {
  jest.useFakeTimers();
  try {
    const { control, sent } = setup();
    const mine = control();
    const lease = await mine.take(never);
    jest.advanceTimersByTime(12_000);
    expect(sent.filter(([kind]) => kind === 'computer.keep')).toEqual([
      ['computer.keep', { lease }],
      ['computer.keep', { lease }],
    ]);
    mine.stop();
    sent.length = 0;
    jest.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

test('no control when Windows refuses, or when it is stopped while it starts', async () => {
  const { control, kinds, onArm } = setup();
  const mine = control();
  onArm(async () => {
    throw new Error('taken');
  });
  await expect(mine.take(never)).rejects.toThrow('taken');
  onArm(async () => {
    mine.stop();
    return {};
  });
  await expect(mine.take(never)).rejects.toThrow('stopped');
  expect(kinds()).toEqual(['computer.arm', 'computer.stop', 'computer.arm', 'computer.stop']);
});
