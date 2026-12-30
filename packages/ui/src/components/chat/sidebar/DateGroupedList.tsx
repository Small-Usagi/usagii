import type { JSX } from '@solidjs/web';
import type { ThreadListItem } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { createFlipList } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { type DateBucket, groupByDate, msUntilNextDay } from './sidebar-dates';

export interface DateGroupedListProps {
  /** The sessions to show, already filtered and sorted the way the pane's Sort by asks. */
  readonly threads: readonly ThreadListItem[];
  /** True for the Oldest sort, which runs the groups oldest first too. */
  readonly oldestFirst: boolean;
  /** Unsent new sessions, shown at the top of Today. */
  readonly drafts: () => JSX.Element;
  readonly hasDrafts: boolean;
  /** One day's sessions (a `LimitedThreadList`), under the drafts if given. Reads them live, so an update keeps the list. */
  readonly renderList: (
    threads: () => readonly ThreadListItem[],
    drafts?: () => JSX.Element,
  ) => JSX.Element;
  /** The clock, for tests. */
  readonly now?: () => number;
}

/**
 * The sessions pane's By date view: one heading per day or span (Today, Yesterday, 3 days ago,
 * 2 weeks ago…) over the sessions last active then, from every project at once.
 */
export function DateGroupedList(props: DateGroupedListProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const now = createMemo(() => props.now ?? Date.now);
  // Counts up when the day may have changed: at midnight, and on return to a window that slept through it.
  const [dayCheck, setDayCheck] = createSignal(0);
  createEffect(
    () => ({ check: dayCheck(), clock: now() }),
    ({ clock }) => {
      const recheck = (): void => {
        setDayCheck((count) => count + 1);
      };
      const onVisibilityChange = (): void => {
        if (document.visibilityState === 'visible') recheck();
      };
      const timer = setTimeout(recheck, msUntilNextDay(clock()));
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    },
  );
  const groups = createMemo(() => {
    dayCheck();
    return groupByDate(props.threads, now()(), props.oldestFirst);
  });
  const label = (bucket: DateBucket): string => {
    switch (bucket.kind) {
      case 'today':
        return t('chat.threads.date.today');
      case 'yesterday':
        return t('chat.threads.date.yesterday');
      case 'days':
        return t('chat.threads.date.daysAgo', { count: String(bucket.count) });
      case 'weeks':
        return bucket.count === 1
          ? t('chat.threads.date.weekAgo')
          : t('chat.threads.date.weeksAgo', { count: String(bucket.count) });
      case 'months':
        return bucket.count === 1
          ? t('chat.threads.date.monthAgo')
          : t('chat.threads.date.monthsAgo', { count: String(bucket.count) });
      case 'years':
        return bucket.count === 1
          ? t('chat.threads.date.yearAgo')
          : t('chat.threads.date.yearsAgo', { count: String(bucket.count) });
    }
  };
  // Drafts are new, so they lead Today, which shows even when only drafts are in it.
  const draftsFirst = (): boolean => props.hasDrafts && !props.oldestFirst;
  const draftsLast = (): boolean => props.hasDrafts && props.oldestFirst;
  const hasToday = (): boolean => groups().some((group) => group.bucket.kind === 'today');
  const todayHeading = (): JSX.Element => (
    <h3 class="ura-sidebar-date-heading">{t('chat.threads.date.today')}</h3>
  );
  return (
    <div class="ura-sidebar-date-list" data-sb-dates>
      <Show when={draftsFirst() && !hasToday()}>
        <section class="ura-sidebar-group" data-date-group="today">
          {todayHeading()}
          <ul class="ura-thread-list">{props.drafts()}</ul>
        </section>
      </Show>
      <For each={groups()} keyed={(group) => group.key}>
        {(group) => (
          <section class="ura-sidebar-group" data-date-group={group().key}>
            <h3 class="ura-sidebar-date-heading">{label(group().bucket)}</h3>
            {untrack(() => props.renderList)(
              () => group().threads,
              () => (
                <Show when={group().bucket.kind === 'today' && props.hasDrafts}>
                  {props.drafts()}
                </Show>
              ),
            )}
          </section>
        )}
      </For>
      <Show when={draftsLast() && !hasToday()}>
        <section class="ura-sidebar-group" data-date-group="today">
          {todayHeading()}
          <ul class="ura-thread-list">{props.drafts()}</ul>
        </section>
      </Show>
    </div>
  );
}

/**
 * The groups of the By date view, each holding its own date list. They can be dragged like in All
 * projects: the list is a `data-sb-root` over the full saved top-level order (`keys`, as
 * `group:<id>` and `project:<id>`), and each group's index is its place in that order. Its own
 * FLIP list makes a dropped group spring into place, as in All projects.
 */
export function ByDateGroups(props: {
  readonly keys: readonly string[];
  readonly renderGroup: (groupId: string, index: () => number) => JSX.Element;
}): JSX.Element {
  const groupIds = () =>
    props.keys.filter((key) => key.startsWith('group:')).map((key) => key.slice('group:'.length));
  const flipRef = createFlipList();
  return (
    <Show when={groupIds().length > 0}>
      <div
        class="ura-sidebar-tree"
        ref={flipRef}
        data-sb-root
        data-sb-count={String(props.keys.length)}
      >
        <For each={groupIds()}>
          {(groupId) => props.renderGroup(groupId, () => props.keys.indexOf(`group:${groupId}`))}
        </For>
      </div>
    </Show>
  );
}
