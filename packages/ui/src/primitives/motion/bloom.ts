import { type MotionHandle, type MotionKeyframes, motionAnimate, stopMotionProps } from './animate';
import { SPRING_SAMPLE_FPS, type SpringPresetName, sampleSpringPixels } from './springs';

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

/** Share of its own height a dropdown starts from before it unrolls. */
const DROPDOWN_FROM_HEIGHT = 0.08;
/** Critically-damped open/close pacing (seconds) when no custom spring is supplied. */
const DROPDOWN_OPEN_DURATION = 0.16;
const DROPDOWN_CLOSE_DURATION = 0.13;
/** Frames (~33ms at 60fps) that height leads before width begins widening on open. */
const DROPDOWN_WIDTH_LEAD_FRAMES = 2;

/**
 * Sizes that unroll a surface from the corner that meets its trigger: the top corner when it opens
 * below, the bottom one when above, on the side it is aligned to (right when the trigger sits right
 * of its centre). Width starts at the trigger's own width (clamped to the surface's width) and
 * height starts from a thin sliver; only the two far edges move while the corner's edges stay put.
 */
export function dropdownFromTrigger(
  trigger: BloomRect,
  surface: BloomRect,
): {
  readonly fromRight: boolean;
  readonly fromBottom: boolean;
  readonly from: { width: string; height: string };
  readonly to: { width: string; height: string };
} {
  const startWidth =
    trigger.width > 0 ? Math.min(surface.width, trigger.width) : surface.width * 0.5;
  return {
    fromRight: trigger.left + trigger.width / 2 > surface.left + surface.width / 2,
    fromBottom: trigger.top + trigger.height / 2 > surface.top + surface.height / 2,
    from: {
      width: px(Math.max(1, startWidth)),
      height: px(Math.max(1, surface.height * DROPDOWN_FROM_HEIGHT)),
    },
    to: { width: px(surface.width), height: px(surface.height) },
  };
}

/** Set on a surface while it unrolls, so its positioner leaves it where the unroll started. */
export const DROPDOWN_UNROLLING_ATTR = 'data-unrolling';

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
const pinned = new WeakMap<HTMLElement, () => void>();
const latestDropdown = new WeakMap<HTMLElement, MotionHandle>();
/** Inline styles an unroll sets on its surface, all cleared when it settles. */
const UNROLL_INLINE = [
  'width',
  'height',
  'opacity',
  'align-items',
  'justify-content',
  'right',
  'bottom',
];

/**
 * Positions a fixed surface from its right or bottom edge instead of its left or top, keeping that
 * edge exactly where it is: one measured correction absorbs any scrollbar or containing-block offset.
 */
function holdEdge(el: HTMLElement, edge: 'right' | 'bottom', at: number): void {
  const viewport = edge === 'right' ? window.innerWidth : window.innerHeight;
  const start = edge === 'right' ? 'left' : 'top';
  el.style.setProperty(start, 'auto');
  el.style.setProperty(edge, `${viewport - at}px`);
  const drawn = el.getBoundingClientRect()[edge];
  el.style.setProperty(edge, `${viewport - at + (drawn - at)}px`);
}

/** The left and top the positioner gave a surface, kept while an unroll repositions it. */
const latestRest = new WeakMap<HTMLElement, { left: string; top: string }>();

