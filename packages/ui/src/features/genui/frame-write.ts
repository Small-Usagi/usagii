import { onCleanup } from 'solid-js';

/**
 * Wraps a write so that at most one lands per animation frame.
 *
 * A slider drag reports a value on every pointer move, often several a frame, and each write re-evaluates
 * the whole GenUI program. The first write in a frame lands at once, so a click or a key still updates
 * synchronously; later writes in that frame fold into one write of the latest value on the next frame.
 * A pending frame is cancelled when the owner is cleaned up.
 */
export function createFrameWrite<T>(write: (value: T) => void): (value: T) => void {
  let frame: number | undefined;
  let pending: { readonly value: T } | undefined;
  const run = (value: T): void => {
    if (frame !== undefined) {
      pending = { value };
      return;
    }
    write(value);
    if (typeof requestAnimationFrame !== 'function') return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const latest = pending;
      pending = undefined;
      if (latest) run(latest.value);
    });
  };
  onCleanup(() => {
    if (frame !== undefined && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(frame);
  });
  return run;
}
