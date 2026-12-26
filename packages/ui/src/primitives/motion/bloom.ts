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

/** Share of its own width and height a dropdown starts from before it springs open. */
const DROPDOWN_FROM_WIDTH = 0.5;
const DROPDOWN_FROM_HEIGHT = 0.15;

/**
 * Sizes that unroll a surface from the corner that meets its trigger: the top corner when it opens
 * below, the bottom one when above, on the side it is aligned to (right when the trigger sits right
 * of its centre). Only the two far edges move; the corner's own edges stay where they rest.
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
  return {
    fromRight: trigger.left + trigger.width / 2 > surface.left + surface.width / 2,
    fromBottom: trigger.top + trigger.height / 2 > surface.top + surface.height / 2,
    from: {
      width: px(Math.max(1, surface.width * DROPDOWN_FROM_WIDTH)),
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
 * @primitive animateOriginDropdown
 * @invariants
 * - A dropdown that springs open from the corner meeting its trigger (top right below a right-aligned
 *   trigger, bottom left above a left-aligned one, and so on): its box grows from half its width and a
 *   sliver of its height to its own size, fading in, and folds back into that corner on close.
 * - Its content keeps its resting width and place throughout, so the box reveals the rows rather than
 *   carrying or squashing them.
 * - Only width and height move, on one `popover` spring (unless `spring` is given): the surface is
 *   positioned from the corner's own edges while it unrolls, so that corner and the rows against it
 *   never move, through the overshoot and as it settles. No transform is used, so the settled surface
 *   draws exactly as its last frame did. A reopen mid-close starts over.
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
  // The size follows the spring's pace without overshoot, one whole pixel at a time relative to its
  // resting size: a layout size that creeps through the tail of a bouncy spring crosses pixel edges
  // back and forth, and the whole card seems to jiggle as it settles. Here it stops dead at rest.
  const widthTo = parseFloat(to.width);
  const heightTo = parseFloat(to.height);
  const widthFrom = parseFloat(from.width);
  const heightFrom = parseFloat(from.height);
  const tracks = options.open
    ? [
        sampleSpringPixels(spring, widthFrom, widthTo, { bounce: 0 }),
        sampleSpringPixels(spring, heightFrom, heightTo, { bounce: 0 }),
      ]
    : [
        sampleSpringPixels(spring, widthTo, widthFrom, { bounce: 0 }),
        sampleSpringPixels(spring, heightTo, heightFrom, { bounce: 0 }),
      ];
  const length = Math.max(...tracks.map((t) => t.length));
  const pad = (t: number[]): number[] => [...t, ...Array(length - t.length).fill(t.at(-1))];
  const [widths = [], heights = []] = tracks.map(pad);
  const fade = Array.from({ length }, (_, i) => {
    const p = Math.min(1, i / Math.max(1, Math.ceil(length * 0.6) - 1));
    return options.open ? p : 1 - p;
  });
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
