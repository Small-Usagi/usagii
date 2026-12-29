import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, For, Show } from 'solid-js';
import { ChevronLeft, ChevronRight } from '../icon';
import { isInstantMotion } from '../motion/animate';
import { IconButton } from './IconButton';

export interface StepScrubberProps {
  /** Number of steps; the last one is at the right end. */
  readonly count: number;
  readonly index: number;
  readonly ariaLabel: string;
  readonly valueText: string;
  readonly previousLabel: string;
  readonly nextLabel: string;
  /** Called with each step the handle passes; `settled` is false while a drag is still going. */
  readonly onChange: (index: number, settled: boolean) => void;
}

/** Above this many steps the dots would touch, so the track stays plain. */
const TICKS_MAX = 40;
/** Pointer history that counts as the throw. */
const VELOCITY_WINDOW_MS = 90;
const DECELERATION = 0.99;
const RESPONSE_S = 0.3;
const OVERDRAG_PX = 46;
const GRAB_PX = 14;

/** Resting point of a throw, in the same unit as `velocity` per second. */
export function projectThrow(velocity: number): number {
  return ((velocity / 1000) * DECELERATION) / (1 - DECELERATION);
}

/** Resistance past either end: follows less the further it is pulled. */
export function rubberBand(position: number, last: number, stepPx: number): number {
  const over = position < 0 ? position : position > last ? position - last : 0;
  if (over === 0 || stepPx <= 0) return position;
  const px = over * stepPx;
  const eased = (px * OVERDRAG_PX * 0.55) / (OVERDRAG_PX + 0.55 * Math.abs(px));
  return (over < 0 ? 0 : last) + eased / stepPx;
}

/**
 * @primitive StepScrubber
 * @invariants
 * - A slider over discrete steps that follows the pointer 1:1, keeps the grab offset, resists past the
 *   ends, and on release springs to the step the throw was heading for, starting from the live
 *   position and velocity. It can be caught again mid-flight.
 * - The handle is moved through its element, not through state: a drag re-renders nothing by itself.
 * - `onChange` fires once per step passed. Arrow keys, Home and End work; reduced motion jumps.
 * @consumers `features/git-history` (file versions)
 */
