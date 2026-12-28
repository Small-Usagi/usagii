import { type Accessor, createEffect, createSignal } from 'solid-js';

/**
 * @primitive createMovingFill
 * @invariants
 * - Moves one absolutely placed element behind the chosen item of a control, whatever its size. The stylesheet gives
 *   it a transition on `transform` and `width`; this only sets where it is.
 * - It is placed without motion at first and when the control changes width.
 * - `root` has to be the offset parent of its items, and `selector` has to match only the chosen one.
 * @consumers `PillChoice`, `StepChoice`
 */
export function createMovingFill(
  root: Accessor<HTMLElement | null>,
  selector: string,
  value: Accessor<unknown>,
): (element: HTMLElement) => void {
  const [fill, setFill] = createSignal<HTMLElement | null>(null);
  let isPlaced = false;

  const place = (host: HTMLElement, light: HTMLElement, glide: boolean): void => {
    const item = host.querySelector<HTMLElement>(selector);
    const isShown = item !== null && item.offsetWidth > 0;
    light.style.opacity = isShown ? '1' : '0';
    if (!isShown) {
      isPlaced = false;
      return;
    }
    if (!glide || !isPlaced) light.style.transition = 'none';
    light.style.width = `${item.offsetWidth}px`;
    light.style.height = `${item.offsetHeight}px`;
    light.style.transform = `translate3d(${item.offsetLeft}px, ${item.offsetTop}px, 0)`;
    // Reading the layout takes the place in before the transition is back on.
    void light.offsetWidth;
    light.style.transition = '';
    isPlaced = true;
  };

  createEffect(
    () => [root(), fill(), value()] as const,
    ([host, light]) => {
      if (host && light) place(host, light, true);
    },
  );
  createEffect(
    () => [root(), fill()] as const,
    ([host, light]) => {
      if (!host || !light || typeof ResizeObserver === 'undefined') return;
      let width = host.clientWidth;
      const observer = new ResizeObserver(() => {
        if (host.clientWidth === width) return;
        width = host.clientWidth;
        place(host, light, false);
      });
      observer.observe(host);
      return () => observer.disconnect();
    },
  );

  return (element) => {
    setFill(element);
  };
}
