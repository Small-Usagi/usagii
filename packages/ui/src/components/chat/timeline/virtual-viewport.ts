import { createLayoutMotionGate } from '../../../primitives/motion/animate';

export const VIRTUAL_VIEWPORT_FALLBACK_WIDTH = 800;
export const VIRTUAL_VIEWPORT_FALLBACK_HEIGHT = 900;
export const VIRTUAL_ESTIMATED_TURN_HEIGHT = 600;
// Turns are often taller than the screen, and every extra one is built while a chat opens.
export const VIRTUAL_OVERSCAN = 2;
export const VIRTUAL_ROW_GAP = 24;

/**
 * Virtualizer scroll-element rect observer that skips forced layout reads during drawer/split slides
 * and flushes once in a single rAF after `ura:layoutmotionend`.
 */
export function observeTimelineElementRect(
  element: HTMLElement,
  cb: (rect: { width: number; height: number }) => void,
): () => void {
  const report = (): void => {
    const width = element.clientWidth;
    const height = element.clientHeight;
    cb({
      width: width > 0 ? width : VIRTUAL_VIEWPORT_FALLBACK_WIDTH,
      height: height > 0 ? height : VIRTUAL_VIEWPORT_FALLBACK_HEIGHT,
    });
  };
  report();
  if (typeof ResizeObserver !== 'function') return () => {};
  const gate = createLayoutMotionGate(report);
  const observer = new ResizeObserver(() => gate.request());
  observer.observe(element);
  return () => {
    observer.disconnect();
    gate.dispose();
  };
}
