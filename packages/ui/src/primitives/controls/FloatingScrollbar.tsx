import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, untrack } from 'solid-js';
import { createLayoutMotionGate } from '../motion/animate';

/**
 * @primitive FloatingScrollbar
 * @invariants
 * - Overlay thumb for a native vertical scroller (`viewport`); wheel, touch and keyboard scrolling stay native,
 *   and the thumb is `aria-hidden` with `data-overflow` / `data-dragging` state.
 * - Its `ResizeObserver` sync defers while `layoutMotionCount() > 0` and flushes once in a single rAF after
 *   `ura:layoutmotionend`; `watch` re-measures when the content changes without a resize.
 * - Prefer `<SmartScrollArea />`, which wraps a viewport with this scrollbar and the `.smart-scroll` edges; use it
 *   directly only where the scroller already exists (a list, a menu, an editor box).
 * @consumers `<SmartScrollArea />`, `ThreadSidebar`, `ModelPicker`, `ComposerInlineEditor`, `BackgroundTasksPill`,
 *   `ComposerTriggerPopover`
 */
export function FloatingScrollbar(props: {
  readonly viewport: () => HTMLElement | undefined;
  readonly watch?: () => unknown;
}): JSX.Element {
  const [overflowing, setOverflowing] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  let track!: HTMLDivElement;
  let thumb!: HTMLDivElement;
  let travel = 0;
  let maxScroll = 0;
  let drag: { pointerId: number; y: number; scrollTop: number } | undefined;

  const sync = (): void => {
    const viewport = props.viewport();
    if (!viewport) return;
    maxScroll = viewport.scrollHeight - viewport.clientHeight;
    const height = track.clientHeight;
    setOverflowing(maxScroll > 1 && height > 0);
    if (maxScroll <= 1 || height <= 0) return;
    const thumbHeight = Math.min(
      height,
      Math.max(28, (height * viewport.clientHeight) / viewport.scrollHeight),
    );
    travel = height - thumbHeight;
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.transform = `translateY(${(viewport.scrollTop / maxScroll) * travel}px)`;
  };

  createEffect(
    () => undefined,
    () => {
      const viewport = props.viewport();
      const gate = createLayoutMotionGate(sync);
      if (!viewport) {
        return () => gate.dispose();
      }
      const resize =
        typeof ResizeObserver === 'function' ? new ResizeObserver(() => gate.request()) : undefined;
      resize?.observe(viewport);
      if (viewport.firstElementChild) resize?.observe(viewport.firstElementChild);
      viewport.addEventListener('scroll', sync, { passive: true });
      viewport.addEventListener('input', sync);
      const mutation = new MutationObserver(sync);
      mutation.observe(viewport, { childList: true, characterData: true, subtree: true });
      sync();
      return () => {
        resize?.disconnect();
        mutation.disconnect();
        viewport.removeEventListener('scroll', sync);
        viewport.removeEventListener('input', sync);
        gate.dispose();
      };
    },
  );

  createEffect(
    () => {
      if (!props.watch) return undefined;
      // Fresh object per pulse: re-sync on every `watch()` change, even when the value is unchanged.
      return { watched: props.watch(), viewport: props.viewport() };
    },
    (pulse) => {
      if (!pulse) return;
      untrack(sync);
    },
  );

  const stopDrag = () => {
    drag = undefined;
    setDragging(false);
  };

  return (
    <div
      ref={track}
      aria-hidden="true"
      class="ura-scrollbar-track"
      data-overflow={overflowing() ? 'true' : 'false'}
      data-dragging={dragging() ? 'true' : 'false'}
    >
      <div
        ref={thumb}
        class="ura-scrollbar-thumb"
        onPointerDown={(event) => {
          const viewport = props.viewport();
          if (event.button !== 0 || !viewport || travel <= 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag = { pointerId: event.pointerId, y: event.clientY, scrollTop: viewport.scrollTop };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const viewport = props.viewport();
          if (viewport && drag?.pointerId === event.pointerId && travel > 0) {
            viewport.scrollTop = drag.scrollTop + ((event.clientY - drag.y) / travel) * maxScroll;
          }
        }}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onLostPointerCapture={stopDrag}
      />
    </div>
  );
}
