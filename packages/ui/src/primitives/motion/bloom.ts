import { type MotionHandle, motionAnimate } from './animate';
import type { SpringPresetName } from './springs';

/** Uniform scale an origin bloom grows from (and shrinks back to). */
export const BLOOM_FROM_SCALE = 0.9;
export const BLOOM_OPEN_DURATION_MS = 300;
export const BLOOM_CLOSE_DURATION_MS = 150;
export const BLOOM_OPEN_EASE = [0.34, 1.32, 0.64, 1] as const;
export const BLOOM_CLOSE_EASE = [0.7, 0, 0.84, 0] as const;

/** Minimal rect shape, so DOMRects and registry snapshots both qualify. */
export interface BloomRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * @primitive bloomOrigin
 * @invariants
 * - Pure geometry: the trigger's centre expressed in the surface's own box, clamped to its edges, rounded to
 *   whole pixels. A surface below its trigger blooms from its top edge, a flipped one from its bottom edge.
 * - The single source for the origin used by `animateOriginBloom` and native cutout bounds sync
 *   (`OverlayBoundsRegistry` / `WebView2Surface`), so the HTML surface and its native hole scale alike.
 * @consumers `animateOriginBloom`; `PopoverPortal`, `OverlayBoundsRegistry` (phase 3 rewire)
 */
export function bloomOrigin(trigger: BloomRect, surface: BloomRect): { x: number; y: number } {
  const clamp = (value: number, max: number): number =>
    Math.round(Math.max(0, Math.min(max, value)));
  return {
    x: clamp(trigger.left + trigger.width / 2 - surface.left, surface.width),
    y: clamp(trigger.top + trigger.height / 2 - surface.top, surface.height),
  };
}

/** `transform-origin` value for {@link bloomOrigin}. */
export function bloomOriginCss(trigger: BloomRect, surface: BloomRect): string {
  const { x, y } = bloomOrigin(trigger, surface);
  return `${x}px ${y}px`;
}

/** Options for {@link animateOriginBloom}. */
export interface OriginBloomOptions {
  /** `true` blooms in, `false` shrinks back out (styles kept so retained exit DOM stays invisible). */
  readonly open: boolean;
  /** Element or rect the surface grows out of; omitted keeps the surface's CSS `transform-origin`. */
  readonly trigger?: Element | BloomRect;
  readonly spring?: SpringPresetName;
}

const BLOOM_TRANSFORM = `scale(${BLOOM_FROM_SCALE})`;
const originalOrigins = new WeakMap<HTMLElement, string>();
const latestBloom = new WeakMap<HTMLElement, MotionHandle>();

/**
 * @primitive animateOriginBloom
 * @invariants
 * - Animates only uniform `transform: scale(BLOOM_FROM_SCALE)` ↔ `scale(1)` and `opacity` through `motionAnimate` using
 *   the `popover` spring (`300ms`, `bounce: 0.18`) on open and the `exit` spring (`240ms`, `bounce: 0`) on close, so native
 *   WebView2 `liveBloomCutout` scaling mirrors the HTML surface 1:1 and reversals continue from current values.
 * - A glass bloom root never rests at identity: `styles/glass-overlays.css` gives `[data-motion-bloom="true"]` and the modal
 *   frame `scale: var(--ura-glass-rest-scale)` (`1.00001`), which composes with the animated `transform`.
 *   Chromium renders a `backdrop-filter` differently at exact identity than under any other transform, so
 *   without it the spring's landing on `scale(1)` (~530ms) shows as a discrete blur step after the open.
 * - A trigger sets a temporary inline `transform-origin` from {@link bloomOrigin}; the previous value is
 *   restored when the bloom ends, even if a reversal replaced it.
 * - Open settles by clearing inline styles; close keeps the end state for exit DOM still mounted.
 * @consumers `Presence` (default motion); `GlassPopover`, `GlassMenu`, `ModalHost`
 */
