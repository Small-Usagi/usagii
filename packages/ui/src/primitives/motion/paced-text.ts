import { type Accessor, createEffect, createSignal, flush, onCleanup, untrack } from 'solid-js';
import { isReducedMotion } from './animate';

/** Rendering markdown costs more than plain words, so text grows at most this often. */
const STEP_MS = 32;
/** Share of the waiting text shown per step: a burst is spread over a few steps, never far behind. */
const STEP_SHARE = 10;
const MIN_CHARS = 6;

/**
 * @primitive createPacedText
 * @invariants
 * - Spreads text that arrives in bursts over animation frames while `live`; what is still waiting when the stream
 *   ends drains the same way. The result is always a prefix of `text`, and never cuts a surrogate pair.
 * - Shows everything at once when created settled, under reduced motion, when text is replaced instead of extended,
 *   and where `requestAnimationFrame` is missing.
 * @consumers `MarkdownReplyBody`
 */
export function createPacedText(text: Accessor<string>, live: Accessor<boolean>): Accessor<string> {
  const [shown, setShown] = createSignal(untrack(() => (live() && canPace() ? '' : text())));
  let frame: number | undefined;
  let last = 0;

  const step = (now: number): void => {
    frame = undefined;
    const target = untrack(text);
    const current = untrack(shown);
    if (now - last >= STEP_MS) {
      last = now;
      const advance = Math.max(MIN_CHARS, Math.ceil((target.length - current.length) / STEP_SHARE));
      let end = Math.min(target.length, current.length + advance);
      const code = target.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff && end < target.length) end += 1;
      flush(() => setShown(target.slice(0, end)));
      if (end >= target.length) return;
    }
    frame = requestAnimationFrame(step);
  };
  const stop = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  onCleanup(stop);

  createEffect(
    () => ({ target: text(), streaming: live() }),
    ({ target, streaming }) => {
      const current = untrack(shown);
      if (target === current) return;
      // A settled reply that changes later (history, edits) is not a stream.
      const extends_ = target.startsWith(current) && (streaming || frame !== undefined);
      if (!extends_ || !canPace()) {
        stop();
        setShown(target);
        return;
      }
      frame ??= requestAnimationFrame(step);
    },
  );
  return shown;
}

const canPace = (): boolean => !isReducedMotion() && typeof requestAnimationFrame === 'function';
