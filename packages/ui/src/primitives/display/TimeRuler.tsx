import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { isInstantMotion } from '../motion/animate';
import { motionTimeScale } from '../motion/springs';
import { usePrimitiveTranslate } from '../shared';
import {
  distanceText,
  layOutRuler,
  momentTitle,
  reachOf,
  wallClock,
  zoomBetween,
} from './time-ruler-scale';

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

/** What the ruler shows, as distances from now in ms. */
interface View {
  readonly pins: readonly number[];
  readonly reach: number;
}

const ZOOM_MS = 640;
/** Changes smaller than this are only the clock moving on. */
const STILL_MS = 30_000;

const isSameView = (a: View, b: View): boolean =>
  a.pins.length === b.pins.length &&
  Math.abs(a.reach - b.reach) < STILL_MS &&
  a.pins.every((pin, index) => Math.abs(pin - (b.pins[index] ?? 0)) < STILL_MS);

/** A pin that was not there before starts from the last one. */
const viewBetween = (from: View, to: View, progress: number): View => ({
  pins: to.pins.map((pin, index) =>
    zoomBetween(from.pins[index] ?? from.pins.at(-1) ?? pin, pin, progress),
  ),
  reach: zoomBetween(from.reach, to.reach, progress),
});

const percent = (at: number): string => `${at * 100}%`;

/**
 * @primitive TimeRuler
 * @invariants
 * - A ruler from now to just past the last time, with a pin at each time's true place, so uneven gaps look uneven.
 *   Its marks go from minutes to years with the distance.
 * - The first time is named above it, with how long it is until then. A label that would touch another is left out.
 * - The drawing is `aria-hidden`; the times after the first are listed for screen readers.
 * - New times zoom the ruler from what it shows to what it will: pins and marks travel together and the labels fade
 *   back in. A change during a zoom goes on from there. Reduced motion skips it, and no frames run at rest.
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
  const target = createMemo<View>(() => ({
    pins: times().map((at) => at.getTime() - now().getTime()),
    reach: reachOf(times(), now()),
  }));
  /** What is drawn during a zoom; `null` at rest. */
  const [zoom, setZoom] = createSignal<View | null>(null);
  const [isFaded, setIsFaded] = createSignal(false);
  let shown: View | null = null;
  createEffect(target, (to) => {
    const from = shown;
    if (!from || isInstantMotion() || isSameView(from, to)) {
      shown = to;
      setZoom(null);
      setIsFaded(false);
      return;
    }
    setZoom(from);
    setIsFaded(true);
    const start = performance.now();
    let frame = requestAnimationFrame(function draw(at) {
      const elapsed = Math.min(1, Math.max(0, at - start) / (ZOOM_MS * motionTimeScale()));
      shown = elapsed < 1 ? viewBetween(from, to, 1 - (1 - elapsed) ** 4) : to;
      setZoom(elapsed < 1 ? shown : null);
      if (elapsed > 0.45) setIsFaded(false);
      if (elapsed < 1) frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  });

  const rest = createMemo(() => layOutRuler(times(), now(), width()));
  const layout = createMemo(() => {
    const view = zoom();
    if (!view) return rest();
    const from = now();
    const pins = view.pins.map((pin) => new Date(from.getTime() + pin));
    return layOutRuler(pins, from, width(), view.reach);
  });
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
            <Show when={props.problem}>
              {(problem) => (
                <span class="ura-ruler-problem" role="alert">
                  {problem()}
                </span>
              )}
            </Show>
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
      <div class="ura-ruler-labels" aria-hidden="true" data-faded={isFaded() ? 'true' : undefined}>
        <span class="ura-ruler-label is-now">{t('primitive.now')}</span>
        <For each={rest().labels} keyed={false}>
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
