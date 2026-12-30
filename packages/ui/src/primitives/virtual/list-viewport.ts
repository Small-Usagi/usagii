import type { SolidVirtualizerOptions } from './createVirtualizer';

/** Stands in for the viewport where nothing is laid out (the test DOM reports 0). */
const FALLBACK = { width: 480, height: 720 };

/**
 * Viewport options for a virtual list that fills its pane.
 *
 * @consumers `HistoryView`, `BlameView`, `ContextItemList`
 */
export const listViewport = {
  initialRect: FALLBACK,
  observeElementRect: (instance, cb) => {
    const element = instance.scrollElement;
    if (!element) return;
    const report = (): void =>
      cb({
        width: element.clientWidth || FALLBACK.width,
        height: element.clientHeight || FALLBACK.height,
      });
    report();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  },
} satisfies Pick<
  SolidVirtualizerOptions<HTMLElement, HTMLElement>,
  'initialRect' | 'observeElementRect'
>;
