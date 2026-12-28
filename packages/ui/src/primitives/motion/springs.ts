import { spring } from 'motion';

/**
 * Named spring presets: the single source of truth for physical motion in usagii.
 *
 * `visualDuration` (seconds) is when the spring visually reaches its target; `bounce` is overshoot (0 = none).
 * Mirrored as CSS easings (`--ura-spring-*`) by {@link installSpringTokens} so CSS transitions and
 * motion/mini animations share one curve per preset.
 */
export const SPRING_PRESETS = {
  // Work-serious surfaces paired with Expressive (1.25x) pacing and tactile overshoot on direct controls.
  snappy: { visualDuration: 0.22, bounce: 0.14 },
  popover: { visualDuration: 0.3, bounce: 0.18 },
  soft: { visualDuration: 0.3, bounce: 0.08 },
  pane: { visualDuration: 0.38, bounce: 0 },
  expand: { visualDuration: 0.34, bounce: 0 },
  exit: { visualDuration: 0.24, bounce: 0 },
  // Number drums: unhurried, with a visible settle past the new number.
  wheel: { visualDuration: 0.52, bounce: 0.32 },
} as const;

export type SpringPresetName = keyof typeof SPRING_PRESETS;

/**
 * Dev-only time dilation for inspecting motion (`?motionScale=20` in a dev build). Always 1 in production.
 */
export function motionTimeScale(): number {
  if (!import.meta.env?.DEV || typeof location === 'undefined') return 1;
  const raw = Number(new URLSearchParams(location.search).get('motionScale'));
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** motion/mini transition options for a preset. */
export function springTransition(name: SpringPresetName): {
  type: typeof spring;
  visualDuration: number;
  bounce: number;
} {
  const preset = SPRING_PRESETS[name];
  return {
    type: spring,
    visualDuration: preset.visualDuration * motionTimeScale(),
    bounce: preset.bounce,
  };
}

/** Frames per second that {@link sampleSpringPixels} samples at. */
export const SPRING_SAMPLE_FPS = 60;

/**
 * Samples a preset's pace from `from` to `to` (in px) as one value per frame, each a whole number of
 * pixels away from `to`, and drops the frames after it reaches `to`. A size animated this way holds
 * still once it is within a pixel, instead of creeping across pixel edges through the spring's
 * long tail, and its last frame is exactly `to`. `bounce` overrides the preset's (0 = no overshoot).
 * The time scale is left to the caller's duration.
 */
export function sampleSpringPixels(
  name: SpringPresetName,
  from: number,
  to: number,
  options: { readonly bounce?: number; readonly visualDuration?: number } = {},
): number[] {
  const preset = SPRING_PRESETS[name];
  const generator = (
    spring as unknown as (o: object) => { next: (t: number) => { value: number; done: boolean } }
  )({
    keyframes: [from, to],
    visualDuration: options.visualDuration ?? preset.visualDuration,
    bounce: options.bounce ?? preset.bounce,
  });
  const values: number[] = [];
  for (let frame = 0; frame <= SPRING_SAMPLE_FPS * 2; frame += 1) {
    const { value, done } = generator.next((frame * 1000) / SPRING_SAMPLE_FPS);
    // Within a pixel of rest counts as there, so the last step comes on time instead of after a pause.
    const offset = Math.abs(value - to) < 1 ? 0 : Math.round(value - to);
    values.push(offset === 0 ? to : to + offset);
    if (done || (frame > 0 && offset === 0)) break;
  }
  if (values.length < 2) values.push(to);
  values[0] = from;
  values[values.length - 1] = to;
  // Trailing frames that already rest at `to` add time and no motion.
  while (values.length > 2 && values.at(-2) === to) values.pop();
  return values;
}

/** CSS `<duration> linear(...)` shorthand for a preset, e.g. `550ms linear(0, 0.11, ...)`. */
export function springCss(name: SpringPresetName): string {
  const preset = SPRING_PRESETS[name];
  return String(spring(preset.visualDuration * motionTimeScale(), preset.bounce));
}

/**
 * Publishes `--ura-spring-<name>` (easing) and `--ura-spring-<name>-duration` on `root` so CSS can
 * consume the exact same springs, e.g. `transition: transform var(--ura-spring-snappy-duration) var(--ura-spring-snappy)`.
 */
export function installSpringTokens(root: HTMLElement = document.documentElement): void {
  for (const name of Object.keys(SPRING_PRESETS) as SpringPresetName[]) {
    const css = springCss(name);
    const split = css.indexOf(' ');
    if (split <= 0) continue;
    root.style.setProperty(`--ura-spring-${name}-duration`, css.slice(0, split));
    root.style.setProperty(`--ura-spring-${name}`, css.slice(split + 1));
  }
}
