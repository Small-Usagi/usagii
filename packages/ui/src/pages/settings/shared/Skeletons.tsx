/** Placeholders in the shape of what is coming, while a Settings page waits for the engine. They fade in after a
 *  moment, so a fast answer never flashes them. */
import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives';

interface SkeletonProps {
  readonly count?: number;
  /** For screen readers, when more than "Loading" is known. */
  readonly label?: string;
}

const places = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

/** Rows of a card list, e.g. `<ItemList />`. */
export function ListSkeleton(props: SkeletonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div
      class="ura-harness-list ura-set-harness-list ura-set-skeleton"
      role="status"
      aria-label={props.label ?? t('settingsShared.loading')}
    >
      <For each={places(props.count ?? 3)}>
        {() => (
          <div class="ura-harness-card" aria-hidden="true">
            <div class="ura-harness-row-head">
              <span class="ura-set-skeleton-bar" data-part="icon" />
              <span class="ura-set-skeleton-text">
                <span class="ura-set-skeleton-bar" data-part="name" />
                <span class="ura-set-skeleton-bar" data-part="note" />
              </span>
              <span class="ura-set-skeleton-bar" data-part="switch" />
            </div>
          </div>
        )}
      </For>
    </div>
  );
}

/** Tall cards of an `<ActionCardGrid />`. */
export function CardSkeleton(props: SkeletonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div
      class="ura-choice-grid ura-action-grid ura-action-grid-tall ura-set-skeleton"
      role="status"
      aria-label={props.label ?? t('settingsShared.loading')}
    >
      <For each={places(props.count ?? 6)}>
        {() => (
          <div class="ura-set-skeleton-card" aria-hidden="true">
            <span class="ura-set-skeleton-bar" data-part="icon" />
            <span class="ura-set-skeleton-text">
              <span class="ura-set-skeleton-bar" data-part="name" />
              <span class="ura-set-skeleton-bar" data-part="note" />
            </span>
          </div>
        )}
      </For>
    </div>
  );
}
