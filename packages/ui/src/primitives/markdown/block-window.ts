/**
 * @primitive createBlockWindow
 * @invariants
 * - Builds the first screen of blocks and grows only while the mounted end is near the nearest scroll parent's viewport; blocks are never unmounted, so scroll position and block state stay put. If `enabled` starts false or turns on later, every block already built stays mounted.
 * - Domain-free: reads only block count and DOM scroll geometry, with no `features/*` imports.
 * @consumers `<MarkdownStream />` when `windowed` is on
 */
import { type Accessor, createEffect, createMemo, createSignal, untrack } from 'solid-js';

const BLOCKS_PER_BATCH = 8;
const WINDOW_MARGIN_PX = 320;

const scrolls = (el: HTMLElement): boolean => {
  const overflow = getComputedStyle(el).overflowY;
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
};

function scrollParent(el: HTMLElement): HTMLElement {
  let node = el.parentElement;
  while (node) {
    if (scrolls(node)) return node;
    node = node.parentElement;
  }
  return el.ownerDocument.documentElement;
}

/** Whether the mounted blocks end within a screen of the scroll viewport. No layout means no growth. */
function nearEnd(el: HTMLElement, root: HTMLElement): boolean {
  const box = el.getBoundingClientRect();
  if (box.height === 0 && box.width === 0) return false;
  const view = root.getBoundingClientRect();
  if (view.height === 0 && view.width === 0) return false;
  return box.bottom <= view.bottom + WINDOW_MARGIN_PX;
}

export interface BlockWindow<T> {
  readonly ref: (el: HTMLDivElement) => void;
  readonly blocks: Accessor<readonly T[]>;
}

export function createBlockWindow<T>(
  blocks: Accessor<readonly T[]>,
  enabled: Accessor<boolean>,
  forwardRef?: (el: HTMLDivElement) => void,
): BlockWindow<T> {
  const [shown, setShown] = createSignal(
    untrack(enabled) ? BLOCKS_PER_BATCH : Number.POSITIVE_INFINITY,
  );
  const [self, setSelf] = createSignal<HTMLDivElement>();
  let wasEnabled = untrack(enabled);
  createEffect(
    () => ({ el: self(), total: blocks().length, on: enabled() }),
    ({ el, total, on }) => {
      // Turning windowing on later must not unmount blocks already built (for example a live thought that finished).
      if (on && !wasEnabled) setShown(Number.POSITIVE_INFINITY);
      wasEnabled = on;
      if (!on || !el || untrack(shown) >= total) return;
      const root = scrollParent(el);
      let frame = 0;
      const fill = (): void => {
        cancelAnimationFrame(frame);
        frame = 0;
        const node = untrack(self);
        const count = untrack(blocks).length;
        const current = untrack(shown);
        if (!node || current >= count || !nearEnd(node, root)) return;
        setShown(Math.min(count, current + BLOCKS_PER_BATCH));
        frame = requestAnimationFrame(fill);
      };
      fill();
      root.addEventListener('scroll', fill, { passive: true });
      // A row can open at height 0; the next real size is what fills its screen.
      const watch =
        typeof ResizeObserver === 'function' ? new ResizeObserver(() => fill()) : undefined;
      watch?.observe(root);
      watch?.observe(el);
      return () => {
        cancelAnimationFrame(frame);
        watch?.disconnect();
        root.removeEventListener('scroll', fill);
      };
    },
  );
  const visible = createMemo(() => (enabled() ? blocks().slice(0, shown()) : blocks()));
  return {
    ref: (el) => {
      setSelf(el);
      forwardRef?.(el);
    },
    blocks: visible,
  };
}
