import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';

export interface ChangeListItem {
  readonly label: string;
  /** Ready to show; `null` when there was nothing. */
  readonly before: string | null;
  readonly after: string | null;
}

export interface ChangeListProps {
  readonly items: readonly ChangeListItem[];
  /** Names the list for screen readers. */
  readonly ariaLabel: string;
  /** Shown for a side that has nothing. */
  readonly emptyLabel: string;
  /** Read out in front of an old and a new value. */
  readonly beforeLabel: string;
  readonly afterLabel: string;
}

/** Longer than this, or with line breaks, a value is compared line by line. */
const SHORT_MAX = 80;

interface Line {
  readonly kind: 'same' | 'del' | 'add';
  readonly text: string;
}

/** The lines both have in front and at the end, and between them what went and what came. */
function changedLines(before: string, after: string): readonly Line[] {
  const [was, now] = [
    before === '' ? [] : before.split('\n'),
    after === '' ? [] : after.split('\n'),
  ];
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head += 1;
  let tail = 0;
  while (
    tail < was.length - head &&
    tail < now.length - head &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail += 1;
  }
  const as = (kind: Line['kind'], lines: readonly string[]) =>
    lines.map((text) => ({ kind, text }));
  return [
    ...as('same', now.slice(0, head)),
    ...as('del', was.slice(head, was.length - tail)),
    ...as('add', now.slice(head, now.length - tail)),
    ...as('same', now.slice(now.length - tail)),
  ];
}

const isLong = (value: string | null): boolean =>
  value !== null && (value.length > SHORT_MAX || value.includes('\n'));

/**
 * @primitive ChangeList
 * @invariants
 * - Named values before and after, one row each: short ones as "old → new", long ones line by line with every line
 *   shown, so the user can read all of what they agree to.
 * - Old and new differ by a mark and spoken words, never by color alone.
 * - Domain-free: labels and values come in ready to show.
 * @consumers `packages/ui/src/components/chat/SettingsChangeView.tsx`
 */
export function ChangeList(props: ChangeListProps): JSX.Element {
  return (
    <dl class="ura-change-list smart-scroll" aria-label={props.ariaLabel}>
      <For each={props.items} keyed={false}>
        {(item) => (
          <div class="ura-change-row">
            <dt class="ura-change-label">{item().label}</dt>
            <dd class="ura-change-value">
              <Show
                when={isLong(item().before) || isLong(item().after)}
                fallback={
                  <>
                    <span class="sr-only">{props.beforeLabel} </span>
                    <span
                      class="ura-change-old"
                      data-empty={item().before === null ? 'true' : undefined}
                    >
                      {item().before ?? props.emptyLabel}
                    </span>
                    <span class="ura-change-arrow" aria-hidden="true">
                      →
                    </span>
                    <span class="sr-only">{props.afterLabel} </span>
                    <span class="ura-change-new">{item().after ?? props.emptyLabel}</span>
                  </>
                }
              >
                <For each={changedLines(item().before ?? '', item().after ?? '')} keyed={false}>
                  {(line) => (
                    <span class="ura-change-line" data-kind={line().kind}>
                      <Show when={line().kind !== 'same'}>
                        <span class="sr-only">
                          {line().kind === 'del' ? props.beforeLabel : props.afterLabel}{' '}
                        </span>
                      </Show>
                      {line().text}
                    </span>
                  )}
                </For>
              </Show>
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}