export function animateOriginBloom(el: HTMLElement, options: OriginBloomOptions): MotionHandle {
  if (options.trigger) {
    const triggerRect =
      'getBoundingClientRect' in options.trigger
        ? options.trigger.getBoundingClientRect()
        : options.trigger;
    if (!originalOrigins.has(el)) originalOrigins.set(el, el.style.transformOrigin);
    el.style.transformOrigin = bloomOriginCss(triggerRect, el.getBoundingClientRect());
  }
  const handle = options.open
    ? motionAnimate(
        el,
        { opacity: [0, 1], transform: [BLOOM_TRANSFORM, 'scale(1)'] },
        { spring: options.spring ?? 'popover', interruptFromCurrent: true },
      )
    : motionAnimate(
        el,
        { opacity: [1, 0], transform: ['scale(1)', BLOOM_TRANSFORM] },
        {
          spring: options.spring ?? 'exit',
          settle: 'keep',
          interruptFromCurrent: true,
        },
      );
  latestBloom.set(el, handle);
  void handle.finished.then(() => {
    // A reversal's bloom owns the origin now; only the last bloom on `el` may restore it.
    if (latestBloom.get(el) !== handle) return;
    latestBloom.delete(el);
    if (!originalOrigins.has(el)) return;
    el.style.transformOrigin = originalOrigins.get(el) ?? '';
    originalOrigins.delete(el);
  });
  return handle;
}

/** Options for {@link animateOriginMorph}. */
export interface OriginMorphOptions {
  /** `true` morphs out of the trigger, `false` morphs back into it (styles kept for retained exit DOM). */
  readonly open: boolean;
  /** Element or rect the surface morphs out of. Without one it falls back to {@link animateOriginBloom}. */
  readonly trigger?: Element | BloomRect;
  readonly spring?: SpringPresetName;
}

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;

/**
 * The surface's clip and offset that make it read as its trigger: a band of the trigger's height and
 * horizontal span, rounded like a pill, drawn over the trigger itself.
 */
export function morphFromTrigger(
  trigger: BloomRect,
  surface: BloomRect,
  surfaceRadius: string,
): {
  readonly from: { clipPath: string; transform: string };
  readonly to: { clipPath: string; transform: string };
} {
  const height = Math.min(trigger.height, surface.height);
  const left = Math.max(0, Math.min(trigger.left - surface.left, surface.width - 1));
  const right = Math.max(
    0,
    Math.min(
      surface.left + surface.width - (trigger.left + trigger.width),
      surface.width - left - 1,
    ),
  );
  // Below the trigger, the band is the surface's top edge; above it, its bottom edge.
  const below = trigger.top + trigger.height / 2 <= surface.top + surface.height / 2;
  const top = below ? 0 : surface.height - height;
  const bottom = below ? surface.height - height : 0;
  const dy = below
    ? trigger.top - surface.top
    : trigger.top + trigger.height - (surface.top + surface.height);
  return {
    from: {
      clipPath: `inset(${px(top)} ${px(right)} ${px(bottom)} ${px(left)} round ${px(height / 2)})`,
      transform: `translateY(${px(dy)})`,
    },
    to: {
      clipPath: `inset(0px 0px 0px 0px round ${surfaceRadius})`,
      transform: 'translateY(0px)',
    },
  };
}

/**
 * @primitive animateOriginMorph
 * @invariants
 * - The surface grows out of its trigger's own shape: a clip that starts as a pill over the trigger opens
 *   to the surface's rounded box while the surface slides into place, and closing runs the same path back.
 * - Both directions use the `popover` spring (unless `spring` is given) and continue from current values when reversed.
 * - Open settles by clearing inline styles; close keeps the end state for exit DOM still mounted.
 * - With no trigger, or a trigger that has no size, it is the plain {@link animateOriginBloom}.
 * @consumers `PopoverPortal` (`bloomMotion="morph"`), `GlassPopover` (`openMotion="morph"`)
 */
export function animateOriginMorph(el: HTMLElement, options: OriginMorphOptions): MotionHandle {
  const triggerRect = options.trigger
    ? 'getBoundingClientRect' in options.trigger
      ? options.trigger.getBoundingClientRect()
      : options.trigger
    : undefined;
  if (!triggerRect || triggerRect.width <= 0 || triggerRect.height <= 0) {
    return animateOriginBloom(el, options);
  }
  const radius =
    typeof getComputedStyle === 'function'
      ? getComputedStyle(el).borderTopLeftRadius || '14px'
      : '14px';
  const { from, to } = morphFromTrigger(triggerRect, el.getBoundingClientRect(), radius);
  const spring = options.spring ?? 'popover';
  return options.open
    ? motionAnimate(
        el,
        {
          opacity: [0.25, 1],
          clipPath: [from.clipPath, to.clipPath],
          transform: [from.transform, to.transform],
        },
        { spring, interruptFromCurrent: true },
      )
    : motionAnimate(
        el,
        {
          opacity: [1, 0],
          clipPath: [to.clipPath, from.clipPath],
          transform: [to.transform, from.transform],
        },
        { spring, settle: 'keep', interruptFromCurrent: true },
      );
}