/** Holds the surface's content at its resting width so text never reflows while the box resizes. */
function pinContent(el: HTMLElement): () => void {
  const done = pinned.get(el);
  if (done) return done;
  const children = [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
  const saved = children.map((c) => ({
    width: c.style.width,
    height: c.style.height,
    flexShrink: c.style.flexShrink,
  }));
  const overflow = el.style.overflow;
  // Fractional sizes: a whole-pixel pin would reflow the text by a hair when it lets go. Height is
  // held too, so a child that may shrink keeps its place while the box grows past it.
  for (const child of children) {
    const box = child.getBoundingClientRect();
    child.style.width = `${box.width}px`;
    child.style.height = `${box.height}px`;
    child.style.flexShrink = '0';
  }
  el.style.overflow = 'hidden';
  const release = (): void => {
    if (pinned.get(el) !== release) return;
    pinned.delete(el);
    children.forEach((c, i) => {
      c.style.width = saved[i]?.width ?? '';
      c.style.height = saved[i]?.height ?? '';
      c.style.flexShrink = saved[i]?.flexShrink ?? '';
    });
    el.style.overflow = overflow;
  };
  pinned.set(el, release);
  return release;
}

/**
 * Opacity keyframes across `length` frames of a dropdown unroll:
 * - Open fades `0 -> 1` in the first ~35% so content is crisp while the card finishes expanding.
 * - Close holds `1` through the first ~30% as the fold begins, then fades `1 -> 0` to the last frame
 *   so the card visibly tucks back into its trigger instead of vanishing mid-flight.
 */
export function dropdownFadeFrames(length: number, open: boolean): number[] {
  if (length <= 1) return [open ? 1 : 0];
  const last = length - 1;
  if (open) {
    const fadeEnd = Math.max(1, Math.round(last * 0.35));
    return Array.from({ length }, (_, i) => Math.min(1, i / fadeEnd));
  }
  const holdEnd = Math.floor(last * 0.3);
  const fadeSpan = Math.max(1, last - holdEnd);
  return Array.from({ length }, (_, i) =>
    i <= holdEnd ? 1 : Math.max(0, 1 - (i - holdEnd) / fadeSpan),
  );
}

/**
 * @primitive animateOriginDropdown
 * @invariants
 * - A dropdown that unrolls from the corner meeting its trigger (top right below a right-aligned
 *   trigger, bottom left above a left-aligned one, and so on): its box starts at the trigger's width
 *   and a thin sliver of its height, drops down briskly while widening smoothly right behind it, and
 *   folds back faster into that corner on close.
 * - Its content keeps its resting width and place throughout, so the box reveals the rows rather than
 *   carrying or squashing them.
 * - Only width and height move, critically damped (`bounce: 0`, whole-pixel steps relative to rest):
 *   the surface is positioned from the corner's own edges while it unrolls, so that corner and the
 *   rows against it never move or jiggle. No transform is used, so the settled surface draws exactly
 *   as its last frame did. A reopen mid-close starts over.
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
  // Measure the resting box: end a running unroll (and anything it kept inline) first, then
  // start from the trigger again, since a box caught mid-close has no size worth keeping.
  stopMotionProps(el, ['width', 'height', 'opacity']);
  const rest = latestRest.get(el) ?? { left: el.style.left, top: el.style.top };
  const settleAtRest = (box: HTMLElement): void => {
    for (const prop of UNROLL_INLINE) box.style.removeProperty(prop);
    box.style.left = rest.left;
    box.style.top = rest.top;
  };
  settleAtRest(el);
  latestRest.delete(el);
  el.removeAttribute(DROPDOWN_UNROLLING_ATTR);
  const rect = el.getBoundingClientRect();
  const release = pinContent(el);
  const { fromRight, fromBottom, from, to } = dropdownFromTrigger(triggerRect, rect);
  const spring = options.spring ?? 'popover';
  const visualDuration = options.spring
    ? undefined
    : options.open
      ? DROPDOWN_OPEN_DURATION
      : DROPDOWN_CLOSE_DURATION;
  el.setAttribute(DROPDOWN_UNROLLING_ATTR, 'true');
  latestRest.set(el, rest);
  // Hold the corner's own edges still by positioning from them (right instead of left, bottom
  // instead of top), so only width and height move. Moving an edge and resizing at once rounds
  // two values to the pixel grid on every frame, which jiggles the rows as the spring settles.
  // The content sits against the same corner through the box's own alignment.
  el.style.width = to.width;
  el.style.height = to.height;
  if (fromRight) {
    el.style.alignItems = 'flex-end';
    holdEdge(el, 'right', rect.right);
  }
  if (fromBottom) {
    el.style.justifyContent = 'flex-end';
    holdEdge(el, 'bottom', rect.bottom);
  }
  // The size follows a critically-damped curve, one whole pixel at a time relative to its resting
  // size, so it stops dead at rest without creeping across pixel edges. On open, height drops first
  // while width holds at the trigger's width for a brief lead-in before expanding outward.
  const widthTo = parseFloat(to.width);
  const heightTo = parseFloat(to.height);
  const widthFrom = parseFloat(from.width);
  const heightFrom = parseFloat(from.height);
  const sampleOpts = { bounce: 0, visualDuration };
  const rawWidthTrack = options.open
    ? sampleSpringPixels(spring, widthFrom, widthTo, sampleOpts)
    : sampleSpringPixels(spring, widthTo, widthFrom, sampleOpts);
  const widthTrack =
    options.open && widthFrom < widthTo
      ? [...Array<number>(DROPDOWN_WIDTH_LEAD_FRAMES).fill(widthFrom), ...rawWidthTrack]
      : rawWidthTrack;
  const heightTrack = options.open
    ? sampleSpringPixels(spring, heightFrom, heightTo, sampleOpts)
    : sampleSpringPixels(spring, heightTo, heightFrom, sampleOpts);
  const tracks = [widthTrack, heightTrack];
  const length = Math.max(...tracks.map((t) => t.length));
  const pad = (t: number[]): number[] => [...t, ...Array(length - t.length).fill(t.at(-1))];
  const [widths = [], heights = []] = tracks.map(pad);
  const fade = dropdownFadeFrames(length, options.open);
  const frames: MotionKeyframes = {
    width: widths.map(px),
    height: heights.map(px),
    opacity: fade,
  };
  const duration = (length - 1) / SPRING_SAMPLE_FPS;
  const handle = options.open
    ? motionAnimate(el, frames, { duration, ease: 'linear', settle: settleAtRest })
    : motionAnimate(el, frames, { duration, ease: 'linear', settle: 'keep' });
  const settled = (): void => {
    if (latestDropdown.get(el) !== handle) return;
    latestDropdown.delete(el);
    latestRest.delete(el);
    el.removeAttribute(DROPDOWN_UNROLLING_ATTR);
    if (options.open) release();
  };
  latestDropdown.set(el, handle);
  void handle.finished.then(settled, settled);
  return handle;
}
