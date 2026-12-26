import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import { cn } from '../../lib/cn';

/**
 * @primitive DashedOutline
 * @invariants
 * - Draws a dashed outline as an SVG over its parent's border box. It replaces
 *   `border-style: dashed`, where the browser picks the dash length and leaves a short or
 *   doubled dash wherever the dashes meet, often on a corner.
 * - The parent keeps a `solid transparent` border of the width it had, so its size does not
 *   change; the outline is drawn where that border sits, at the same width and corner radius
 *   (read from the parent's computed style unless `strokeWidth` or `radius` is given).
 * - The parent needs `position` (relative, absolute or fixed) and `isolation: isolate`; the
 *   outline sits behind its content and above its background. A parent with
 *   `overflow: hidden` clips its border area, so give that parent no border.
 * - Dashes have round ends and fixed lengths in pixels. The outline's length is measured, and
 *   the dash pattern is fitted to a whole number of dashes, so spacing is even all the way
 *   round and the start and end meet cleanly.
 * - Follows the parent's size through `ResizeObserver`; with no size yet it draws nothing.
 * - Colour comes from `--ura-dash-color` on the parent, else `currentColor`, so hover states
 *   change it with plain CSS.
 * - Decorative only: `aria-hidden`, no pointer events, never takes focus.
 * - Strict Solid 2.0: split `createEffect(compute, apply)`, cleanup returned from apply.
 */
export interface DashedOutlineProps {
  /** Corner radius in px. Defaults to the parent's own top-left corner radius. */
  readonly radius?: number;
  /** Length of each dash in px, before the round ends. Default `5`. */
  readonly dash?: number;
  /** Space between dashes in px. Default `4`. */
  readonly gap?: number;
  /** Line width in px. Defaults to the parent's border width, or `1` when it has none. */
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

/**
 * The dash pattern for an open line of `length` px that starts and ends on a dash: a whole
 * number of cycles plus one closing dash.
 */
export function fitDashLine(
  length: number,
  dash: number,
  gap: number,
): { readonly pathLength: number; readonly dashArray: string } {
  const cycle = dash + gap;
  const count = Math.max(0, Math.round((length - dash) / cycle));
  return { pathLength: count * cycle + dash, dashArray: `${dash} ${gap}` };
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

interface HostBox {
  readonly width: number;
  readonly height: number;
  readonly borderTop: number;
  readonly borderLeft: number;
  readonly radius: number;
}

const EMPTY_BOX: HostBox = { width: 0, height: 0, borderTop: 0, borderLeft: 0, radius: 0 };

function readHostBox(host: HTMLElement): HostBox {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(host) : undefined;
  const width = host.offsetWidth;
  const height = host.offsetHeight;
  const rawRadius = cs?.borderTopLeftRadius ?? '0';
  // A percentage radius is a share of the box; a pill's 9999px is clamped when drawn.
  const radius = rawRadius.trim().endsWith('%')
    ? (px(rawRadius) / 100) * Math.min(width, height)
    : px(rawRadius);
  return {
    width,
    height,
    borderTop: px(cs?.borderTopWidth ?? '0'),
    borderLeft: px(cs?.borderLeftWidth ?? '0'),
    radius,
  };
}

function sameBox(a: HostBox, b: HostBox): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.borderTop === b.borderTop &&
    a.borderLeft === b.borderLeft &&
    a.radius === b.radius
  );
}

