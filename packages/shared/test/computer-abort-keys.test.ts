import { expect, test } from 'bun:test';
import {
  COMPUTER_ABORT_DEFAULT_KEYS,
  computerAbortKeys,
  computerAbortKeysProblem,
} from '../src/index';

const CASES: { keys: string; problem: string | null }[] = await Bun.file(
  new URL('../fixtures/computer-abort-keys.json', import.meta.url),
).json();

test('Settings and the desktop host judge the same keys alike', () => {
  expect(CASES.length).toBeGreaterThan(20);
  const judged = CASES.map(({ keys }) => ({ keys, problem: computerAbortKeysProblem(keys) }));
  expect(judged).toEqual(CASES as typeof judged);
});

test('the stop shortcut always has keys that work', () => {
  expect(computerAbortKeysProblem(COMPUTER_ABORT_DEFAULT_KEYS)).toBeNull();
  expect(computerAbortKeys('Mod+Shift+F9')).toBe('Mod+Shift+F9');
  for (const own of [undefined, null, 'K', ['G', 'G']]) {
    expect(computerAbortKeys(own)).toBe(COMPUTER_ABORT_DEFAULT_KEYS);
  }
  expect(computerAbortKeysProblem('constructor+__proto__+K')).toBe('unsupported');
  expect(computerAbortKeysProblem('constructor+ctrl+K')).toBe('unsupported');
});
