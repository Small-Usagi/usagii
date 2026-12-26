import { type MotionHandle, type MotionKeyframes, motionAnimate, stopMotionProps } from './animate';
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

/** Options for {@link animateOriginDropdown}. */
export interface OriginDropdownOptions {
  /** `true` unrolls the surface out of the trigger's corner, `false` rolls it back up (styles kept for retained exit DOM). */
  readonly open: boolean;
  /** Element or rect the surface drops from. Without one it falls back to {@link animateOriginBloom}. */
  readonly trigger?: Element | BloomRect;
  readonly spring?: SpringPresetName;
}

/** How far a dropdown's content drifts in from its trigger's side while it unrolls. */
const DROPDOWN_CONTENT_DRIFT_PX = 6;

/**
 * Sizes and offsets that unroll a surface from the edge facing its trigger: down from its top when it
 * opens below the trigger, up from its bottom when it opens above. Its width never changes.
 */
export function dropdownFromTrigger(
  trigger: BloomRect,
  surface: BloomRect,
): {
  readonly from: { height: string; transform: string; content: string };
  readonly to: { height: string; transform: string; content: string };
} {
  const height = Math.max(1, Math.min(trigger.height, surface.height));
  const fromBottom = trigger.top + trigger.height / 2 > surface.top + surface.height / 2;
  const dy = fromBottom ? surface.height - height : 0;
  const drift = fromBottom ? DROPDOWN_CONTENT_DRIFT_PX : -DROPDOWN_CONTENT_DRIFT_PX;
  return {
    from: {
      height: px(height),
      transform: `translateY(${px(dy)})`,
      content: `translateY(${px(drift - dy)})`,
    },
    to: { height: px(surface.height), transform: 'translateY(0px)', content: 'translateY(0px)' },
  };
}

/** Set on a surface while it unrolls, so its positioner leaves it where the unroll started. */
export const DROPDOWN_UNROLLING_ATTR = 'data-unrolling';

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
const pinned = new WeakMap<HTMLElement, () => void>();
const latestDropdown = new WeakMap<HTMLElement, MotionHandle>();

/** Holds the surface's content at its resting width so text never reflows while the box resizes. */
function pinContent(el: HTMLElement): () => void {
  const done = pinned.get(el);
  if (done) return done;
  const children = [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
  const widths = children.map((c) => c.style.width);
  const overflow = el.style.overflow;
  for (const child of children) child.style.width = `${child.offsetWidth}px`;
  el.style.overflow = 'hidden';
  const release = (): void => {
    if (pinned.get(el) !== release) return;
    pinned.delete(el);
    children.forEach((c, i) => {
      c.style.width = widths[i] ?? '';
    });
    el.style.overflow = overflow;
  };
  pinned.set(el, release);
  return release;
}

/**
 * @primitive animateOriginDropdown
 * @invariants
 * - A dropdown that unrolls: the surface's box grows from the trigger's height to its own, out of the edge
 *   that faces the trigger (down below it, up above it), and rolls back the same way on close. Its width
 *   never changes. Its content keeps its resting width and place, fading in with a small drift from the
 *   trigger's side, so the box reveals it rather than squashing or slicing it.
 * - Height and the edge offset share one `popover` spring (unless `spring` is given), so the trigger's edge
 *   stays fixed through the spring's overshoot; a reopen mid-close starts again from the trigger.
 * - Open settles by clearing inline styles; close keeps the end state for exit DOM still mounted.
 * - With no trigger, or a trigger that has no size, it is the plain {@link animateOriginBloom}.
 * @consumers `PopoverPortal` (`bloomMotion="dropdown"`), `GlassPopover` (`openMotion="dropdown"`)
 */
export function animateOriginDropdown(
  el: HTMLElement,
  options: OriginDropdownOptions,
): MotionHandle {
  const triggerRect = options.trigger
    ? 'getBoundingClientRect' in options.trigger
      ? options.trigger.getBoundingClientRect()
      : options.trigger
    : undefined;
  if (!triggerRect || triggerRect.width <= 0 || triggerRect.height <= 0) {
    return animateOriginBloom(el, options);
  }
  // Measure the resting box: end a running unroll (and any size it kept inline) first, then
  // start from the trigger again, since a box caught mid-close has no size worth keeping.
  stopMotionProps(el, ['height', 'transform', 'opacity']);
  for (const prop of ['height', 'transform', 'opacity']) el.style.removeProperty(prop);
  for (const child of el.children) {
    if (!(child instanceof HTMLElement)) continue;
    stopMotionProps(child, ['opacity', 'transform']);
    child.style.removeProperty('opacity');
    child.style.removeProperty('transform');
  }
  el.removeAttribute(DROPDOWN_UNROLLING_ATTR);
  const rect = el.getBoundingClientRect();
  const release = pinContent(el);
  const { from, to } = dropdownFromTrigger(triggerRect, rect);
  const spring = options.spring ?? 'popover';
  el.setAttribute(DROPDOWN_UNROLLING_ATTR, 'true');
  // The box grows from the trigger's edge while its content, held where it will rest, fades in
  // with a small drift from the same side, so no row reads as sliced mid-way.
  const content = [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
  const boxFrames: MotionKeyframes = {
    height: [from.height, to.height],
    transform: [from.transform, to.transform],
  };
  const contentFrames: MotionKeyframes = { opacity: [0, 1], transform: [from.content, to.content] };
  const reverse = (frames: MotionKeyframes): MotionKeyframes =>
    Object.fromEntries(Object.entries(frames).map(([k, v]) => [k, [...v].reverse()]));
  const handle = options.open
    ? motionAnimate(el, { ...boxFrames, opacity: [0.6, 1] }, { spring })
    : motionAnimate(el, { ...reverse(boxFrames), opacity: [1, 0] }, { spring, settle: 'keep' });
  for (const child of content) {
    stopMotionProps(child, ['opacity', 'transform']);
    if (options.open) motionAnimate(child, contentFrames, { spring });
    else motionAnimate(child, reverse(contentFrames), { spring: 'exit', settle: 'keep' });
  }
  const settled = (): void => {
    if (latestDropdown.get(el) !== handle) return;
    latestDropdown.delete(el);
    el.removeAttribute(DROPDOWN_UNROLLING_ATTR);
    if (options.open) release();
  };
  latestDropdown.set(el, handle);
  void handle.finished.then(settled, settled);
  return handle;
}