/** Watches the element's parent and keeps its border box in a signal. */
function createHostBox(el: () => Element | undefined): () => HostBox {
  const [box, setBox] = createSignal<HostBox>(EMPTY_BOX);
  createEffect(
    () => el(),
    (node) => {
      const host = node?.parentElement;
      if (!host) return;
      const measure = (): void => {
        const next = readHostBox(host);
        if (!sameBox(untrack(box), next)) setBox(next);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(measure);
      ro.observe(host);
      return () => ro.disconnect();
    },
  );
  return box;
}

export function DashedOutline(props: DashedOutlineProps): JSX.Element {
  const [svg, setSvg] = createSignal<SVGSVGElement>();
  const host = createHostBox(svg);

  const geometry = createMemo(() => {
    const box = host();
    const border = Math.max(box.borderTop, box.borderLeft);
    const stroke = props.strokeWidth ?? (border > 0 ? border : 1);
    const inset = stroke / 2;
    const width = Math.max(0, box.width - stroke);
    const height = Math.max(0, box.height - stroke);
    // SVG clamps rx and ry separately, which turns an oversized pill radius into an ellipse,
    // so clamp to the shorter half here as CSS does.
    const radius = Math.max(
      0,
      Math.min((props.radius ?? box.radius) - inset, width / 2, height / 2),
    );
    const fit = fitDashPattern(
      roundedRectPerimeter(width, height, radius),
      props.dash ?? 5,
      props.gap ?? 4,
    );
    return { box, stroke, inset, width, height, radius, ...fit };
  });

  return (
    <svg
      ref={setSvg}
      aria-hidden="true"
      class={cn('ura-dashed-outline', props.class)}
      data-dashed-outline="true"
      style={{
        '--ura-dash-top': `${-geometry().box.borderTop}px`,
        '--ura-dash-left': `${-geometry().box.borderLeft}px`,
        '--ura-dash-w': `${geometry().box.width}px`,
        '--ura-dash-h': `${geometry().box.height}px`,
      }}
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

/**
 * @primitive DashedLine
 * @invariants
 * - A single dashed rule drawn as SVG, filling its parent's width: the SVG counterpart of a
 *   `border-top: dashed` divider, with round-ended dashes that start and end on a dash.
 * - `from` sets which end the pattern is anchored to (`start` or `end`), so a rule beside a
 *   label can begin right at the label and run outward.
 * - `marching` moves the dashes along toward the anchor while work runs (none with reduced motion).
 * - Colour comes from `--ura-dash-color`, else `currentColor`. Decorative only: `aria-hidden`.
 */
export interface DashedLineProps {
  /** The end the dash pattern starts from. Default `start`. */
  readonly from?: 'start' | 'end';
  /** Length of each dash in px. Default `4`. */
  readonly dash?: number;
  /** Space between dashes in px. Default `4`. */
  readonly gap?: number;
  /** Line width in px. Default `1`. */
  readonly strokeWidth?: number;
  /** Dashes move toward the `from` end while true. */
  readonly marching?: boolean;
  readonly class?: string;
}

export function DashedLine(props: DashedLineProps): JSX.Element {
  const [svg, setSvg] = createSignal<SVGSVGElement>();
  const host = createHostBox(svg);

  const geometry = createMemo(() => {
    const stroke = props.strokeWidth ?? 1;
    const dash = props.dash ?? 4;
    const gap = props.gap ?? 4;
    const inset = stroke / 2;
    const length = Math.max(0, host().width - stroke);
    const fit = fitDashLine(length, dash, gap);
    const fromEnd = props.from === 'end';
    return {
      stroke,
      width: host().width,
      x1: fromEnd ? inset + length : inset,
      x2: fromEnd ? inset : inset + length,
      y: stroke / 2,
      cycle: dash + gap,
      ...fit,
    };
  });

  return (
    <svg
      ref={setSvg}
      aria-hidden="true"
      class={cn('ura-dashed-line', props.class)}
      data-dashed-line="true"
      data-marching={props.marching ? 'true' : undefined}
      style={{
        '--ura-dash-cycle': String(geometry().cycle),
        '--ura-dash-h': `${geometry().stroke}px`,
      }}
    >
      {geometry().width > geometry().stroke ? (
        <line
          x1={geometry().x1}
          x2={geometry().x2}
          y1={geometry().y}
          y2={geometry().y}
          pathLength={geometry().pathLength}
          stroke-dasharray={geometry().dashArray}
          stroke-width={geometry().stroke}
        />
      ) : null}
    </svg>
  );
}
