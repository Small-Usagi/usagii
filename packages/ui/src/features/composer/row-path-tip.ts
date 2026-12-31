import { type Accessor, createEffect, onCleanup } from 'solid-js';
import { createSyncedSignal } from '../../lib/sync-signal';
import type { MentionCandidate } from '../../registries/mentionRegistry';

export interface RowPathTip {
  readonly anchor: HTMLElement;
  readonly text: string;
}

const HOVER_DELAY_MS = 350;
const KEY_DELAY_MS = 600;

/** The whole path of a file or folder. Other rows show all they have. */
const pathOf = (row: MentionCandidate | undefined): string | undefined =>
  row && !row.scope && (row.kind === 'file' || row.kind === 'folder') ? row.label : undefined;

/**
 * When the `@` menu shows the path of a row: once the pointer rests on it, or an arrow key stops at it. The menu keeps
 * its rows' elements between searches only as long as the rows, so new rows close it.
 */
export function createRowPathTip(options: {
  readonly open: Accessor<boolean>;
  readonly rows: Accessor<readonly MentionCandidate[]>;
  readonly activeIndex: Accessor<number>;
}) {
  const [shown, setShown] = createSyncedSignal<RowPathTip | null>(null);
  // Kept while the tooltip fades out.
  const [last, setLast] = createSyncedSignal<RowPathTip | null>(null);
  let menu: HTMLElement | undefined;
  /** The row the pointer is on or an arrow key went to. */
  let target: string | null = null;
  let byPointer = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const hide = (): void => {
    clearTimeout(timer);
    target = null;
    if (!stopped) setShown(null);
  };
  const aim = (id: string, delay: number): void => {
    if (id === target) return;
    hide();
    target = id;
    byPointer = delay === HOVER_DELAY_MS;
    const text = pathOf(options.rows().find((row) => row.id === id));
    if (!text) return;
    timer = setTimeout(() => {
      const anchor = [
        ...(menu?.querySelectorAll<HTMLElement>('[role="option"][data-command-item]') ?? []),
      ].find((row) => row.dataset.commandItem === id);
      if (!anchor) return;
      setLast({ anchor, text });
      setShown({ anchor, text });
    }, delay);
  };

  createEffect(
    () => [options.open(), options.rows(), options.activeIndex()] as const,
    ([open, rows, index], before) => {
      if (!open || !before?.[0] || before[1] !== rows) hide();
      else if (before[2] !== index && rows[index]) aim(rows[index].id, KEY_DELAY_MS);
    },
  );
  onCleanup(() => {
    stopped = true;
    clearTimeout(timer);
  });

  return {
    shown,
    last,
    /** `ref` of the menu. */
    watch(el: HTMLElement): void {
      menu = el;
      el.addEventListener(
        'pointermove',
        ({ target: over }) => {
          const row =
            over instanceof Element ? over.closest<HTMLElement>('[data-command-item]') : null;
          const id = row?.dataset.commandItem;
          if (id) aim(id, HOVER_DELAY_MS);
          else hide();
        },
        // Before the row takes the highlight, which would count as an arrow key.
        { capture: true },
      );
      el.addEventListener('pointerleave', hide);
      // A scroll moves the rows from under the pointer. An arrow key can scroll the list itself, which must not cancel
      // the wait it started.
      const onScroll = (): void => {
        if (shown() || byPointer) hide();
      };
      el.addEventListener('scroll', onScroll, { capture: true, passive: true });
    },
  };
}
