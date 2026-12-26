import { onCleanup } from 'solid-js';
import { isInstantMotion, motionAnimate } from '../../../primitives/motion/animate';

/**
 * Eases the composer's frame between heights as its text box grows or shrinks by a line.
 *
 * The box starts one line tall and sizes itself to its text, so its own height jumps. The frame around it
 * eases from the old height to the new one (180ms), clipping the line coming in or out while
 * `data-growing` is set. Reduced motion, the first measure and same-height changes jump straight.
 *
 * @returns A ref for the frame; it watches the text box inside it (`.ura-chat-inline-editor`). The
 * observer stops when the owner is cleaned up.
 */
export function createComposerGrow(): { readonly frame: (el: HTMLElement) => void } {
  let frame: HTMLElement | undefined;
  let lastHeight = 0;
  let growth: ReturnType<typeof motionAnimate> | undefined;
  const observer =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          const box = entries[0]?.target as HTMLElement | undefined;
          if (!box || !frame) return;
          const next = box.offsetHeight;
          const from = lastHeight;
          lastHeight = next;
          if (from === 0 || from === next || isInstantMotion()) return;
          frame.dataset.growing = 'true';
          const handle = motionAnimate(
            frame,
            { height: [`${from}px`, `${next}px`] },
            { duration: 0.18, layout: true, interruptFromCurrent: true },
          );
          growth = handle;
          void handle.finished.then(() => {
            if (growth === handle && frame) delete frame.dataset.growing;
          });
        })
      : undefined;
  onCleanup(() => {
    observer?.disconnect();
    growth?.stop();
  });
  return {
    frame: (el) => {
      frame = el;
      // The box is the frame's child, so it exists once the frame's markup is in place.
      queueMicrotask(() => {
        const box = el.querySelector('.ura-chat-inline-editor');
        if (box) observer?.observe(box);
      });
    },
  };
}
