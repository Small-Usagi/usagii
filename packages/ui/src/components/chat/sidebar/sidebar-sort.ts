import type { ThreadListItem } from '@usagii/shared';

export type ThreadSortMode = 'newest' | 'oldest' | 'created' | 'az' | 'za';

/** A sorted copy of `list` for the sessions pane's Sort by choice. */
export function sortThreadList(
  list: readonly ThreadListItem[],
  mode: ThreadSortMode,
  title: (item: ThreadListItem) => string,
): ThreadListItem[] {
  const copy = [...list];
  switch (mode) {
    case 'newest':
      return copy.sort((a, b) => b.updatedAt - a.updatedAt);
    case 'oldest':
      return copy.sort((a, b) => a.updatedAt - b.updatedAt);
    case 'created':
      return copy.sort((a, b) => (b.createdSeq ?? 0) - (a.createdSeq ?? 0));
    case 'az':
      return copy.sort((a, b) => title(a).localeCompare(title(b)));
    case 'za':
      return copy.sort((a, b) => title(b).localeCompare(title(a)));
  }
}
