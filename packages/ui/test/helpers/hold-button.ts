import { fireEvent } from '@solidjs/testing-library';

/**
 * Drives a `<HoldToConfirmButton />` deterministically by stubbing `requestAnimationFrame`
 * and advancing the frame timestamp across `totalMs`.
 */
export function holdButton(button: HTMLElement, totalMs: number, releaseEarly = false) {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let now = 1000;

  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    queue.delete(id);
  };

  try {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    const stepMs = 200;
    let elapsed = 0;
    while (elapsed <= totalMs && queue.size > 0) {
      const batch = [...queue.entries()];
      queue.clear();
      for (const [, cb] of batch) {
        cb(now);
      }
      now += stepMs;
      elapsed += stepMs;
    }
    if (releaseEarly) {
      fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
      // Drain unwind frames so the component's rAF loop returns to idle.
      let unwindGuard = 0;
      while (queue.size > 0 && unwindGuard < 20) {
        const batch = [...queue.entries()];
        queue.clear();
        for (const [, cb] of batch) {
          cb(now);
        }
        now += stepMs;
        unwindGuard += 1;
      }
    }
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancel;
  }
}
