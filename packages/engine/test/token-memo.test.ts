import { expect, test } from 'bun:test';
import { memoizeTokenCounts } from '../src/context/token-memo';

const long = (name: string): string => `${name} `.repeat(40);

test('counts each long text once, and forgets the one unused for longest', () => {
  const counted: string[] = [];
  const count = memoizeTokenCounts((text) => {
    counted.push(text);
    return text.length;
  }, 2);
  expect([count(long('a')), count(long('a')), count(long('b'))]).toEqual([80, 80, 80]);
  expect(counted).toHaveLength(2);
  count(long('a'));
  count(long('c'));
  count(long('a'));
  expect(counted).toHaveLength(3);
  count(long('b'));
  expect(counted).toHaveLength(4);
});
