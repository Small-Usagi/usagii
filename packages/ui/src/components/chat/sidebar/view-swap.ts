import { canAnimate, motionAnimate, stopMotion } from '../../../primitives/motion';

/**
 * Slides the sessions list out and its next view in, when the display mode or the shown project changes.
 * `dir` is +1 when the next view sits to the right (segmented after grouped, a later project in the picker), so
 * the old view leaves left and the new one enters from the right.
 */
export function createViewSwap(element: () => HTMLElement | undefined) {
  let swapToken = 0;
  return (dir: 1 | -1, apply: () => void): void => {
    const el = element();
    const token = ++swapToken;
    if (!el || !canAnimate(el)) {
      if (el) {
        // An exit that still runs would leave the list invisible: its enter no longer comes.
        stopMotion(el);
        el.style.removeProperty('opacity');
        el.style.removeProperty('transform');
      }
      apply();
      return;
    }
    const enter = (): void => {
      if (token !== swapToken) return;
      apply();
      void motionAnimate(
        el,
        {
          opacity: [0, 1],
          transform: [`translate3d(${dir * 14}px, 0, 0)`, 'translate3d(0, 0, 0)'],
        },
        { spring: 'soft' },
      );
    };
    stopMotion(el);
    void motionAnimate(
      el,
      { opacity: [1, 0], transform: ['translate3d(0, 0, 0)', `translate3d(${dir * -10}px, 0, 0)`] },
      { duration: 0.11, ease: [0.4, 0, 1, 1], settle: 'keep' },
    ).finished.then(enter, enter);
  };
}
