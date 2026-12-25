import { animate } from 'motion/mini';
import { motionTimeScale, type SpringPresetName, springTransition } from './springs';
import { isViewportFrozen, subscribeViewportFreeze } from './viewport-freeze';

/** A keyframe track: `[from, to]` (or more stops). Keys are camelCase style names or `--css-vars`. */
export type MotionKeyframes = Record<string, readonly (string | number)[]>;

/**
 * What happens to the animated inline styles once an animation finishes naturally.
 * - `'clear'` (default): remove them so CSS classes / CSS variables own the value again.
 * - `'keep'`: leave the final keyframe written inline.
 * - a function: called instead, e.g. to re-apply a value Solid owns (`el.style.flexGrow = String(target())`).
 */
export type MotionSettle = 'clear' | 'keep' | ((el: HTMLElement) => void);

export interface MotionOptions {
  /** Spring preset (default `soft`). Ignored when `duration` is set. */
  readonly spring?: SpringPresetName;
  /** Tween duration in seconds; uses `ease` (default expo-out). */
  readonly duration?: number;
  readonly ease?:
    | readonly [number, number, number, number]
    | ((progress: number) => number)
    | string;
  readonly delay?: number;
  /**
   * The animation changes layout geometry (width/height/flex). Broadcasts `ura:layoutmotionstart` /
   * `ura:layoutmotionend` on `document` so native overlays (WebView2 preview panes) can follow bounds per frame.
   */
  readonly layout?: boolean;
  readonly settle?: MotionSettle;
  /** Resume overlapping tracks from their rendered values unless the caller supplies a new coordinate space. */
  readonly interruptFromCurrent?: boolean;
}

/** Handle for a running (or instantly-applied) animation. `finished` resolves on finish *or* interruption. */
export interface MotionHandle {
  readonly finished: Promise<void>;
  /** Stops at the current visual value (committed inline); does not settle. */
  stop(): void;
  /** True if it reached the end rather than being stopped. Valid after `finished` resolves. */
  completed(): boolean;
}

export const LAYOUT_MOTION_START_EVENT = 'ura:layoutmotionstart';
export const LAYOUT_MOTION_END_EVENT = 'ura:layoutmotionend';

const EXPO_OUT = [0.16, 1, 0.3, 1] as const;

const CUBIC_BEZIER_RE =
  /^cubic-bezier\(\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*,\s*([-+.\deE]+)\s*\)$/i;

/**
 * Normalizes easing values for `motion/mini`: WAAPI's `mapEasingToNativeEasing` only maps functions,
 * 4-number bezier tuples, or a few named keywords, silently falling back to linear for `'cubic-bezier(...)'` strings.
 */
function normalizeWaapiEase(
  ease: MotionOptions['ease'],
): [number, number, number, number] | ((progress: number) => number) | string {
  if (!ease) return [...EXPO_OUT];
  if (typeof ease === 'function') return ease;
  if (typeof ease === 'string') {
    const match = CUBIC_BEZIER_RE.exec(ease.trim());
    if (match) {
      return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    }
    return ease;
  }
  return [ease[0], ease[1], ease[2], ease[3]];
}

let activeLayoutMotions = 0;

/** Number of layout-affecting motions currently running (for native-overlay bounds pumps). */
export function layoutMotionCount(): number {
  return activeLayoutMotions;
}

/** Runs work immediately when idle, or once in a single rAF after the last layout motion ends. */
export interface LayoutMotionGate {
  /** Run `flush` now when no layout motion is active, otherwise defer it until `ura:layoutmotionend`. */
  request(): void;
  /** Cancel any pending rAF and remove the document listener. */
  dispose(): void;
}

/**
 * @primitive createLayoutMotionGate
 * @invariants
 * - While `layoutMotionCount() > 0`, `request()` only marks work pending; ResizeObserver work never forces a
 *   synchronous layout mid-slide.
 * - Pending work flushes at most once, in one `requestAnimationFrame` after `LAYOUT_MOTION_END_EVENT`; if a
 *   motion is still running when that frame lands, the flush waits for the next end event.
 * - `dispose()` cancels the pending rAF and removes the document listener.
 * @consumers Timeline `observeElementRect`, SmartScrollArea, FloatingScrollbar, MiddleTruncate, ModelHarnessStrip
 */
