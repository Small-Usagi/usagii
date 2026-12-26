import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { cn } from '../../lib/cn';

/**
 * @primitive DashedOutline
 * @invariants
 * - Draws a dashed outline as an SVG over its parent, which must be positioned (`position: relative`).
 *   It replaces `border-style: dashed`, where the browser picks the dash length and leaves a
 *   short or doubled dash wherever the dashes meet, often on a corner.
 * - Dashes have round ends and fixed lengths in pixels. The outline's length is measured, and
 *   the dash pattern is fitted to a whole number of dashes, so the spacing is even all the way
 *   round and the start and end meet cleanly.
 * - Follows the parent's size through `ResizeObserver`; with no size yet it draws nothing.
 * - Colour comes from `color` on the parent (`currentColor`), or from
 *   `--ura-dash-color` when set, so hover states change it with plain CSS.
 * - Decorative only: `aria-hidden`, no pointer events, never takes focus.
 * - Strict Solid 2.0: split `createEffect(compute, apply)`, cleanup returned from apply.
 */
export interface DashedOutlineProps {
  /** Corner radius in px. Match the parent's `border-radius`. Default `12`. */
  readonly radius?: number;
  /** Length of each dash in px, before the round ends. Default `5`. */
  readonly dash?: number;
  /** Space between dashes in px. Default `4`. */
  readonly gap?: number;
  /** Line width in px. Default `1`. */
  readonly strokeWidth?: number;
  readonly class?: string;
}

/** Length of a rounded rectangle's outline. */
export function roundedRectPerimeter(width: number, height: number, radius: number): number {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  return 2 * (width + height) - 8 * r + 2 * Math.PI * r;
}

/**
 * The dash pattern that divides an outline of `perimeter` px into a whole number of
 * dash-and-gap cycles, each close to `dash + gap`. Returned as SVG `pathLength` units.
 */
export function fitDashPattern(
  perimeter: number,
  dash: number,
  gap: number,
): { readonly pathLength: number; readonly dashArray: string } {
  const cycle = dash + gap;
  const count = Math.max(1, Math.round(perimeter / cycle));
  return { pathLength: count * cycle, dashArray: `${dash} ${gap}` };
}

export function DashedOutline(props: DashedOutlineProps): JSX.Element {
  const [svg, setSvg] = createSignal<SVGSVGElement>();
  const [size, setSize] = createSignal({ width: 0, height: 0 });

  createEffect(
    () => svg(),
    (el) => {
      const host = el?.parentElement;
      if (!host) return;
      const measure = (): void => {
        const next = { width: host.clientWidth, height: host.clientHeight };
        const prev = size();
        if (prev.width !== next.width || prev.height !== next.height) setSize(next);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(measure);
      ro.observe(host);
      return () => ro.disconnect();
    },
  );

  const geometry = createMemo(() => {
    const stroke = props.strokeWidth ?? 1;
    const inset = stroke / 2;
    const width = Math.max(0, size().width - stroke);
    const height = Math.max(0, size().height - stroke);
    const radius = Math.max(0, (props.radius ?? 12) - inset);
    const fit = fitDashPattern(
      roundedRectPerimeter(width, height, radius),
      props.dash ?? 5,
      props.gap ?? 4,
    );
    return { stroke, inset, width, height, radius, ...fit };
  });

  return (
    <svg
      ref={setSvg}
      aria-hidden="true"
      class={cn('ura-dashed-outline', props.class)}
      data-dashed-outline="true"
    >
      {geometry().width > 0 && geometry().height > 0 ? (
        <rect
          x={geometry().inset}
          y={geometry().inset}
          width={geometry().width}
          height={geometry().height}
          rx={geometry().radius}
          ry={geometry().radius}
          pathLength={geometry().pathLength}
          stroke-dasharray={geometry().dashArray}
          stroke-width={geometry().stroke}
        />
      ) : null}
    </svg>
  );
}
