import { type Accessor, createEffect, createSignal, flush, onCleanup, untrack } from 'solid-js';
import { isReducedMotion } from './animate';

/** Rendering markdown costs more than plain words, so text grows at most this often. */
const STEP_MS = 32;
/** A burst is spread over the pause expected before the next one, kept between these. */
const FIRST_GAP_MS = 700;
const MIN_GAP_MS = 200;
const MAX_GAP_MS = 2400;
/** Once nothing more is coming, what is left shows within this time. */
const DRAIN_MS = 900;
const MIN_CHARS_PER_MS = 0.045;
/** Longest rest of a word that is shown together with its start. */
const MAX_WORD = 24;

/** Options for {@link createPacedText}. */
export interface PacedTextOptions {
  /** Show everything now, without pacing. */
  readonly instant?: Accessor<boolean>;
  /** Little or nothing more is coming, so catch up while still pacing what arrives. */
  readonly ending?: Accessor<boolean>;
}

/**
 * @primitive createPacedText
 * @invariants
 * - Shows text that arrives in bursts at a steady speed: each burst is spread over the pause the stream usually
 *   leaves before the next one. What is waiting when `live` ends drains within about a second.
 * - The result is always a prefix of `text`, grows by whole words, and never cuts a surrogate pair.
 * - Text present at creation shows at once, as does everything under `instant` or reduced motion, when text is
 *   replaced instead of extended, and where `requestAnimationFrame` is missing.
 * @consumers `MarkdownReplyBody`, `createTurnPacing`
 */
export function createPacedText(
  text: Accessor<string>,
  live: Accessor<boolean>,
  options: PacedTextOptions = {},
): Accessor<string> {
  const [shown, setShown] = createSignal(untrack(text));
  let frame: number | undefined;
  let last: number | undefined;
  let position = untrack(shown).length;
  let speed = MIN_CHARS_PER_MS;
  let gap = FIRST_GAP_MS;
  let lastArrival: number | undefined;
  let lastTarget = untrack(shown);
  let wasLive = false;

  const step = (now: number): void => {
    frame = undefined;
    const target = untrack(text);
    last ??= now - STEP_MS;
    if (now - last >= STEP_MS - 4) {
      position = Math.min(target.length, position + (now - last) * speed);
      last = now;
      const end = wordEnd(target, Math.ceil(position));
      if (end > untrack(shown).length) flush(() => setShown(target.slice(0, end)));
      if (end >= target.length) {
        position = target.length;
        last = undefined;
        return;
      }
    }
    frame = requestAnimationFrame(step);
  };
  const stop = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    last = undefined;
  };
  onCleanup(stop);

  createEffect(
    () => ({
      target: text(),
      streaming: live(),
      ending: !live() || options.ending?.() === true,
      instant: options.instant?.() === true,
    }),
    ({ target, streaming, ending, instant }) => {
      const current = untrack(shown);
      // The last burst often lands together with the end of the stream, so the previous state counts too.
      const streamed = streaming || wasLive || frame !== undefined;
      wasLive = streaming;
      if (instant || !streamed || !canPace() || !target.startsWith(current)) {
        stop();
        position = target.length;
        lastTarget = target;
        if (target !== current) setShown(target);
        return;
      }
      if (target !== lastTarget) {
        const now = performance.now();
        if (lastArrival !== undefined) {
          gap = Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, now - lastArrival, gap * 0.7));
        }
        lastArrival = now;
        lastTarget = target;
        speed = Math.max(MIN_CHARS_PER_MS, (target.length - position) / gap);
      }
      if (target === current) return;
      if (ending) speed = Math.max(speed, (target.length - position) / DRAIN_MS);
      frame ??= requestAnimationFrame(step);
    },
  );
  return shown;
}

function wordEnd(text: string, from: number): number {
  if (from >= text.length) return text.length;
  for (let end = from; end < text.length && end - from <= MAX_WORD; end += 1) {
    if (/\s/.test(text.charAt(end))) return end;
  }
  const code = text.charCodeAt(from - 1);
  return code >= 0xd800 && code <= 0xdbff ? from + 1 : from;
}

const canPace = (): boolean => !isReducedMotion() && typeof requestAnimationFrame === 'function';
