import type { JSX } from '@solidjs/web';
import type { ThreadListItem } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { type DateBucket, groupByDate } from './sidebar-dates';

export interface DateGroupedListProps {
  /** The sessions to show, already filtered and sorted the way the pane's Sort by asks. */
  readonly threads: readonly ThreadListItem[];
  /** True for the Oldest sort, which runs the groups oldest first too. */
  readonly oldestFirst: boolean;
  /** Unsent new sessions, shown at the top of Today. */
  readonly drafts: () => JSX.Element;
  readonly hasDrafts: boolean;
  readonly renderRow: (item: ThreadListItem) => JSX.Element;
  /** The clock, for tests. */
  readonly now?: () => number;
}

/**
 * The sessions pane's By date view: one heading per day or span (Today, Yesterday, 3 days ago,
 * 2 weeks ago…) over the sessions last active then, from every project at once.
 */
export function DateGroupedList(props: DateGroupedListProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const groups = createMemo(() =>
    groupByDate(props.threads, (props.now ?? Date.now)(), props.oldestFirst),
  );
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
            <ul class="ura-thread-list">
              <Show when={group().bucket.kind === 'today' && props.hasDrafts}>
                {props.drafts()}
              </Show>
              <For each={group().threads}>{props.renderRow}</For>
            </ul>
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
