import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';

/** Props for {@link SpanBand}. */
export interface SpanBandProps {
  /** One short label per place, such as the letters of a week. */
  readonly labels: readonly string[];
  /** The first lit place. */
  readonly from?: number;
  /** How many places are lit. */
  readonly count: number;
}

/**
 * @primitive SpanBand
 * @invariants
 * - A row of short labels with one lit band behind a run of them. The band springs to its new length; reduced motion
 *   sets it at once.
 * - A picture, not a control: it is `aria-hidden` and takes no clicks, so what it shows is said beside it.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (the days a daily schedule runs on)
 */
export function SpanBand(props: SpanBandProps): JSX.Element {
  const from = (): number => props.from ?? 0;
  const share = (places: number): string =>
    props.labels.length === 0 ? '0%' : `${(places / props.labels.length) * 100}%`;
  return (
    <div
      class="ura-span-band"
      aria-hidden="true"
      style={{
        '--ura-span-start': share(from()),
        '--ura-span-end': share(props.labels.length - from() - props.count),
      }}
    >
      <For each={props.labels} keyed={false}>
        {(label, index) => (
          <span data-lit={index >= from() && index < from() + props.count ? 'true' : undefined}>
            {label()}
          </span>
        )}
      </For>
    </div>
  );
}
