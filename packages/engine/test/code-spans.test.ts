import { expect, test } from 'bun:test';
import { outsideCodeSpans } from '../src/genui/code-spans';

test('a code span ends at as many backticks as it began with', () => {
  expect(outsideCodeSpans('no code')).toBe('no code');
  expect(outsideCodeSpans('a `b` c ``d`e`` f')).toBe('a  c  f');
  expect(outsideCodeSpans('a ``b` c')).toBe('a ``b` c');
  expect(outsideCodeSpans('a `b` c `d')).toBe('a  c `d');
});

test('a long line of backticks that never match is read in one pass', () => {
  const line = Array.from({ length: 3_000 }, (_, i) => `${'`'.repeat(i + 1)}a`).join('');
  const start = performance.now();
  expect(outsideCodeSpans(line)).toBe(line);
  expect(performance.now() - start).toBeLessThan(1_000);
});
