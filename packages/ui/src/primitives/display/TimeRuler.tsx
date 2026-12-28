import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { usePrimitiveTranslate } from '../shared';
import { distanceText, layOutRuler, momentTitle, wallClock } from './time-ruler-scale';

/** Props for {@link TimeRuler}. */
export interface TimeRulerProps {
  /** Moments to come, soonest first. */
  readonly times: readonly number[];
  /** Where the ruler starts. */
  readonly now: number;
  /** The zone whose clock and calendar are shown; the user's own when left out. */
  readonly timeZone?: string;
  /** Why there are no times. Shown over a grey ruler. */
  readonly problem?: string | null;
}

const percent = (at: number): string => `${at * 100}%`;

/**
 * @primitive TimeRuler
 * @invariants
 * - A ruler from now to just past the last time, with a pin at each time's true place, so uneven gaps look uneven.
 *   Its marks go from minutes to years with the distance.
 * - The first time is named above it, with how long it is until then. A label that would touch another is left out.
 * - The drawing is `aria-hidden`; the times after the first are listed for screen readers.
 * - Pins glide to their new places. Reduced motion moves them at once.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (`features/automations`)
 */
export function TimeRuler(props: TimeRulerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [element, setElement] = createSignal<HTMLElement | null>(null);
  const [width, setWidth] = createSignal(440);
  createEffect(element, (el) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  const now = createMemo(() => wallClock(props.now, props.timeZone));
  const times = createMemo(() => props.times.map((at) => wallClock(at, props.timeZone)));
  const layout = createMemo(() => layOutRuler(times(), now(), width()));
  const title = (at: Date): string =>
    momentTitle(at, now(), {
      today: t('primitive.date.today'),
      tomorrow: t('primitive.date.tomorrow'),
    });

  return (
    <div class="ura-ruler">
      <div class="ura-ruler-head">
        <Show
          when={times()[0]}
          fallback={
            <span class="ura-ruler-problem" role="alert">
              {props.problem}
            </span>
          }
        >
          {(first) => (
            <>
              <strong>{title(first())}</strong>
              <span>{distanceText((props.times[0] ?? props.now) - props.now)}</span>
            </>
          )}
        </Show>
      </div>
      <div class="ura-ruler-marks" ref={setElement} aria-hidden="true">
        <i class="ura-ruler-mark is-now" />
        <For each={layout().marks} keyed={false}>
          {(mark) => (
            <i
              class={cn('ura-ruler-mark', { 'is-major': mark().major, 'is-lit': mark().lit })}
              style={{ left: percent(mark().at) }}
            />
          )}
        </For>
        <For each={layout().pins} keyed={false}>
          {(pin, index) => (
            <b
              class="ura-ruler-pin"
              data-first={index === 0 ? 'true' : undefined}
              data-at={props.times[index]}
              style={{ left: percent(pin()) }}
            />
          )}
        </For>
      </div>
      <div class="ura-ruler-labels" aria-hidden="true">
        <span class="ura-ruler-label is-now">{t('primitive.now')}</span>
        <For each={layout().labels} keyed={false}>
          {(label) => (
            <span
              class={cn('ura-ruler-label', { 'is-end': label().atEnd })}
              data-kind={label().kind}
              style={{ left: percent(label().at) }}
            >
              {label().text}
            </span>
          )}
        </For>
      </div>
      <ul class="sr-only">
        <For each={times().slice(1)} keyed={false}>
          {(at) => <li>{title(at())}</li>}
        </For>
      </ul>
    </div>
  );
}