export function StepScrubber(props: StepScrubberProps): JSX.Element {
  let track: HTMLDivElement | undefined;
  let position = 0;
  let velocity = 0;
  let frame = 0;
  let grab: { readonly offset: number } | null = null;
  let trail: { readonly t: number; readonly x: number }[] = [];
  let reported = 0;

  const last = createMemo(() => Math.max(0, props.count - 1));
  const clampStep = (value: number): number => Math.max(0, Math.min(last(), Math.round(value)));
  const stepPx = (): number => (track ? track.clientWidth / Math.max(1, last()) : 0);
  const paint = (): void => {
    const fraction = last() === 0 ? 1 : position / last();
    track?.style.setProperty('--ura-scrub', String(fraction));
  };
  const stop = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const springTo = (goal: number, startVelocity: number): void => {
    stop();
    if (isInstantMotion() || typeof requestAnimationFrame !== 'function') {
      position = goal;
      paint();
      return;
    }
    velocity = startVelocity;
    // Critically damped; a real throw may overshoot slightly.
    const omega = (2 * Math.PI) / RESPONSE_S;
    const damping = 2 * (Math.abs(startVelocity) > 2 ? 0.8 : 1) * omega;
    let before = performance.now();
    const tick = (now: number): void => {
      const dt = Math.min(0.032, Math.max(0, (now - before) / 1000)) / 4;
      before = now;
      for (let i = 0; i < 4; i += 1) {
        velocity += (-omega * omega * (position - goal) - damping * velocity) * dt;
        position += velocity * dt;
      }
      const resting = Math.abs(position - goal) < 0.002 && Math.abs(velocity) < 0.02;
      if (resting) position = goal;
      paint();
      frame = resting ? 0 : requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  };

  const report = (next: number, settled: boolean): void => {
    if (next === reported && !settled) return;
    reported = next;
    props.onChange(next, settled);
  };
  const goTo = (next: number, startVelocity = 0): void => {
    const goal = clampStep(next);
    report(goal, true);
    springTo(goal, startVelocity);
  };

  let shownEnd = 0;
  // A step chosen elsewhere (a link, another file) moves the handle too.
  createEffect(
    () => ({ index: props.index, end: last() }),
    ({ index, end }) => {
      // More steps on one side: the handle glides from where it is, not from the same step number.
      if (shownEnd > 0 && end !== shownEnd) position = (position / shownEnd) * end;
      shownEnd = end;
      if (grab || (index === reported && frame)) return;
      const jump = reported === 0 && position === 0;
      reported = index;
      if (jump) {
        position = index;
        paint();
      } else if (position !== index) {
        springTo(index, 0);
      } else {
        paint();
      }
    },
  );
  createEffect(
    () => undefined,
    () => stop,
  );

  const pointerStep = (event: PointerEvent): number => {
    const left = track?.getBoundingClientRect().left ?? 0;
    const px = stepPx();
    return px > 0 ? (event.clientX - left) / px : position;
  };
  const follow = (event: PointerEvent): void => {
    position = rubberBand(pointerStep(event) - (grab?.offset ?? 0), last(), stepPx());
    trail = [...trail, { t: event.timeStamp, x: position }].filter(
      (point) => event.timeStamp - point.t < VELOCITY_WINDOW_MS,
    );
    paint();
    report(clampStep(position), false);
  };
  const release = (event: PointerEvent): void => {
    if (!grab) return;
    grab = null;
    const recent = trail.filter((point) => event.timeStamp - point.t < VELOCITY_WINDOW_MS);
    const first = recent[0];
    const end = recent.at(-1);
    const speed =
      first && end && end.t > first.t ? ((end.x - first.x) / (end.t - first.t)) * 1000 : 0;
    goTo(position + projectThrow(speed), speed);
  };

  return (
    <div class="ura-scrubber">
      <IconButton
        ariaLabel={props.previousLabel}
        dataTooltip={props.previousLabel}
        size="xs"
        icon={<ChevronLeft class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
        disabled={props.index <= 0}
        onClick={() => goTo(props.index - 1)}
      />
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
      <div
        ref={(el) => {
          track = el;
        }}
        class="ura-scrubber-track"
        role="slider"
        tabindex={0}
        aria-label={props.ariaLabel}
        aria-valuemin={1}
        aria-valuemax={props.count}
        aria-valuenow={props.index + 1}
        aria-valuetext={props.valueText}
        onPointerDown={(event) => {
          if (event.button !== 0 || last() === 0) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          stop();
          const at = pointerStep(event);
          grab = { offset: Math.abs(at - position) * stepPx() < GRAB_PX ? at - position : 0 };
          trail = [];
          follow(event);
        }}
        onPointerMove={(event) => {
          if (grab) follow(event);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={(event) => {
          const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
          if (step !== undefined) goTo(props.index + step);
          else if (event.key === 'Home') goTo(0);
          else if (event.key === 'End') goTo(last());
          else return;
          event.preventDefault();
        }}
      >
        <span class="ura-scrubber-fill" />
        <Show when={props.count > 1 && props.count <= TICKS_MAX}>
          <For each={Array.from({ length: props.count }, (_, i) => i)}>
            {(i) => (
              <span
                class="ura-scrubber-tick"
                data-on={i <= props.index ? 'true' : 'false'}
                style={{ '--ura-scrub-tick': String(i / Math.max(1, last())) }}
              />
            )}
          </For>
        </Show>
        <span class="ura-scrubber-knob" />
      </div>
      <IconButton
        ariaLabel={props.nextLabel}
        dataTooltip={props.nextLabel}
        size="xs"
        icon={<ChevronRight class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
        disabled={props.index >= last()}
        onClick={() => goTo(props.index + 1)}
      />
    </div>
  );
}
