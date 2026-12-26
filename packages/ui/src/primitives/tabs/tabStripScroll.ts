import { createEffect, createSignal } from 'solid-js';

/** Horizontal overflow edge flags for a scrollable tab strip. */
export interface TabStripScrollEdges {
  readonly left: boolean;
  readonly right: boolean;
}

const EDGE_EPSILON_PX = 2;

/**
 * Translates vertical mouse-wheel movement into horizontal scrolling when a tab strip overflows.
 */
export function handleTabStripWheel(event: WheelEvent, el: HTMLElement): void {
  if (el.scrollWidth <= el.clientWidth + EDGE_EPSILON_PX) return;
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  el.scrollLeft += event.deltaY;
  event.preventDefault();
}

/**
 * Tracks whether a horizontally scrollable tab strip can scroll left or right,
 * driving `data-scroll-left` / `data-scroll-right` fade masks via CSS `mask-image`.
 */
export function createTabStripScrollEdges(
  element: () => HTMLElement | undefined,
  itemCount: () => number,
): {
  readonly edges: () => TabStripScrollEdges;
  readonly refresh: () => void;
} {
  const [edges, setEdges] = createSignal<TabStripScrollEdges>({ left: false, right: false });

  const refresh = (): void => {
    const el = element();
    if (!el) {
      setEdges((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const maxScroll = el.scrollWidth - el.clientWidth;
    const left = el.scrollLeft > EDGE_EPSILON_PX;
    const right = maxScroll - el.scrollLeft > EDGE_EPSILON_PX;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  createEffect(
    () => [element(), itemCount()] as const,
    ([el]) => {
      refresh();
      if (!el || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => refresh());
      ro.observe(el);
      return () => ro.disconnect();
    },
  );

  return { edges, refresh };
}
