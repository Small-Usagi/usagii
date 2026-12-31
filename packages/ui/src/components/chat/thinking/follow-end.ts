import { type Accessor, createEffect, createSignal } from 'solid-js';

/**
 * Keeps a scroll box at its end while `live` and its content grows. Any scroll up by the reader, however small, stops
 * it; scrolling back down to the end starts it again.
 */
export function createFollowEnd(live: Accessor<boolean>): {
  readonly box: (el: HTMLElement) => void;
  readonly content: (el: HTMLElement) => void;
} {
  const [box, setBox] = createSignal<HTMLElement>();
  const [content, setContent] = createSignal<HTMLElement>();
  createEffect(
    () => ({ el: box(), inner: content(), on: live() }),
    ({ el, inner, on }) => {
      if (!el || !inner || !on || typeof ResizeObserver === 'undefined') return undefined;
      let follow = true;
      let last = el.scrollTop;
      const toEnd = (): void => {
        if (!follow) return;
        el.scrollTop = el.scrollHeight;
        last = el.scrollTop;
      };
      const onScroll = (): void => {
        const top = el.scrollTop;
        if (top < last) follow = top + el.clientHeight >= el.scrollHeight && follow;
        else if (top > last && top + el.clientHeight >= el.scrollHeight - 2) follow = true;
        last = top;
      };
      // Ahead of the scroll event, so text arriving in between cannot undo a small scroll.
      const onWheel = (event: WheelEvent): void => {
        if (event.deltaY < 0 && el.scrollTop > 0) follow = false;
      };
      const observer = new ResizeObserver(toEnd);
      observer.observe(inner);
      el.addEventListener('scroll', onScroll, { passive: true });
      el.addEventListener('wheel', onWheel, { passive: true });
      return () => {
        observer.disconnect();
        el.removeEventListener('scroll', onScroll);
        el.removeEventListener('wheel', onWheel);
      };
    },
  );
  return { box: setBox, content: setContent };
}
