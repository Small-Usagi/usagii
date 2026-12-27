import { describe, expect, test } from 'bun:test';
import type { ThreadListItem } from '@usagii/shared';
import {
  dateBucket,
  groupByDate,
  msUntilNextDay,
} from '../src/components/chat/sidebar/sidebar-dates';

const now = new Date(2026, 11, 27, 9, 30).getTime();
const daysBack = (days: number, hour = 12): number =>
  new Date(2026, 11, 27 - days, hour, 0).getTime();
const item = (threadId: string, updatedAt: number): ThreadListItem => ({
  threadId,
  title: threadId,
  archived: false,
  pinned: false,
  updatedAt,
  activeTurnId: null,
});

describe('sidebar date groups', () => {
  test('cuts by calendar day, then weeks, months and years', () => {
    expect(dateBucket(new Date(2026, 11, 27, 0, 5).getTime(), now)).toEqual({ kind: 'today' });
    // Late last night is Yesterday, though fewer than 24 hours have passed.
    expect(dateBucket(new Date(2026, 11, 26, 23, 50).getTime(), now)).toEqual({
      kind: 'yesterday',
    });
    expect(dateBucket(daysBack(2), now)).toEqual({ kind: 'days', count: 2 });
    expect(dateBucket(daysBack(6), now)).toEqual({ kind: 'days', count: 6 });
    expect(dateBucket(daysBack(7), now)).toEqual({ kind: 'weeks', count: 1 });
    expect(dateBucket(daysBack(20), now)).toEqual({ kind: 'weeks', count: 2 });
    expect(dateBucket(daysBack(28), now)).toEqual({ kind: 'months', count: 1 });
    expect(dateBucket(daysBack(95), now)).toEqual({ kind: 'months', count: 3 });
    expect(dateBucket(daysBack(364), now)).toEqual({ kind: 'months', count: 11 });
    expect(dateBucket(daysBack(365), now)).toEqual({ kind: 'years', count: 1 });
    expect(dateBucket(daysBack(400), now)).toEqual({ kind: 'years', count: 1 });
  });

  test('the next day starts at local midnight', () => {
    expect(now + msUntilNextDay(now)).toBe(new Date(2026, 11, 28).getTime());
  });

  test('keeps the sort order inside a group and runs groups newest first, or oldest first', () => {
    const list = [item('b', daysBack(0, 8)), item('a', daysBack(0, 7)), item('c', daysBack(9))];
    const newest = groupByDate(list, now);
    expect(newest.map((group) => group.key)).toEqual(['today', 'weeks:1']);
    expect(newest[0]?.threads.map((t) => t.threadId)).toEqual(['b', 'a']);
    const oldest = groupByDate([...list].reverse(), now, true);
    expect(oldest.map((group) => group.key)).toEqual(['weeks:1', 'today']);
    expect(oldest[1]?.threads.map((t) => t.threadId)).toEqual(['a', 'b']);
  });
});
