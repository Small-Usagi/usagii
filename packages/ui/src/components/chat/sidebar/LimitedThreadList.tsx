import type { JSX } from '@solidjs/web';
import type { ThreadListItem } from '@usagii/shared';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { ChevronDown } from '../../../primitives/icon';
import { Collapse, createFlipList } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface LimitedThreadListProps {
  readonly threads: readonly ThreadListItem[];
  /** Unsent new sessions, always shown above the sessions and not counted. */
  readonly drafts?: JSX.Element;
  /** Sessions shown before "Show more"; 0 shows all. */
  readonly limit: number;
  /** Sessions that stay in view past the limit: the open one, and ones that run or wait for an answer. */
  readonly keepShown: (item: ThreadListItem) => boolean;
  /** Draws one row. `item` is an accessor: a renamed or refreshed session updates its row instead of replacing it. */
  readonly renderRow: (item: () => ThreadListItem) => JSX.Element;
}

interface Split {
  readonly limit: number;
  readonly shown: readonly ThreadListItem[];
  readonly rest: readonly ThreadListItem[];
}

/**
 * One list of sessions in the sessions pane, cut to the "Sessions per list" setting. The rest folds out under it
 * with the accordion timing, behind a "Show 5 more" / "Show less" row. While it is open, picking a session
 * does not move it between the two parts; only the sort order does, so the list always reads in order.
 */
export function LimitedThreadList(props: LimitedThreadListProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const restId = createUniqueId();
  const flipRef = createFlipList();
  const restFlipRef = createFlipList();
  const [expanded, setExpanded] = createSignal(false);
  const split = createMemo((prev: Split | undefined): Split => {
    const all = props.threads;
    const limit = props.limit;
    if (limit <= 0 || all.length <= limit) return { limit, shown: all, rest: [] };
    const before =
      expanded() && prev?.limit === limit ? new Set(prev.shown.map((item) => item.threadId)) : null;
    const shown: ThreadListItem[] = [];
    const rest: ThreadListItem[] = [];
    for (const [index, item] of all.entries()) {
      const keep = index < limit || (before ? before.has(item.threadId) : props.keepShown(item));
      (keep ? shown : rest).push(item);
    }
    return { limit, shown, rest };
  });
  // While open, new or re-sorted sessions can leave nothing to fold; "Show less" stays all the same.
  const cut = (): boolean => props.limit > 0 && props.threads.length > props.limit;
  const canFold = (): boolean => split().rest.length > 0 || (expanded() && cut());
  // Another limit, or a list that fits in it: it starts folded again.
  const foldKey = createMemo(() => (cut() ? props.limit : 0));
  createEffect(foldKey, () => {
    setExpanded(false);
  });
  return (
    <div class="ura-thread-lists">
      <ul class="ura-thread-list" ref={flipRef}>
        {props.drafts}
        <For each={split().shown} keyed={(item) => item.threadId}>
          {(item) => props.renderRow(item)}
        </For>
      </ul>
      <Show when={canFold()}>
        <Collapse id={restId} open={expanded()} lazy>
          <ul class="ura-thread-list" ref={restFlipRef}>
            <For each={split().rest} keyed={(item) => item.threadId}>
              {(item) => props.renderRow(item)}
            </For>
          </ul>
        </Collapse>
        <button
          type="button"
          class="ura-sidebar-more"
          aria-expanded={expanded() ? 'true' : 'false'}
          aria-controls={restId}
          data-sb-nodrag
          onClick={() => setExpanded((open) => !open)}
        >
          <span class="ura-sidebar-more-icon" data-open={expanded() ? 'true' : undefined}>
            <ChevronDown class="stroke-icon w-3 h-3" aria-hidden="true" />
          </span>
          {expanded()
            ? t('chat.threads.showLess')
            : t('chat.threads.showMore', { count: String(split().rest.length) })}
        </button>
      </Show>
    </div>
  );
}
