import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { isInstantMotion } from '../motion';
import { MOON, MOON_PATH, RABBIT_PATH } from './logo-artwork';

const WAX_MS = 600;

/** Props for {@link MoonProgress}. */
export interface MoonProgressProps {
  /** How much of the moon is lit, 0 (new moon) to 1 (full moon). */
  readonly value: number;
  readonly label: string;
  /** Announces `value` as progress; without it the moon is a picture. */
  readonly progress?: boolean;
  readonly class?: string;
}

/** The lit part of a waxing moon: its right edge is the disc's, its left edge the ellipse of the shadow. */
export function litMoonPath(value: number): string {
  const lit = Math.min(1, Math.max(0, value));
  if (lit <= 0.005) return 'M0 0';
  const { x, top, bottom, radius } = MOON;
  const shadow = Math.abs(1 - 2 * lit) * radius;
  const side = lit < 0.5 ? 0 : 1;
  return `M${x} ${top} A${radius} ${radius} 0 0 1 ${x} ${bottom} A${shadow} ${radius} 0 0 ${side} ${x} ${top} Z`;
}

/**
 * @primitive MoonProgress
 * @invariants
 * - The rabbit from the logo in front of a moon that waxes with `value`, in the logo's theme fills.
 * - A new `value` glides from what is shown now (600 ms, expo-out), so fast progress events stay smooth. Reduced and
 *   instant motion place it at once.
 * - The page sets its width; the height follows.
 * - Zero `features/*` imports.
 * @consumers Settings `UpdatesPage`, `AboutPage`
 */
export function MoonProgress(props: MoonProgressProps): JSX.Element {
  const clip = createUniqueId();
  const [shown, setShown] = createSignal(untrack(() => props.value));
  let now = untrack(() => props.value);
  const show = (value: number): void => {
    now = value;
    setShown(value);
  };
  createEffect(
    () => props.value,
    (to) => {
      const from = now;
      if (from === to) return;
      if (isInstantMotion()) {
        show(to);
        return;
      }
      const start = performance.now();
      let frame = 0;
      const step = (): void => {
        const at = Math.min(1, (performance.now() - start) / WAX_MS);
        show(from + (to - from) * (1 - (1 - at) ** 4));
        if (at < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
      return () => cancelAnimationFrame(frame);
    },
  );
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the value attributes are set only together with role=progressbar
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="80 316 326 388"
      role={props.progress ? 'progressbar' : 'img'}
      aria-label={props.label}
      aria-valuemin={props.progress ? 0 : undefined}
      aria-valuemax={props.progress ? 100 : undefined}
      aria-valuenow={
        props.progress ? Math.round(Math.max(0, Math.min(1, props.value)) * 100) : undefined
      }
      class={cn('ura-moon', props.class)}
    >
      <clipPath id={clip}>
        <path d={litMoonPath(shown())} />
      </clipPath>
      <path class="ura-moon-dark" d={MOON_PATH} />
      <path class="ura-app-logo-accent" d={MOON_PATH} clip-path={`url(#${clip})`} />
      <path class="ura-app-logo-ink" d={RABBIT_PATH} />
    </svg>
  );
}
