import type { JSX } from '@solidjs/web';
import { createEffect, onCleanup } from 'solid-js';
import { isInstantMotion } from './animate';
import { motionTimeScale, SPRING_PRESETS } from './springs';

/** Props for {@link NumberWheel}. */
export interface NumberWheelProps {
  /** A number, or a word such as a month. */
  readonly value: number | string;
  /** 1 turns up to the new value, -1 down, 0 swaps without a turn. */
  readonly direction: -1 | 0 | 1;
  /** Writes a number as text. */
  readonly format?: (value: number) => string;
}

/** Degrees between two numbers on the drum. At most four are in front at once. */
const TURN_DEG = 62;
const FACES = 4;
/**
 * How much faster time runs a whole number away from the target. It fades to normal speed on arrival, so the wheel
 * sets off at once instead of creeping up to speed, and the settle past the number keeps the spring's own pace.
 */
const RUN_UP_BOOST = 2;

interface Drum {
  readonly turn: (text: string, direction: -1 | 0 | 1) => void;
  readonly stop: () => void;
}

function createDrum(host: HTMLElement): Drum {
  const faces = Array.from({ length: FACES }, () =>
    host.appendChild(document.createElement('span')),
  );
  /** The text at each place on the drum. Places count on and are never reused during a turn. */
  const values = new Map<number, string>();
  let position = 0;
  let speed = 0;
  let target = 0;
  let heading: -1 | 1 = 1;
  let frame = 0;
  let last = 0;

  const draw = (): void => {
    const first = Math.floor(position) - 1;
    for (let place = first; place < first + FACES; place += 1) {
      const face = faces[((place % FACES) + FACES) % FACES];
      if (!face) continue;
      const offset = place - position;
      const angle = offset * TURN_DEG;
      const opacity = 1 - Math.abs(offset) ** 1.6;
      face.textContent = opacity <= 0 ? '' : (values.get(place) ?? '');
      const rad = (angle * Math.PI) / 180;
      face.style.opacity = String(Math.max(0, opacity));
      face.style.transform = `translate3d(0, calc(var(--ura-wheel-radius) * ${Math.sin(rad)}), calc(var(--ura-wheel-radius) * ${Math.cos(rad) - 1})) rotateX(${-angle}deg)`;
    }
  };

  const rest = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    speed = 0;
    position = target;
    const value = values.get(target);
    values.clear();
    if (value !== undefined) values.set(target, value);
    draw();
  };

  const tick = (now: number): void => {
    const { visualDuration, bounce } = SPRING_PRESETS.wheel;
    // The same spring `motion` makes of these two numbers, but it keeps its speed when the target moves.
    const omega = (2 * Math.PI) / (visualDuration * 1.2);
    let left = Math.min(0.05, (now - last) / 1000) / motionTimeScale();
    last = now;
    while (left > 0) {
      const slice = Math.min(left, 1 / 240);
      const remaining = Math.min(1, Math.max(0, (target - position) * heading));
      const dt = slice * (1 + RUN_UP_BOOST * remaining);
      speed += (omega * omega * (target - position) - 2 * (1 - bounce) * omega * speed) * dt;
      position += speed * dt;
      left -= slice;
    }
    if (Math.abs(target - position) < 0.002 && Math.abs(speed) < 0.02) {
      frame = 0;
      rest();
      return;
    }
    draw();
    frame = requestAnimationFrame(tick);
  };

  return {
    turn(text, direction) {
      if (values.get(target) === text) return;
      if (values.size === 0 || direction === 0 || isInstantMotion()) {
        values.set(target, text);
        rest();
        return;
      }
      target += direction;
      heading = direction;
      // What an earlier turn the other way left ahead is out of date.
      for (const place of values.keys()) {
        if ((place - target) * direction > 0) values.delete(place);
      }
      values.set(target, text);
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    },
    stop: () => cancelAnimationFrame(frame),
  };
}

/**
 * @primitive NumberWheel
 * @invariants
 * - A number or a short word on a drum that turns to each new value on the `wheel` spring. A new value during a turn moves the
 *   target; position and speed carry on.
 * - Purely visual (`aria-hidden`): it fills its positioned parent, and the control beside it holds the real value.
 * - Reduced or instant motion swaps the number at once. No frames run while it rests.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `TimeField`, `NumberStepper`, `DatePicker`
 */
export function NumberWheel(props: NumberWheelProps): JSX.Element {
  let host: HTMLSpanElement | undefined;
  let drum: Drum | undefined;
  const text = (): string =>
    typeof props.value === 'number' && props.format
      ? props.format(props.value)
      : String(props.value);
  createEffect(
    () => [text(), props.direction] as const,
    ([next, direction]) => {
      if (!host) return;
      drum ??= createDrum(host);
      drum.turn(next, direction);
    },
  );
  onCleanup(() => drum?.stop());
  return (
    <span
      ref={(el) => {
        host = el;
      }}
      class="ura-wheel"
      aria-hidden="true"
    />
  );
}