export function createLayoutMotionGate(flush: () => void): LayoutMotionGate {
  let pending = false;
  let rafId: number | undefined;

  const cancelRaf = (): void => {
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = undefined;
  };

  const run = (): void => {
    rafId = undefined;
    if (!pending || layoutMotionCount() > 0) return;
    pending = false;
    flush();
  };

  const schedule = (): void => {
    if (typeof requestAnimationFrame !== 'function') {
      run();
      return;
    }
    cancelRaf();
    rafId = requestAnimationFrame(run);
  };

  const onMotionEnd = (): void => {
    if (pending) schedule();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener(LAYOUT_MOTION_END_EVENT, onMotionEnd);
  }

  return {
    request(): void {
      if (layoutMotionCount() > 0) {
        pending = true;
        return;
      }
      pending = false;
      cancelRaf();
      flush();
    },
    dispose(): void {
      pending = false;
      cancelRaf();
      if (typeof document !== 'undefined') {
        document.removeEventListener(LAYOUT_MOTION_END_EVENT, onMotionEnd);
      }
    },
  };
}

/**
 * Counts one layout-affecting motion that is not driven by {@link motionAnimate} (e.g. a bespoke WAAPI height
 * animation) so native overlays still get `ura:layoutmotionstart`/`end`. Returns an idempotent `end` function;
 * call it on finish, cancel and disposal so the events stay paired.
 *
 * @primitive Layout-motion span counter (motion layer)
 * @invariants Events fire only on the 0->1 and 1->0 transitions; the returned end is idempotent
 * @consumers Collapse, motionAnimate-adjacent bespoke WAAPI layout animations
 */
export function trackLayoutMotion(): () => void {
  activeLayoutMotions += 1;
  if (activeLayoutMotions === 1) emitLayoutMotion(LAYOUT_MOTION_START_EVENT);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeLayoutMotions = Math.max(0, activeLayoutMotions - 1);
    if (activeLayoutMotions === 0) emitLayoutMotion(LAYOUT_MOTION_END_EVENT);
  };
}

/**
 * Where `el` will be once the animations running around it (on its siblings, ancestors and their siblings) end.
 *
 * @primitive measureSettledRect
 * @invariants Seeks those animations to their end, reads the layout and puts them back in the same task, so
 *   nothing is painted and no animation finishes. Returns `null` when nothing animates around `el`.
 * @consumers `<BrowserPreviewPanel />`
 */
export function measureSettledRect(el: HTMLElement): DOMRect | null {
  if (typeof document === 'undefined' || typeof document.getAnimations !== 'function') return null;
  const seeked: { animation: Animation; time: CSSNumberish }[] = [];
  for (const animation of document.getAnimations()) {
    const effect = animation.effect;
    if (animation.playState !== 'running' || !(effect instanceof KeyframeEffect)) continue;
    if (!effect.target?.parentElement?.contains(el)) continue;
    const end = Number(effect.getComputedTiming().endTime);
    if (!Number.isFinite(end) || end <= 0) continue;
    seeked.push({ animation, time: animation.currentTime ?? 0 });
    animation.currentTime = Math.max(0, end - 0.01);
  }
  if (seeked.length === 0) return null;
  const rect = el.getBoundingClientRect();
  for (const { animation, time } of seeked) animation.currentTime = time;
  return rect;
}

