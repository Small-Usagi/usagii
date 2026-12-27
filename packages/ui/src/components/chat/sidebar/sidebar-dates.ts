import type { ThreadListItem } from '@usagii/shared';

/**
 * Date groups for the sessions pane's By date view, cut by calendar day in local time from a
 * session's last activity: Today, Yesterday, then 2 to 6 days ago, 1 to 3 weeks ago, 1 to 11
 * months ago and 1 year ago or more.
 */
export type DateBucket =
  | { readonly kind: 'today' }
  | { readonly kind: 'yesterday' }
  | { readonly kind: 'days' | 'weeks' | 'months' | 'years'; readonly count: number };

const DAY_MS = 86_400_000;

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** How many calendar days lie between `then` and `now` (0 for the same day). */
export function calendarDaysAgo(then: number, now: number): number {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(then)) / DAY_MS));
}

/** Milliseconds from `now` to the next local midnight, when every session's date group can change. */
export function msUntilNextDay(now: number): number {
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return next.getTime() - now;
}

export function dateBucket(then: number, now: number): DateBucket {
  const days = calendarDaysAgo(then, now);
  if (days === 0) return { kind: 'today' };
  if (days === 1) return { kind: 'yesterday' };
  if (days < 7) return { kind: 'days', count: days };
  if (days < 28) return { kind: 'weeks', count: Math.floor(days / 7) };
  if (days < 365)
    return { kind: 'months', count: Math.min(11, Math.max(1, Math.floor(days / 30))) };
  return { kind: 'years', count: Math.floor(days / 365) };
}

/** A stable key for a bucket, and its age rank (0 is newest) for ordering the groups. */
export function bucketKey(bucket: DateBucket): string {
  return 'count' in bucket ? `${bucket.kind}:${bucket.count}` : bucket.kind;
}

function bucketRank(bucket: DateBucket): number {
  switch (bucket.kind) {
    case 'today':
      return 0;
    case 'yesterday':
      return 1;
    case 'days':
      return bucket.count;
    case 'weeks':
      return 7 * bucket.count;
    case 'months':
      return 30 * bucket.count;
    case 'years':
      return 365 * bucket.count;
  }
}

export interface DateGroup {
  readonly key: string;
  readonly bucket: DateBucket;
  readonly threads: readonly ThreadListItem[];
}

/**
 * Files already-sorted sessions into date groups, keeping their order inside each group. Groups run
 * newest first, or oldest first when `oldestFirst` is set (the Oldest sort).
 */
export function groupByDate(
  threads: readonly ThreadListItem[],
  now: number,
  oldestFirst = false,
): DateGroup[] {
  const groups = new Map<string, { bucket: DateBucket; threads: ThreadListItem[] }>();
  for (const item of threads) {
    const bucket = dateBucket(item.updatedAt, now);
    const key = bucketKey(bucket);
    const group = groups.get(key);
    if (group) group.threads.push(item);
    else groups.set(key, { bucket, threads: [item] });
  }
  const list = [...groups.entries()].map(([key, group]) => ({ key, ...group }));
  list.sort((a, b) => bucketRank(a.bucket) - bucketRank(b.bucket));
  return oldestFirst ? list.reverse() : list;
}
