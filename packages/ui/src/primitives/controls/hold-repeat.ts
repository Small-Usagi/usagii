import { onCleanup } from 'solid-js';

const FIRST_REPEAT_MS = 480;
const SLOWEST_REPEAT_MS = 240;
const FASTEST_REPEAT_MS = 110;
const SPEED_UP_MS = 14;

type HoldPointerEvent = PointerEvent & { currentTarget: HTMLButtonElement };

export interface HoldRepeat {
  readonly onPointerDown: (event: HoldPointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onLostPointerCapture: () => void;
  readonly onClick: (event: MouseEvent) => void;
}

/**
 * @primitive createHoldRepeat
 * @invariants
 * - Handlers for a step button: `step` runs on press, then repeats faster and faster while held, and stops on
 *   release, when `step` returns `false`, and when the owner is disposed.
 * - A click without a press (keyboard, assistive technology) runs `step` once.
 * - Call it in a component body, once for each button.
 * @consumers `StepArrows`, `NumberStepper`
 */
export function createHoldRepeat(step: () => boolean): HoldRepeat {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => clearTimeout(timer);
  onCleanup(stop);
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      stop();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      let wait = SLOWEST_REPEAT_MS;
      const again = (): void => {
        if (!step()) return;
        wait = Math.max(FASTEST_REPEAT_MS, wait - SPEED_UP_MS);
        timer = setTimeout(again, wait);
      };
      if (step()) timer = setTimeout(again, FIRST_REPEAT_MS);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onClick: (event) => {
      if (event.detail === 0) step();
    },
  };
}