function emitLayoutMotion(type: string): void {
  if (typeof document === 'undefined' || typeof CustomEvent === 'undefined') return;
  document.dispatchEvent(new CustomEvent(type));
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Resolved reduced-motion state: the app-level `data-reduced-motion` attribute (OS preference merged with
 * the user's setting by `apply-theme.ts`) wins; falls back to the media query.
 */
export function isReducedMotion(): boolean {
  if (typeof document === 'undefined') return true;
  const attr = document.documentElement?.getAttribute('data-reduced-motion');
  if (attr === 'true') return true;
  if (attr === 'false') return false;
  return prefersReducedMotion();
}

/** Root attribute that forces every motion to settle immediately (tests, perf modes, screenshots). */
export const INSTANT_MOTION_ATTR = 'data-instant-motion';

/** Either root flag or the OS media query can force instant settlement, matching CSS. */
export function isInstantMotion(): boolean {
  if (typeof document === 'undefined') return true;
  const root = document.documentElement;
  return (
    root?.getAttribute(INSTANT_MOTION_ATTR) === 'true' ||
    root?.getAttribute('data-reduced-motion') === 'true' ||
    prefersReducedMotion()
  );
}

/** Whether `el` can run a WAAPI animation right now (connected, WAAPI present, motion allowed, viewport active). */
export function canAnimate(el: Element | null | undefined): boolean {
  return (
    !!el &&
    el.isConnected &&
    typeof (el as HTMLElement).animate === 'function' &&
    !isInstantMotion() &&
    !isViewportFrozen()
  );
}

// While the window is minimized/hidden/iconic, hold one paired layout-motion lease so every gated
// ResizeObserver (Timeline, createVirtualizer, TerminalView, WebView2Surface, etc.) defers DOM
// reflows while keeping background state updates live, then flushes once cleanly on restore.
let endViewportFreezeMotion: (() => void) | undefined;
subscribeViewportFreeze((nextFrozen) => {
  if (nextFrozen) {
    if (!endViewportFreezeMotion) endViewportFreezeMotion = trackLayoutMotion();
  } else if (endViewportFreezeMotion) {
    const end = endViewportFreezeMotion;
    endViewportFreezeMotion = undefined;
    end();
  }
});

function toKebab(name: string): string {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function writeStyle(el: HTMLElement, name: string, value: string | number): void {
  const text =
    typeof value === 'number' && !UNITLESS.has(name) && !name.startsWith('--')
      ? `${value}px`
      : String(value);
  el.style.setProperty(toKebab(name), text);
}

const UNITLESS = new Set(['opacity', 'flexGrow', 'flexShrink', 'zIndex', 'scale']);

function applySettle(el: HTMLElement, keyframes: MotionKeyframes, settle: MotionSettle): void {
  if (typeof settle === 'function') {
    settle(el);
    return;
  }
  for (const [name, track] of Object.entries(keyframes)) {
    if (settle === 'clear') el.style.removeProperty(toKebab(name));
    else {
      const last = track[track.length - 1];
      if (last !== undefined) writeStyle(el, name, last);
    }
  }
}

/** Per-element controls: every running motion on an element, cancelled through one place. */
const running = new WeakMap<HTMLElement, Set<MotionHandleImpl>>();

/** Compositor properties worth promoting; layout properties gain nothing from `will-change`. */
const WILL_CHANGE_PROPS = new Set(['transform', 'opacity', 'translate']);
const willChangeOriginals = new WeakMap<HTMLElement, string>();

/** Recomputes `will-change` from the element's running motions; restores the original once none remain. */
function syncWillChange(el: HTMLElement): void {
  const props = new Set<string>();
  for (const handle of running.get(el) ?? []) {
    for (const key of handle.keys) if (WILL_CHANGE_PROPS.has(key)) props.add(key);
  }
  if (props.size > 0) {
    el.setAttribute('data-animating', 'true');
    if (!willChangeOriginals.has(el)) willChangeOriginals.set(el, el.style.willChange);
    el.style.willChange = [...props].join(', ');
    return;
  }
  el.removeAttribute('data-animating');
  if (!willChangeOriginals.has(el)) return;
  const original = willChangeOriginals.get(el) ?? '';
  willChangeOriginals.delete(el);
  if (original) el.style.willChange = original;
  else el.style.removeProperty('will-change');
}

class MotionHandleImpl implements MotionHandle {
  readonly finished: Promise<void>;
  private resolve!: () => void;
  private done = false;
  private reachedEnd = false;

  constructor(
    private readonly el: HTMLElement,
    readonly keys: readonly string[],
    private readonly layout: boolean,
    private readonly controls: { cancel(): void } | null,
  ) {
    this.finished = new Promise<void>((resolve) => {
      this.resolve = resolve;
    });
    if (layout) {
      activeLayoutMotions += 1;
      if (activeLayoutMotions === 1) emitLayoutMotion(LAYOUT_MOTION_START_EVENT);
    }
  }

  overlaps(keys: readonly string[]): boolean {
    return keys.some((k) => this.keys.includes(k));
  }

  end(reachedEnd: boolean): void {
    if (this.done) return;
    this.done = true;
    this.reachedEnd = reachedEnd;
    running.get(this.el)?.delete(this);
    syncWillChange(this.el);
    if (this.layout) {
      activeLayoutMotions = Math.max(0, activeLayoutMotions - 1);
      if (activeLayoutMotions === 0) emitLayoutMotion(LAYOUT_MOTION_END_EVENT);
    }
    this.resolve();
  }

  /**
   * Cancels playback and commits the rendered value inline. With `resume`, only those properties keep their
   * snapshot (the replacement animation continues them); the rest are cleared so CSS/Solid own them again
   * instead of being left at a stale mid-flight value nothing will settle.
   */
  stop(resume?: readonly string[]): void {
    if (this.done) return;
    if (this.controls) {
      const computed =
        typeof getComputedStyle === 'function' ? getComputedStyle(this.el) : undefined;
      const snapshot = this.keys.map((name) => {
        const prop = toKebab(name);
        return [prop, computed?.getPropertyValue(prop).trim()] as const;
      });
      this.controls.cancel();
      const resumed = resume ? new Set(resume.map(toKebab)) : undefined;
      for (const [prop, value] of snapshot) {
        if (resumed && !resumed.has(prop)) this.el.style.removeProperty(prop);
        else if (value) this.el.style.setProperty(prop, value);
      }
    }
    this.end(false);
  }

  completed(): boolean {
    return this.reachedEnd;
  }

  isDone(): boolean {
    return this.done;
  }
}

/**
 * @primitive motionAnimate
 * @invariants
 * - The only entry point to `motion/mini` in the app; features never import `motion` directly.
 * - Overlapping motions cancel the previous playback. Starts stay explicit unless `interruptFromCurrent`
 *   requests the previous rendered value, allowing callers to supply starts in new layout coordinates.
 * - Callbacks of a replaced animation never settle styles: finish/cleanup is guarded by handle identity.
 * - `will-change` is set only while transform/opacity motions run and restored when the last one ends.
 * - Layout motions keep `ura:layoutmotionstart`/`end` paired across completion, cancellation and disposal.
 * - Instant motion (`data-instant-motion`, `data-reduced-motion`, OS reduced motion), frozen/minimized
 *   viewports (`isViewportFrozen()`), or no WAAPI (tests): applies the end state instantly and resolves so
 *   background chat/tool updates never queue WAAPI animations to burst-play on refocus.
 * - Settles inline styles on natural finish so Solid/CSS stay the owners of resting values.
 * @consumers `presence`, `Presence`, `animateOriginBloom`, `createFlipList`, `Collapse`, `DetentSlider`,
 *   `Switch`, layout hosts
 */
export function motionAnimate(
  el: HTMLElement,
  keyframes: MotionKeyframes,
  options: MotionOptions = {},
): MotionHandle {
  const keys = Object.keys(keyframes);
  const settle = options.settle ?? 'clear';

  const interrupted = new Set<string>();
  const existing = running.get(el);
  if (existing) {
    for (const handle of [...existing]) {
      if (!handle.overlaps(keys)) continue;
      if (options.interruptFromCurrent) {
        for (const key of handle.keys) if (keys.includes(key)) interrupted.add(key);
      }
      handle.stop(keys);
    }
  }

  if (!canAnimate(el)) {
    applySettle(el, keyframes, settle);
    const handle = new MotionHandleImpl(el, keys, false, null);
    handle.end(true);
    return handle;
  }

  const transition =
    options.duration !== undefined
      ? {
          duration: options.duration * motionTimeScale(),
          ease: normalizeWaapiEase(options.ease),
        }
      : springTransition(options.spring ?? 'soft');

  // Explicit-from keyframes; mini reads `null` from computed style, which we avoid for determinism.
  const definition: Record<string, (string | number)[]> = {};
  for (const [name, track] of Object.entries(keyframes)) {
    const from = interrupted.has(name) ? el.style.getPropertyValue(toKebab(name)).trim() : '';
    definition[name] = from && track.length > 1 ? [from, ...track.slice(1)] : [...track];
  }

  const controls = animate(
    el,
    definition as never,
    {
      ...transition,
      delay: options.delay,
    } as never,
  );
  const handle = new MotionHandleImpl(el, keys, Boolean(options.layout), controls);
  let set = running.get(el);
  if (!set) {
    set = new Set();
    running.set(el, set);
  }
  set.add(handle);
  syncWillChange(el);

  controls.finished.then(
    () => {
      if (handle.isDone()) return;
      applySettle(el, keyframes, settle);
      handle.end(true);
    },
    () => handle.end(false),
  );
  return handle;
}

/** Stops every running motion on `el` (at its current visual value). */
export function stopMotion(el: HTMLElement): void {
  const set = running.get(el);
  if (!set) return;
  for (const handle of [...set]) handle.stop();
}

/**
 * @primitive stopMotionProps
 * @invariants
 * - Stops every running motion on `el` whose animated properties overlap `props`, leaving
 *   unrelated motion tracks on `el` untouched.
 * - Prevents competing `flexGrow` share springs from overriding an enter/exit slide or writing
 *   stale resting styles in a late `settle` callback.
 * @consumers `flexPresence` (`packages/ui/src/primitives/motion/presence.ts`)
 */
export function stopMotionProps(el: HTMLElement, props: readonly string[]): void {
  const set = running.get(el);
  if (!set) return;
  for (const handle of [...set]) {
    if (handle.overlaps(props)) handle.stop();
  }
}

/** Current translate offset (px) of a running transform animation, read from computed style. */
export function currentTranslate(el: HTMLElement): { x: number; y: number } {
  if (typeof getComputedStyle !== 'function') return { x: 0, y: 0 };
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return { x: 0, y: 0 };
  const match = /matrix(3d)?\(([^)]+)\)/.exec(transform);
  if (!match?.[2]) return { x: 0, y: 0 };
  const parts = match[2].split(',').map((v) => Number.parseFloat(v));
  return match[1]
    ? { x: parts[12] ?? 0, y: parts[13] ?? 0 }
    : { x: parts[4] ?? 0, y: parts[5] ?? 0 };
}
