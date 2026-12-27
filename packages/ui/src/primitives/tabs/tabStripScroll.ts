import { createEffect, createSignal, untrack } from 'solid-js';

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
 * driving `data-scroll-left` / `data-scroll-right` fade masks via CSS `mask-image`. Observes the tabs too: a
 * renamed tab changes the scroll width without resizing the strip. `itemsKey` changes when the set of tabs does.
 */
export function createTabStripScrollEdges(
  element: () => HTMLElement | undefined,
  itemsKey: () => string,
): {
  readonly edges: () => TabStripScrollEdges;
  readonly refresh: () => void;
} {
  const [edges, setEdges] = createSignal<TabStripScrollEdges>({ left: false, right: false });

  const refresh = (): void => {
    const el = untrack(element);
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
    () => [element(), itemsKey()] as const,
    ([el]) => {
      refresh();
      if (!el || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => refresh());
      ro.observe(el);
      for (const child of el.children) ro.observe(child);
      return () => ro.disconnect();
    },
  );

  return { edges, refresh };
}
