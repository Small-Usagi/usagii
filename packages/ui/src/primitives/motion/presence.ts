import { createEffect, createSignal, flush, getOwner, onCleanup } from 'solid-js';
import {
  canAnimate,
  isInstantMotion,
  LAYOUT_MOTION_END_EVENT,
  layoutMotionCount,
  type MotionHandle,
  motionAnimate,
  stopMotionProps,
} from './animate';
import type { SpringPresetName } from './springs';
import { isViewportFrozen } from './viewport-freeze';

/** Context handed to presence enter hooks. */
export interface PresenceEnterContext {
  /** Size of the exit ghost this enter interrupted (re-open mid-close), so the enter continues from it. */
  readonly interruptedRect: DOMRect | null;
}

/** Context handed to presence exit hooks. */
export interface PresenceExitContext {
  /**
   * The element's box measured while it was still laid out, before Solid removed it. Use this, not the ghost's
   * own rect: by the time the ghost is measured, siblings may already have reflowed around the removal
   * (e.g. Main Chat's flex-grow switching back to 1), which would make the exit start with a jump.
   */
  readonly rect: DOMRect;
}

/** Hooks for {@link createPresence}. */
export interface PresenceOptions {
  /** Runs once the element is mounted and laid out. */
  readonly enter?: (el: HTMLElement, ctx: PresenceEnterContext) => MotionHandle | undefined;
  /** Runs on a static clone ("ghost") left in the element's place after Solid unmounts it. */
  readonly exit?: (ghost: HTMLElement, ctx: PresenceExitContext) => MotionHandle | undefined;
  /** Animate the first mount after app boot too (default `false`: panels restored at startup just appear). */
  readonly appear?: boolean;
  /** Runs synchronously while the element renders, only when an enter animation will run. */
  readonly willEnter?: (el: HTMLElement) => void;
  /** Runs after the enter animation ends (or immediately if it didn't start); paired with `willEnter`. */
  readonly didEnter?: (el: HTMLElement) => void;
}

/** Motion could run once `el` is connected (WAAPI present, instant motion off). */
function motionPossible(el: HTMLElement): boolean {
  return typeof el.animate === 'function' && !isInstantMotion();
}

let booting = true;
if (typeof requestAnimationFrame === 'function') {
  requestAnimationFrame(() => requestAnimationFrame(() => (booting = false)));
} else {
  booting = false;
}

/** Root attributes that identify live hosts; stripped from ghosts so queries never resolve to one. */
function sanitizeGhost(ghost: HTMLElement): void {
  // Nested presences clean up first and may have left their own ghosts inside this subtree.
  for (const nested of ghost.querySelectorAll('[data-motion-ghost]')) nested.remove();
  for (const attr of [...ghost.attributes]) {
    if (attr.name.startsWith('data-') || attr.name === 'id') ghost.removeAttribute(attr.name);
  }
  for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id');
  ghost.setAttribute('data-motion-ghost', 'true');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.style.pointerEvents = 'none';
}

interface ScrollMark {
  readonly index: number;
  readonly top: number;
  readonly left: number;
}

function collectScroll(root: HTMLElement): ScrollMark[] {
  const marks: ScrollMark[] = [];
  const all = root.querySelectorAll<HTMLElement>('*');
  for (let i = 0; i < all.length; i++) {
    const node = all[i];
    if (node && (node.scrollTop !== 0 || node.scrollLeft !== 0)) {
      marks.push({ index: i, top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return marks;
}

function applyScroll(root: HTMLElement, marks: readonly ScrollMark[]): void {
  if (marks.length === 0) return;
  const all = root.querySelectorAll<HTMLElement>('*');
  for (const mark of marks) {
    const node = all[mark.index];
    if (node) {
      node.scrollTop = mark.top;
      node.scrollLeft = mark.left;
    }
  }
}

/**
 * @primitive createPresence
 * @invariants
 * - Returns a `ref` callback; put it on the root element inside a `<Show>` to get enter/exit motion without
 *   changing how the host mounts (content still unmounts immediately — no stale props, no live native views).
 * - Exit runs on an inert, id-less, `data-*`-less clone left in place for the duration of the animation.
 * - Re-opening while a ghost is still leaving removes it and hands its rect to `enter` (continuous motion).
 * - Skips everything when reduced motion is on or WAAPI is missing (tests).
 * @consumers `SecondaryDrawerHost`, `RightSplitHost`, `BottomDrawerHost`, `GlassPopover`
 */
export function createPresence(options: PresenceOptions): (el: HTMLElement) => void {
  let ghost: HTMLElement | null = null;
  let exitHandle: MotionHandle | undefined;
  let generation = 0;

  const killGhost = (): DOMRect | null => {
    if (!ghost) return null;
    const rect = ghost.isConnected ? ghost.getBoundingClientRect() : null;
    exitHandle?.stop();
    exitHandle = undefined;
    ghost.remove();
    ghost = null;
    return rect;
  };

  interface PendingMount {
    readonly el: HTMLElement;
    readonly entering: boolean;
    readonly didEnter: () => void;
  }

  const hasOwner = getOwner() !== null;
  const [mounted, setMounted] = createSignal<PendingMount | null>(null);
  let fallbackCleanup: (() => void) | undefined;

  const attachElement = (mount: PendingMount): (() => void) => {
    const { el, entering, didEnter } = mount;
    let enterHandle: MotionHandle | undefined;
    let cleanedUp = false;
    generation += 1;
    const attachGeneration = generation;

    const interruptedRect = killGhost();
    if (!entering || !options.enter) {
      didEnter();
    } else {
      enterHandle = canAnimate(el) ? options.enter(el, { interruptedRect }) : undefined;
      if (!enterHandle) didEnter();
      else void enterHandle.finished.then(didEnter);
    }

    // Last painted box: the exit starts from what the user saw, even if siblings already reflowed this update.
    let paintedRect: DOMRect | null = el.isConnected ? el.getBoundingClientRect() : null;
    const resizeObserver =
      options.exit && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (el.isConnected) paintedRect = el.getBoundingClientRect();
          })
        : null;
    resizeObserver?.observe(el);

    const runExitForRemoval = (
      parent: Node,
      prev: Node | null,
      next: Node | null,
      nextAfterRemoved: ReadonlyMap<Node, Node | null>,
      prevBeforeRemoved: ReadonlyMap<Node, Node | null>,
    ): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      resizeObserver?.disconnect();
      removalObserver?.disconnect();
      didEnter();
      if (attachGeneration !== generation) {
        // A newer element already mounted (it killed any ghost itself): no exit for this one.
        enterHandle?.stop();
        return;
      }
      killGhost();
      if (!options.exit || !motionPossible(el) || !parent.isConnected) {
        enterHandle?.stop();
        return;
      }
      const rect = paintedRect ?? el.getBoundingClientRect();
      enterHandle?.stop();
      const scroll = collectScroll(el);
      const clone = el.cloneNode(true) as HTMLElement;
      sanitizeGhost(clone);
      // Siblings removed in the same flush (e.g. the neighbouring column's `<Splitter>`) are already
      // detached, so chain past them through the batch maps to the nearest surviving anchor. Without
      // this, closing the left split column would append its exit ghost after the right column.
      let placed = false;
      const nextVisited = new Set<Node>();
      let cursor: Node | null = next;
      while (
        cursor &&
        cursor.parentNode !== parent &&
        nextAfterRemoved.has(cursor) &&
        !nextVisited.has(cursor)
      ) {
        nextVisited.add(cursor);
        cursor = nextAfterRemoved.get(cursor) ?? null;
      }
      if (cursor?.parentNode === parent) {
        parent.insertBefore(clone, cursor);
        placed = true;
      } else {
        const prevVisited = new Set<Node>();
        cursor = prev;
        while (
          cursor &&
          cursor.parentNode !== parent &&
          prevBeforeRemoved.has(cursor) &&
          !prevVisited.has(cursor)
        ) {
          prevVisited.add(cursor);
          cursor = prevBeforeRemoved.get(cursor) ?? null;
        }
        if (cursor?.parentNode === parent) {
          parent.insertBefore(clone, cursor.nextSibling);
          placed = true;
        } else if (prev === null) {
          parent.insertBefore(clone, parent.firstChild);
          placed = true;
        }
      }
      if (!placed) parent.appendChild(clone);
      ghost = clone;
      applyScroll(clone, scroll);
      const handle = options.exit?.(clone, { rect });
      exitHandle = handle;
      const done = (): void => {
        if (ghost === clone) {
          ghost = null;
          exitHandle = undefined;
        }
        clone.remove();
      };
      if (handle) void handle.finished.then(done);
      else done();
    };

    const parent = el.parentNode;
    const removalObserver =
      options.exit && parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            // Neighbour chains across every node removed in this batch, so a ghost whose immediate
            // sibling unmounted in the same flush can still find its surviving anchor. Multi-node
            // removals chain through `removedNodes`; the ends fall back to the record's siblings.
            const nextAfterRemoved = new Map<Node, Node | null>();
            const prevBeforeRemoved = new Map<Node, Node | null>();
            for (const record of records) {
              for (let i = 0; i < record.removedNodes.length; i++) {
                const removedNode = record.removedNodes[i] as Node;
                nextAfterRemoved.set(removedNode, record.removedNodes[i + 1] ?? record.nextSibling);
                prevBeforeRemoved.set(
                  removedNode,
                  record.removedNodes[i - 1] ?? record.previousSibling,
                );
              }
            }
            for (const record of records) {
              let found = false;
              for (const removed of record.removedNodes) {
                if (removed === el) found = true;
              }
              if (!found) continue;
              runExitForRemoval(
                parent,
                prevBeforeRemoved.has(el)
                  ? (prevBeforeRemoved.get(el) ?? null)
                  : record.previousSibling,
                nextAfterRemoved.has(el) ? (nextAfterRemoved.get(el) ?? null) : record.nextSibling,
                nextAfterRemoved,
                prevBeforeRemoved,
              );
              return;
            }
          })
        : null;
    if (removalObserver && parent) {
      removalObserver.observe(parent, { childList: true });
    }

    const finalize = (): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      resizeObserver?.disconnect();
      removalObserver?.disconnect();
      didEnter();
      enterHandle?.stop();
      killGhost();
    };
    return () => {
      if (cleanedUp) return;
      // Torn down while still in the DOM: usually the owning component is being disposed together with
      // its element (a `<For>` row such as a split column), and the removal lands right after this
      // cleanup. MutationObserver records arrive in a later microtask, so keep listening until then
      // instead of dropping the exit. A newer mount of this presence supersedes it.
      if (removalObserver && el.isConnected && attachGeneration === generation) {
        const mine = generation;
        queueMicrotask(() => {
          if (cleanedUp) return;
          // Still attached to its parent = an ancestor was removed (no record for us) or nothing was.
          if (el.isConnected || el.parentNode !== null || generation !== mine) finalize();
        });
        return;
      }
      finalize();
    };
  };

  if (hasOwner) {
    createEffect(
      () => mounted(),
      (mount) => {
        if (!mount) return undefined;
        return attachElement(mount);
      },
    );
  }

  return (el: HTMLElement) => {
    // Decided synchronously at render time so `willEnter` can hold coordinated UI in the same batch.
    const entering =
      Boolean(options.enter) &&
      (!booting || Boolean(options.appear) || ghost !== null) &&
      motionPossible(el);
    // willEnter/didEnter are strictly paired: exactly one didEnter per willEnter, even if the element is torn
    // down before it ever mounted (rapid toggling), so coordinated holds can't leak.
    let enterPending = entering;
    const didEnter = (): void => {
      if (!enterPending) return;
      enterPending = false;
      options.didEnter?.(el);
    };
    if (entering) options.willEnter?.(el);
    const mount: PendingMount = { el, entering, didEnter };
    if (hasOwner) {
      setMounted(mount);
      return;
    }
    fallbackCleanup?.();
    fallbackCleanup = undefined;
    queueMicrotask(() => {
      if (el.isConnected) {
        fallbackCleanup = attachElement(mount);
      } else {
        didEnter();
      }
    });
  };
}

type Axis = 'width' | 'height';
type Anchor = 'start' | 'end';

/** Which edge of its parent `el` hugs along `axis` (a right/bottom panel anchors at `end`). */
export function edgeAnchor(el: HTMLElement, axis: Axis): Anchor {
  const parent = el.parentElement;
  if (!parent) return 'start';
  const r = el.getBoundingClientRect();
  const p = parent.getBoundingClientRect();
  const [start, end, pStart, pEnd] =
    axis === 'width' ? [r.left, r.right, p.left, p.right] : [r.top, r.bottom, p.top, p.bottom];
  return Math.abs(pEnd - end) < Math.abs(start - pStart) ? 'end' : 'start';
}

/**
 * Anchor that makes a docked panel *slide*: content rides the moving (inner) edge and is clipped at the
 * docked edge, so a right pane slides in from the right as one piece instead of being wiped open.
 */
export function slideAnchor(el: HTMLElement, axis: Axis): Anchor {
  return edgeAnchor(el, axis) === 'end' ? 'start' : 'end';
}

function resolveSlideAnchor(el: HTMLElement, axis: Axis, edge?: Anchor): Anchor {
  if (edge) return edge === 'end' ? 'start' : 'end';
  return slideAnchor(el, axis);
}

/**
 * Pins `el`'s children at their current size along `axis` and anchors them to `anchor`, so while `el`
 * grows/shrinks its content stays rigid (no reflow) and is clipped on the other side. Returns a function
 * that restores every touched inline style.
 */
export function anchorContent(el: HTMLElement, axis: Axis, anchor: Anchor): () => void {
  const saved: [HTMLElement, string, string][] = [];
  const set = (node: HTMLElement, prop: string, value: string): void => {
    saved.push([node, prop, node.style.getPropertyValue(prop)]);
    node.style.setProperty(prop, value);
  };
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const isFlex = style?.display.includes('flex') ?? false;
  const column = style?.flexDirection.startsWith('column') ?? false;
  const mainIsAxis = isFlex && (column ? axis === 'height' : axis === 'width');
  for (const child of el.children) {
    if (!(child instanceof HTMLElement) || child.hasAttribute('data-motion-ghost')) continue;
    const size = child.getBoundingClientRect()[axis];
    if (mainIsAxis) set(child, 'flex', `0 0 ${size}px`);
    else set(child, axis, `${size}px`);
    set(child, axis === 'width' ? 'min-width' : 'min-height', `${size}px`);
  }
  set(el, 'overflow', 'hidden');
  if (anchor === 'end' && isFlex) {
    set(el, mainIsAxis ? 'justify-content' : 'align-items', 'flex-end');
  }
  return () => {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [node, prop, prev] = saved[i] as [HTMLElement, string, string];
      if (prev) node.style.setProperty(prop, prev);
      else node.style.removeProperty(prop);
    }
  };
}

interface StyleLease {
  count: number;
  readonly originals: Map<string, string>;
}

const styleLeases = new WeakMap<HTMLElement, StyleLease>();

/**
 * Sets inline styles on `node` on behalf of one animation. Overlapping animations (an exit interrupted by a
 * re-open, spammed toggles) share the element: the first lease captures the original values, every lease may
 * overwrite the current ones, and only the *last* release restores the originals. Without this an interrupted
 * animation's late cleanup "restores" a neighbour to its pre-animation state underneath a running one.
 */
export function leaseStyles(
  node: HTMLElement,
  values: Readonly<Record<string, string>>,
): () => void {
  let lease = styleLeases.get(node);
  if (!lease) {
    lease = { count: 0, originals: new Map() };
    styleLeases.set(node, lease);
  }
  const owned = lease;
  owned.count += 1;
  for (const [prop, value] of Object.entries(values)) {
    if (!owned.originals.has(prop)) owned.originals.set(prop, node.style.getPropertyValue(prop));
    node.style.setProperty(prop, value);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owned.count -= 1;
    if (owned.count > 0) return;
    for (const [prop, original] of owned.originals) {
      if (original) node.style.setProperty(prop, original);
      else node.style.removeProperty(prop);
    }
    styleLeases.delete(node);
  };
}

/**
 * While `el` is pinned to an explicit size, its growing siblings must absorb all remaining space. Flexbox
 * only hands out `sum(flex-grow)` of the free space when that sum is < 1 (e.g. chat `flex-grow: 0.5` beside
 * a pinned pane leaves half the row empty), so scale sibling grow factors up to sum to 1, keeping ratios.
 * Returns a release function (leased: safe under overlapping animations).
 */
export function fillSiblingGrow(el: HTMLElement): () => void {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return () => {};
  const growers: [HTMLElement, number][] = [];
  let total = 0;
  for (const child of parent.children) {
    if (
      child === el ||
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-motion-ghost')
    ) {
      continue;
    }
    const grow = Number.parseFloat(getComputedStyle(child).flexGrow) || 0;
    if (grow > 0) {
      growers.push([child, grow]);
      total += grow;
    }
  }
  if (total <= 0 || total >= 1) return () => {};
  const releases = growers.map(([node, grow]) =>
    leaseStyles(node, { 'flex-grow': String(grow / total) }),
  );
  return () => {
    for (const release of releases) release();
  };
}

/** The single growing sibling of `el` (`flex-grow > 0`), falling back to a single `LAYOUT_GROWER_ATTR` marker. */
function singleGrowingSibling(el: HTMLElement): HTMLElement | undefined {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return undefined;
  const siblings = [...parent.children].filter(
    (child): child is HTMLElement =>
      child !== el && child instanceof HTMLElement && !child.hasAttribute('data-motion-ghost'),
  );
  const growers = siblings.filter(
    (child) => (Number.parseFloat(getComputedStyle(child).flexGrow) || 0) > 0,
  );
  if (growers.length === 1) return growers[0];
  if (growers.length === 0) {
    const marked = siblings.filter((child) => child.hasAttribute(LAYOUT_GROWER_ATTR));
    if (marked.length === 1) return marked[0];
  }
  return undefined;
}

/**
 * Pins `el`'s single growing sibling to exactly the rest of the row (`100% − size − fixed siblings`) while `el`
 * is sized by `sizeExpr`. Unlike {@link fillSiblingGrow} this can't be undone by someone rewriting the sibling's
 * inline `flex-grow` mid-animation (Solid re-applies the chat/split ratio when a pane opens). Falls back to
 * `fillSiblingGrow` when there isn't exactly one grower. Leased: safe under overlapping animations.
 */
export function pinRemainder(el: HTMLElement, sizeExpr: string): () => void {
  const parent = el.parentElement;
  if (!parent) return () => {};
  const grower = singleGrowingSibling(el);
  if (!grower) return fillSiblingGrow(el);
  const fixed = [...parent.children]
    .filter(
      (child): child is HTMLElement =>
        child !== el &&
        child !== grower &&
        child instanceof HTMLElement &&
        !child.hasAttribute('data-motion-ghost'),
    )
    .reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
  const remainder = `max(0px, calc(100% - ${sizeExpr} - ${fixed}px))`;
  return leaseStyles(grower, { 'min-width': remainder, 'max-width': remainder });
}
/** Marks an element whose box clips content mid-animation; native overlays inside must hide if clipped. */
export const MOTION_CLIP_ATTR = 'data-motion-clip';
/**
 * Marks a docked host that just mounted and is still sliding in. Layout springs keyed off its shares
 * (canvas / host / column `flex-grow`) must jump while it is set: the slide owns the motion and measures
 * its target against the final shares.
 */
export const LAYOUT_ENTERING_ATTR = 'data-layout-entering';
/**
 * @primitive LAYOUT_GROWER_ATTR
 * @invariants
 * - Marks a sibling column that owns the flexible remainder of a stage row even while temporarily
 *   pinned to `flex-grow: 0` (e.g. `.ura-main-compact` during expanded split exit), so
 *   `pinRemainder` and reveal companions still locate it without guessing from transient computed
 *   `flex-grow`.
 * @consumers `WorkspaceShell` (`packages/ui/src/primitives/shell/WorkspaceShell.tsx`), `flexPresence`
 */
export const LAYOUT_GROWER_ATTR = 'data-layout-grower';

/** Main axis of `el`'s parent flex container. */
function parentAxis(el: HTMLElement): Axis {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return 'width';
  return getComputedStyle(parent).flexDirection.startsWith('column') ? 'height' : 'width';
}

/** Shared-variable reveal: see {@link FlexPresenceOptions.reveal}. */
export interface RevealVarOptions {
  /** Non-inherited registered `<length>` custom property kept in sync on the grower sibling and `syncSelector` target. */
  readonly varName: string;
  /** True from the moment an enter/exit is decided until it settles. */
  readonly onActiveChange?: (active: boolean) => void;
  /** Optional descendant selector inside the stage whose element also receives the non-inherited reveal var. */
  readonly syncSelector?: string;
}

/** Custom duration/easing override for {@link flexPresence} and {@link sizePresence}. */
export interface PresenceTimingOverride {
  readonly duration: number;
  readonly ease?: readonly [number, number, number, number] | string;
}

type ResolvedPresenceTiming = { readonly spring: SpringPresetName } | PresenceTimingOverride;

/**
 * Resolves the timing object shared by a presence host's primary animation and every choreographed
 * `reveal` companion: an explicit `timing` override wins; otherwise defaults to `spring: 'pane'`.
 */
function resolvePresenceTiming(opts: {
  readonly spring?: SpringPresetName;
  readonly timing?: PresenceTimingOverride;
}): ResolvedPresenceTiming {
  if (opts.timing) return opts.timing;
  return { spring: opts.spring ?? 'pane' };
}

/** Options for {@link flexPresence}. */
export interface FlexPresenceOptions {
  /** Inline `flex-grow` Solid owns at rest (re-applied after enter). `undefined` = none (CSS owns it). */
  readonly inlineGrow?: () => number | undefined;
  /** Skip enter/exit (e.g. a column whose parent is itself animating). */
  readonly skip?: (el: HTMLElement) => boolean;
  /** Skip only the enter motion (e.g. a new split column whose flex-grow springs instead). */
  readonly skipEnter?: (el: HTMLElement) => boolean;
  /** Spring preset (default `'pane'`). Ignored when `timing` is provided. */
  readonly spring?: SpringPresetName;
  /** Optional custom duration/easing override forwarded to primary + reveal companions in lockstep. */
  readonly timing?: PresenceTimingOverride;
  /**
   * Drives the panel's size directly via its own `flex-basis` while keeping a non-inherited reveal var in
   * lockstep on the single growing sibling and any `syncSelector` target (e.g. `.ura-inspector-reveal`).
   * The panel renders above its siblings while it moves.
   */
  readonly reveal?: RevealVarOptions;
  /**
   * Keep the element mounted and toggle enter/exit motion from `active()` instead of DOM mount/unmount
   * (`createPresence`), so keep-alive hosts keep their children mounted while collapsed.
   */
  readonly active?: () => boolean;
  /** With `active`: fade opacity instead of animating flex size (overlay mode). Evaluated dynamically when a function. */
  readonly fade?: boolean | (() => boolean);
  /** With `active`: called with `true` when the element rests collapsed/hidden, `false` when shown or animating. */
  readonly onRestChange?: (resting: boolean) => void;
  /** Explicit docked edge along the parent axis so content anchoring never guesses from transient `0x0` rects. */
  readonly edge?: Anchor;
  /** With `active`: called with `true` while an enter slide is actively animating, `false` when settled/interrupted. */
  readonly onEnterChange?: (entering: boolean) => void;
  /** With `active`: when this flips true while an enter slide is running, cancel the enter and hand control to the caller. */
  readonly interruptEnter?: () => boolean;
}

export const PANE_OPEN_DURATION_MS = 525;
export const PANE_CLOSE_DURATION_MS = 325;
export const PANE_OPEN_EASE = [0.08, 0.96, 0.22, 1] as const;
export const PANE_CLOSE_EASE = [0.83, 0, 0.17, 1] as const;

/**
 * @primitive createDeferredAfterLayoutMotion
 * @invariants
 * - Defers heavy pane-body hydration until `LAYOUT_MOTION_END_EVENT` + 1 `requestAnimationFrame` so the final
 *   slide frame paints before heavy JS initializes.
 * - Cancels pending listener, rAF, and fallback timer immediately in `onCleanup` if closed mid-slide.
 * - Resolves synchronously when instant motion is active, WAAPI is absent (unit tests), or `layoutMotionCount() === 0`.
 * @consumers `<PaneContainer />`, `<BottomDrawerHost />`
 */
export function createDeferredAfterLayoutMotion(fallbackMs = PANE_OPEN_DURATION_MS + 60): {
  readonly ready: () => boolean;
  readonly wasDeferred: () => boolean;
} {
  const canDefer =
    !isInstantMotion() &&
    typeof document !== 'undefined' &&
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.animate === 'function';
  if (!canDefer) {
    return { ready: () => true, wasDeferred: () => false };
  }
  const [ready, setReady] = createSignal(false);
  const [wasDeferred, setWasDeferred] = createSignal(false);
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rafId: number | undefined;
  let listener: (() => void) | undefined;

  const clearPending = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    if (listener && typeof document !== 'undefined') {
      document.removeEventListener(LAYOUT_MOTION_END_EVENT, listener);
      listener = undefined;
    }
  };

  const finishImmediate = (): void => {
    if (disposed) return;
    clearPending();
    setReady(true);
  };

  const finishAfterPaint = (): void => {
    if (disposed) return;
    clearPending();
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        if (!disposed) setReady(true);
      });
    } else {
      setReady(true);
    }
  };

  createEffect(
    () => undefined,
    () => {
      queueMicrotask(() => {
        if (disposed) return;
        if (layoutMotionCount() === 0) {
          finishImmediate();
          return;
        }
        setWasDeferred(true);
        listener = () => finishAfterPaint();
        document.addEventListener(LAYOUT_MOTION_END_EVENT, listener, { once: true });
        timer = setTimeout(finishAfterPaint, fallbackMs);
      });
    },
  );

  onCleanup(() => {
    disposed = true;
    clearPending();
  });

  return { ready, wasDeferred };
}

/**
 * Coordinates one primary motion handle with a mutable list of companion handles (including late-mounted
 * companions pushed in a microtask). Runs `cleanup(true)` only when the primary handle finishes naturally
 * and `cleanup(false)` synchronously on `stop()`.
 */
function createManagedHandle(
  primary: MotionHandle,
  companions: MotionHandle[],
  cleanup: (completed: boolean) => void,
): MotionHandle {
  let cleaned = false;
  let stopped = false;
  const runCleanup = (completed: boolean): void => {
    if (cleaned) return;
    cleaned = true;
    cleanup(completed);
  };
  const finished = (async () => {
    await primary.finished;
    if (stopped) return;
    let idx = 0;
    while (idx < companions.length) {
      const batch = companions.slice(idx);
      idx = companions.length;
      await Promise.all(batch.map((handle) => handle.finished));
      if (stopped) return;
    }
  })();
  void finished.then(() => {
    runCleanup(!stopped && primary.completed());
  });
  return {
    finished,
    stop() {
      if (stopped) return;
      stopped = true;
      primary.stop();
      for (const companion of companions) companion.stop();
      // Commit cleanup synchronously so an interruption can start the next animation on the same element.
      runCleanup(false);
    },
    completed: () => !stopped && primary.completed(),
  };
}

/**
 * @primitive flexPresence
 * @invariants
 * - Animates `flex-basis` directly on the panel using `spring: 'pane'` by default (or an explicit `timing`
 *   override) forwarded in lockstep to the single growing sibling (matched by computed `flex-grow > 0` or
 *   `LAYOUT_GROWER_ATTR` fallback when temporarily compact) and any mounted `syncSelector` target
 *   (`.ura-inspector-reveal`, watched with a stage `MutationObserver` when it mounts in response to
 *   `onActiveChange(true)`, disconnected on attach or in cleanup so narrow stages never leak it).
 * - Uses explicit `edge` (`'start' | 'end'`) when provided so content anchoring never drifts from transient
 *   `0x0` or shifted bounding rects; falls back to `slideAnchor` otherwise.
 * - Cancels competing `flexGrow`/`flexBasis`/`flex` WAAPI tracks via `stopMotionProps` before starting any
 *   enter/exit slide so share-change springs never override the slide or write stale `flex-grow` on settle.
 * - In `active` keep-alive mode, never uses `display: none`: parks at rest with `flex: 0 0 0px`,
 *   `visibility: hidden`, `overflow: hidden`, `pointer-events: none`, `inert`, and `aria-hidden="true"`,
 *   only applying resting styles on natural `primary.completed()` finish (never on `stop()` cancellation).
 * - Evaluates `fade` dynamically so breakpoint switches (`overlay` <-> `docked`) while mounted never leave
 *   the wrong presence handler attached.
 * - Sets `LAYOUT_ENTERING_ATTR` synchronously in `enterActive` before layout work and clears it on settle/stop;
 *   captures live geometry before `stopActive()` so mid-flight spam reversals never jump from `0px`, and does
 *   not clamp `liveSize` to `target` on mid-close reopen (skipping `anchorContent` when `from > target`).
 * - Releases the reveal hold synchronously via `flush()` before clearing `--ura-right-pane-reveal` on natural
 *   enter completion so covered edge content unmounts before its width var clears; interrupted holds stay
 *   microtask-deferred to avoid mount/unmount churn during rapid toggles.
 * - Supports `onEnterChange` (so hosts keep `flex-grow: 0` while entering) and `interruptEnter` (cancels an
 *   in-flight enter when another layout transition such as split-focus expansion takes over).
 * - In `active` mode an exit that starts from rest slides out from a remembered open size, never from a fresh
 *   read: Solid has already re-applied the collapsed-state styles by then, and the forced layout would hand
 *   `runExit` the crushed width to pin content at. The resting size is refreshed only while layout is idle (a
 *   `ResizeObserver`, the enter settle, `first && booting` / `skipEnter`, and `LAYOUT_MOTION_END_EVENT`: the
 *   browser reports the settled size in the frame a motion ends, before `finished` drops the motion count, so
 *   the observer alone never accepts it). While a foreign layout motion is still running (e.g. the host's
 *   share spring) that resting size is stale, so the exit starts from the latest observed size instead, at most
 *   one frame old. An exit that interrupts an in-flight enter still starts from the live geometry captured
 *   before `stopActive()`.
 * - `runExit` pins the full start size on the node before `anchorContent` measures, so children are pinned at
 *   their pre-close width.
 * @consumers `RightSplitHost`, `PaneContainer`
 */
export function flexPresence(opts: FlexPresenceOptions): (el: HTMLElement) => void {
  const reveal = opts.reveal;
  const resolvedTiming = resolvePresenceTiming(opts);
  const isFade = (): boolean =>
    typeof opts.fade === 'function' ? opts.fade() : Boolean(opts.fade);
  let lastTarget = 0;
  let enterInFlight = 0;
  let activeCount = 0;
  let notified = false;
  let scheduled = false;
  const heldEnters = new WeakSet<HTMLElement>();
  const hold = (delta: 1 | -1, sync = false): void => {
    activeCount = Math.max(0, activeCount + delta);
    if (sync && delta === 1 && !notified) {
      notified = true;
      reveal?.onActiveChange?.(true);
      return;
    }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const active = activeCount > 0;
      if (active === notified) return;
      notified = active;
      reveal?.onActiveChange?.(active);
    });
  };
  const releaseHoldSync = (): void => {
    activeCount = Math.max(0, activeCount - 1);
    if (activeCount === 0 && notified) {
      notified = false;
      reveal?.onActiveChange?.(false);
      flush();
    }
  };
  const restoreGrow = (node: HTMLElement): void => {
    const value = opts.inlineGrow?.();
    if (value === undefined) node.style.removeProperty('flex-grow');
    else node.style.flexGrow = String(value);
  };
  const lift = (node: HTMLElement): void => {
    node.style.position = 'relative';
    node.style.zIndex = '2';
  };
  const parkFlex = (node: HTMLElement, fadeMode: boolean): void => {
    node.style.flex = '0 0 0px';
    if (fadeMode) node.style.opacity = '0';
    node.style.visibility = 'hidden';
    node.style.overflow = 'hidden';
    node.style.pointerEvents = 'none';
    node.setAttribute('inert', '');
    node.setAttribute('aria-hidden', 'true');
  };
  const unparkFlex = (node: HTMLElement): void => {
    node.style.removeProperty('visibility');
    node.style.removeProperty('overflow');
    node.style.removeProperty('pointer-events');
    node.style.removeProperty('flex');
    node.removeAttribute('inert');
    node.removeAttribute('aria-hidden');
  };

  const animateRevealCompanions = (
    panel: HTMLElement,
    from: number,
    to: number,
  ): { readonly handles: MotionHandle[]; readonly cleanup: () => void } => {
    if (!reveal) return { handles: [], cleanup: () => {} };
    const stage = panel.parentElement;
    if (!stage) return { handles: [], cleanup: () => {} };
    const targets: HTMLElement[] = [];
    const handles: MotionHandle[] = [];
    let cancelled = false;
    let syncObserver: MutationObserver | null = null;

    const attachTarget = (target: HTMLElement): void => {
      targets.push(target);
      target.style.setProperty(reveal.varName, `${from}px`);
      handles.push(
        motionAnimate(
          target,
          { [reveal.varName]: [`${from}px`, `${to}px`] },
          {
            ...resolvedTiming,
            layout: true,
            settle: (node) => node.style.setProperty(reveal.varName, `${to}px`),
          },
        ),
      );
    };

    const grower = singleGrowingSibling(panel);
    if (grower) attachTarget(grower);
    if (reveal.syncSelector) {
      const syncSelector = reveal.syncSelector;
      const sync = stage.querySelector<HTMLElement>(syncSelector);
      if (sync) {
        attachTarget(sync);
      } else if (typeof MutationObserver !== 'undefined') {
        // The sync target (Inspector) mounts in reaction to `onActiveChange`, possibly after this
        // search. Watch the stage and attach in the same microtask checkpoint it appears — before
        // first paint — then stop watching. `cleanup()` always disconnects it, so stages where the
        // target never mounts (narrow windows) and mid-flight interruptions never leak observers.
        syncObserver = new MutationObserver(() => {
          if (cancelled) return;
          const mountedSync = stage.querySelector<HTMLElement>(syncSelector);
          if (mountedSync && !targets.includes(mountedSync)) {
            attachTarget(mountedSync);
            syncObserver?.disconnect();
            syncObserver = null;
          }
        });
        syncObserver.observe(stage, { childList: true, subtree: true });
      }
    }
    return {
      handles,
      cleanup: () => {
        cancelled = true;
        syncObserver?.disconnect();
        syncObserver = null;
        for (const target of targets) target.style.removeProperty(reveal.varName);
      },
    };
  };

  const runEnter = (
    el: HTMLElement,
    from: number,
    target: number,
    onFinish?: (completed: boolean) => void,
    onBeforeCompanionCleanup?: (completed: boolean) => void,
  ): MotionHandle => {
    const axis = parentAxis(el);
    stopMotionProps(el, ['flexGrow', 'flexBasis', 'flex']);
    el.style.flex = `0 0 ${target}px`;
    const unpin =
      from <= target ? anchorContent(el, axis, resolveSlideAnchor(el, axis, opts.edge)) : () => {};
    const unfill = reveal ? pinRemainder(el, `var(${reveal.varName})`) : fillSiblingGrow(el);
    el.style.flex = `0 0 ${from}px`;
    if (reveal) lift(el);
    el.setAttribute(MOTION_CLIP_ATTR, 'true');
    const companions = animateRevealCompanions(el, from, target);
    const primary = motionAnimate(
      el,
      { flexBasis: [`${from}px`, `${target}px`] },
      { ...resolvedTiming, layout: true, settle: 'keep' },
    );
    enterInFlight += 1;
    return createManagedHandle(primary, companions.handles, (completed) => {
      enterInFlight = Math.max(0, enterInFlight - 1);
      onBeforeCompanionCleanup?.(completed);
      unpin();
      unfill();
      companions.cleanup();
      el.removeAttribute(MOTION_CLIP_ATTR);
      el.style.removeProperty('flex');
      el.style.removeProperty('position');
      el.style.removeProperty('z-index');
      restoreGrow(el);
      onFinish?.(completed);
    });
  };

  const runExit = (
    node: HTMLElement,
    size: number,
    live: boolean,
    onFinish?: (completed: boolean) => void,
  ): MotionHandle => {
    const axis = parentAxis(node);
    const minProp = axis === 'width' ? 'min-width' : 'min-height';
    stopMotionProps(node, ['flexGrow', 'flexBasis', 'flex']);
    // Pin the start size before `anchorContent` measures: children must be pinned at the full pre-close width.
    node.style.flex = `0 0 ${size}px`;
    node.style.setProperty(minProp, '0px');
    const unpin = anchorContent(node, axis, resolveSlideAnchor(node, axis, opts.edge));
    const unfill = reveal ? pinRemainder(node, `var(${reveal.varName})`) : fillSiblingGrow(node);
    node.style.setProperty(minProp, '0px');
    if (reveal) lift(node);
    if (live) node.setAttribute(MOTION_CLIP_ATTR, 'true');
    const companions = animateRevealCompanions(node, size, 0);
    const primary = motionAnimate(
      node,
      { flexBasis: [`${size}px`, '0px'] },
      { ...resolvedTiming, layout: true, settle: 'keep' },
    );
    return createManagedHandle(primary, companions.handles, (completed) => {
      unpin();
      unfill();
      companions.cleanup();
      if (live) {
        node.removeAttribute(MOTION_CLIP_ATTR);
        node.style.removeProperty('position');
        node.style.removeProperty('z-index');
        node.style.removeProperty(minProp);
        if (completed) {
          parkFlex(node, false);
        }
      }
      onFinish?.(completed);
    });
  };

  if (opts.active) {
    const active = opts.active;
    const [element, setElement] = createSignal<HTMLElement>();
    let lastActive: boolean | undefined;
    let activeHandle: MotionHandle | undefined;
    let activeKind: 'enter' | 'exit' | null = null;
    let resting = false;
    let lastKnownTarget = 0;
    // Last resting size while open. An exit that starts from rest slides out from here rather than from a fresh
    // read: by the time `exitActive` runs, Solid has already re-applied the collapsed-state styles (e.g. a
    // smaller `flex-grow`), so measuring would force a layout at that crushed width and pin the content to it.
    let lastOpenSize = 0;
    // Latest size the browser reported at all (at most one frame old). A foreign layout motion, e.g. the
    // host's share spring, can still be running when an exit starts, and `lastOpenSize` only refreshes once
    // every layout motion has ended.
    let lastSeenSize = 0;
    const measure = (el: HTMLElement, axis: Axis): number =>
      Math.max(0, el.getBoundingClientRect()[axis]);
    // Only valid once layout is idle: a mid-motion read describes a transient size.
    const recordOpenSize = (el: HTMLElement, axis: Axis): void => {
      const size = measure(el, axis);
      lastSeenSize = size;
      if (size > 0.5) lastOpenSize = size;
    };
    let stopping = false;
    const recordIfIdle = (): void => {
      const el = element();
      if (
        !el ||
        !active() ||
        resting ||
        stopping ||
        activeHandle ||
        layoutMotionCount() > 0 ||
        isViewportFrozen()
      )
        return;
      recordOpenSize(el, parentAxis(el));
    };
    let observed: HTMLElement | undefined;
    // Every notification refreshes the seen size, but only an idle one describes a resting size.
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            const el = element();
            if (!el || !active() || resting || isViewportFrozen()) return;
            const size = measure(el, parentAxis(el));
            if (size <= 0.5) return;
            lastSeenSize = size;
            if (!stopping && !activeHandle && layoutMotionCount() === 0) lastOpenSize = size;
          })
        : undefined;
    // The browser reports the settled size in the frame a motion ends, before `finished` drops the motion
    // count, so the observer above never accepts it: refresh once every layout motion has really ended.
    // Settle styles are applied before the event is emitted.
    const onLayoutMotionEnd = (): void => recordIfIdle();
    if (typeof document !== 'undefined') {
      document.addEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
    }

    const stopActive = (): void => {
      const handle = activeHandle;
      activeHandle = undefined;
      activeKind = null;
      if (!handle) return;
      // `stop()` emits the motion-end event before the cleanup restores resting styles: don't record mid-exit.
      stopping = true;
      try {
        handle.stop();
      } finally {
        stopping = false;
      }
    };

    const enterActive = (el: HTMLElement, first: boolean): void => {
      el.setAttribute(LAYOUT_ENTERING_ATTR, 'true');
      const fadeMode = isFade();
      const axis = parentAxis(el);
      const liveOpacity =
        fadeMode && activeHandle ? Number.parseFloat(getComputedStyle(el).opacity) : undefined;
      const liveSize = !fadeMode && activeHandle ? el.getBoundingClientRect()[axis] : undefined;
      stopActive();
      const wasResting = resting;
      resting = false;
      opts.onRestChange?.(false);
      unparkFlex(el);

      if (opts.skip?.(el)) {
        opts.onEnterChange?.(false);
        el.style.removeProperty('opacity');
        if (!fadeMode) restoreGrow(el);
        el.removeAttribute(LAYOUT_ENTERING_ATTR);
        return;
      }

      if (fadeMode) {
        const skipAnimation = first && booting;
        if (skipAnimation) {
          opts.onEnterChange?.(false);
          el.style.removeProperty('opacity');
          el.removeAttribute(LAYOUT_ENTERING_ATTR);
          return;
        }
        const from =
          liveOpacity !== undefined && Number.isFinite(liveOpacity)
            ? liveOpacity
            : first || wasResting
              ? 0
              : 0;
        opts.onEnterChange?.(true);
        const primary = motionAnimate(
          el,
          { opacity: [from, 1] },
          {
            ...resolvedTiming,
            settle: (node) => node.style.removeProperty('opacity'),
          },
        );
        const handle = createManagedHandle(primary, [], (completed) => {
          el.removeAttribute(LAYOUT_ENTERING_ATTR);
          if (activeHandle === handle) {
            activeHandle = undefined;
            activeKind = null;
          }
          if (completed) opts.onEnterChange?.(false);
        });
        activeHandle = handle;
        activeKind = 'enter';
        return;
      }

      el.style.removeProperty('opacity');
      restoreGrow(el);
      const measured = el.getBoundingClientRect()[axis];
      const target = measured > 0.5 ? measured : lastKnownTarget;
      if (target <= 0) {
        opts.onEnterChange?.(false);
        el.removeAttribute(LAYOUT_ENTERING_ATTR);
        return;
      }
      lastKnownTarget = target;
      if (opts.skipEnter?.(el) || (first && booting)) {
        opts.onEnterChange?.(false);
        if (target > 0.5) {
          lastOpenSize = target;
          lastSeenSize = target;
        }
        el.removeAttribute(LAYOUT_ENTERING_ATTR);
        return;
      }
      const from = liveSize !== undefined ? Math.max(liveSize, 0) : 0;
      const shouldHold = Boolean(reveal && canAnimate(el));
      if (shouldHold) hold(1, true);
      opts.onEnterChange?.(true);
      const handle = runEnter(
        el,
        from,
        target,
        (completed) => {
          el.removeAttribute(LAYOUT_ENTERING_ATTR);
          if (activeHandle === handle) {
            activeHandle = undefined;
            activeKind = null;
          }
          if (completed) {
            opts.onEnterChange?.(false);
            recordOpenSize(el, axis);
          }
        },
        shouldHold
          ? (completed) => {
              if (completed) releaseHoldSync();
              else hold(-1);
            }
          : undefined,
      );
      activeHandle = handle;
      activeKind = 'enter';
    };

    const exitActive = (el: HTMLElement): void => {
      const fadeMode = isFade();
      const axis = parentAxis(el);
      const liveOpacity = fadeMode ? Number.parseFloat(getComputedStyle(el).opacity) : undefined;
      // Interrupting an in-flight enter: capture its rendered size before `stopActive()` restores resting styles.
      const liveSize = !fadeMode && activeHandle ? el.getBoundingClientRect()[axis] : undefined;
      stopActive();
      opts.onEnterChange?.(false);
      el.removeAttribute(LAYOUT_ENTERING_ATTR);

      if (opts.skip?.(el)) {
        parkFlex(el, fadeMode);
        resting = true;
        opts.onRestChange?.(true);
        return;
      }

      if (fadeMode) {
        const from =
          liveOpacity !== undefined && Number.isFinite(liveOpacity) && liveOpacity > 0
            ? liveOpacity
            : 1;
        const primary = motionAnimate(
          el,
          { opacity: [from, 0] },
          { ...resolvedTiming, settle: 'keep' },
        );
        const handle = createManagedHandle(primary, [], (completed) => {
          if (activeHandle === handle) {
            activeHandle = undefined;
            activeKind = null;
          }
          if (!completed) return;
          parkFlex(el, true);
          resting = true;
          opts.onRestChange?.(true);
        });
        activeHandle = handle;
        activeKind = 'exit';
        return;
      }

      // From rest, never re-measure unless nothing was ever observed: Solid has already re-applied the
      // collapsed-state styles, and the forced layout would return the crushed width. While a foreign layout
      // motion (e.g. the share spring) is still running the resting size is stale, so start from the latest
      // size the browser reported instead.
      const remembered = layoutMotionCount() > 0 ? lastSeenSize : lastOpenSize;
      // An interrupted enter at its `0px` first frame has `liveSize === 0`: exit from there directly
      // (park below) instead of flashing open to `lastKnownTarget` for one frame before sliding out.
      const size =
        liveSize !== undefined
          ? liveSize
          : remembered > 0.5
            ? remembered
            : el.getBoundingClientRect()[axis];
      if (size <= 0.5) {
        parkFlex(el, false);
        resting = true;
        opts.onRestChange?.(true);
        return;
      }
      // Fire 0 -> 1 synchronously on exit so Solid can mount `.ura-inspector-reveal` before the reveal runs.
      const shouldHold = Boolean(reveal && canAnimate(el));
      if (shouldHold) hold(1, true);
      const handle = runExit(el, size, true, (completed) => {
        if (shouldHold) hold(-1);
        if (activeHandle === handle) {
          activeHandle = undefined;
          activeKind = null;
        }
        if (!completed) return;
        resting = true;
        opts.onRestChange?.(true);
      });
      activeHandle = handle;
      activeKind = 'exit';
    };

    createEffect(
      () => ({ el: element(), active: Boolean(active()) }),
      ({ el, active: nextActive }) => {
        if (!el || lastActive === nextActive) return;
        const first = lastActive === undefined;
        lastActive = nextActive;
        if (first && !nextActive) {
          parkFlex(el, isFade());
          resting = true;
          opts.onRestChange?.(true);
          return;
        }
        if (nextActive) enterActive(el, first);
        else exitActive(el);
      },
    );
    if (opts.interruptEnter) {
      const interruptEnter = opts.interruptEnter;
      createEffect(
        () => Boolean(interruptEnter()),
        (shouldInterrupt) => {
          if (!shouldInterrupt || activeKind !== 'enter') return;
          const el = element();
          stopActive();
          if (el) {
            el.removeAttribute(LAYOUT_ENTERING_ATTR);
            if (!isFade()) restoreGrow(el);
          }
          opts.onEnterChange?.(false);
        },
      );
    }
    onCleanup(() => {
      stopActive();
      resizeObserver?.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
      }
    });
    return (el: HTMLElement) => {
      if (resizeObserver && el !== observed) {
        if (observed) resizeObserver.unobserve(observed);
        observed = el;
        resizeObserver.observe(el);
      }
      setElement(el);
    };
  }

  return createPresence({
    willEnter: (el) => {
      if (!reveal || opts.skip?.(el) || opts.skipEnter?.(el)) return;
      heldEnters.add(el);
      hold(1);
    },
    didEnter: (el) => {
      if (heldEnters.delete(el)) hold(-1);
    },
    enter: (el, { interruptedRect }) => {
      if (opts.skip?.(el) || opts.skipEnter?.(el)) return;
      const axis = parentAxis(el);
      const measured = el.getBoundingClientRect()[axis];
      const target = interruptedRect && lastTarget > 0 ? lastTarget : measured;
      if (target <= 0) return;
      lastTarget = target;
      const from = interruptedRect ? Math.min(interruptedRect[axis], target) : 0;
      return runEnter(el, from, target);
    },
    exit: (ghost, { rect }) => {
      if (opts.skip?.(ghost)) return;
      const axis = parentAxis(ghost);
      const size = rect[axis];
      if (size <= 0) return;
      if (enterInFlight === 0) lastTarget = size;
      if (reveal) hold(1, true);
      return runExit(ghost, size, false, () => {
        if (reveal) hold(-1);
      });
    },
  });
}

/** Number of live (non-ghost) siblings of `el` (inclusive) matching `selector`. */
export function liveSiblingCount(el: HTMLElement, selector: string): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  let count = 0;
  for (const child of parent.children) {
    if (child.matches(selector) && !child.hasAttribute('data-motion-ghost')) count += 1;
  }
  return count;
}

/** Presence preset for floating/overlay surfaces: fade + small slide/scale, no layout change. */
export function fadePresence(
  from: { x?: number; y?: number; scale?: number } = { y: 6, scale: 0.98 },
  spring: SpringPresetName = 'soft',
): (el: HTMLElement) => void {
  const start = `translate(${from.x ?? 0}px, ${from.y ?? 0}px) scale(${from.scale ?? 1})`;
  return createPresence({
    enter: (el) => motionAnimate(el, { opacity: [0, 1], transform: [start, 'none'] }, { spring }),
    exit: (ghost) =>
      motionAnimate(
        ghost,
        { opacity: [1, 0], transform: ['none', start] },
        { spring: 'exit', settle: 'keep' },
      ),
  });
}

/** Options for {@link sizePresence}. */
export interface SizePresenceOptions {
  readonly axis: Axis;
  /** Spring preset (default `'pane'`). Ignored when `timing` is provided. */
  readonly spring?: SpringPresetName;
  /** Optional custom duration/easing override forwarded to primary + reveal companions in lockstep. */
  readonly timing?: PresenceTimingOverride;
  readonly appear?: boolean;
  /** Optional registered `<length>` custom property kept in lockstep with the sliding panel size. */
  readonly reveal?: {
    readonly varName: string;
    readonly target?: (el: HTMLElement) => HTMLElement | null;
  };
  /**
   * Keep the element mounted and toggle enter/exit motion from `active()` instead of DOM mount/unmount
   * (`createPresence`), so keep-alive drawers stay warm while collapsed.
   */
  readonly active?: () => boolean;
  /** With `active`: called with `true` when the element rests collapsed/hidden, `false` when shown or animating. */
  readonly onRestChange?: (resting: boolean) => void;
  /** Explicit docked edge along `axis` so content anchoring never guesses from transient `0x0` rects. */
  readonly edge?: Anchor;
  /** Without `active`: `true` shows or removes the element at once, with no motion and no ghost. */
  readonly skip?: (phase: 'enter' | 'exit') => boolean;
}

/**
 * @primitive sizePresence
 * @invariants
 * - Animates intrinsic CSS size (`width` / `height`) with `spring: 'pane'` by default (or an explicit `timing`
 *   override) forwarded in lockstep to any `reveal` target var (`--ura-sidebar-reveal`).
 * - Pins child content rigid to the moving edge (`anchorContent` + explicit `edge` when provided, or
 *   `slideAnchor` fallback) so neighbouring flex content glides smoothly without text reflow; skips pinning
 *   on mid-close reopen when `from > target`.
 * - In `active` keep-alive mode, never uses `display: none`: parks at `[axis]: 0px`, `min-width/height: 0px`,
 *   `visibility: hidden`, `overflow: hidden`, `pointer-events: none`, `inert`, `aria-hidden="true"` only on
 *   natural `primary.completed()` finish, captures live rendered size before `stop()` for spam-safe reversals
 *   (parking immediately at `liveSize <= 0.5px` instead of flashing to `lastKnownTarget`), and clears inline
 *   `[axis]` + `minProp` on enter settle so CSS drag-resize tracks 1:1.
 * - In `active` mode inside a `display: none` subtree (`el.getClientRects().length === 0`) enter/exit settle
 *   immediately (unpark/park) without WAAPI and without writing the reveal var onto its host.
 * @consumers `SecondaryDrawerHost`, `BottomDrawerHost`, `PaneAside`
 */
export function sizePresence(opts: SizePresenceOptions): (el: HTMLElement) => void {
  const { axis, reveal } = opts;
  const minProp = axis === 'width' ? 'min-width' : 'min-height';
  const resolvedTiming = resolvePresenceTiming(opts);

  if (opts.active) {
    const active = opts.active;
    const [element, setElement] = createSignal<HTMLElement>();
    let lastActive: boolean | undefined;
    let activeHandle: MotionHandle | undefined;
    let lastKnownTarget = 0;

    const stopActive = (): void => {
      const handle = activeHandle;
      activeHandle = undefined;
      handle?.stop();
    };

    const parkSize = (el: HTMLElement): void => {
      el.style.setProperty(axis, '0px');
      el.style.setProperty(minProp, '0px');
      el.style.visibility = 'hidden';
      el.style.overflow = 'hidden';
      el.style.pointerEvents = 'none';
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    };

    const unparkSize = (el: HTMLElement): void => {
      el.style.removeProperty(axis);
      el.style.removeProperty(minProp);
      el.style.removeProperty('visibility');
      el.style.removeProperty('overflow');
      el.style.removeProperty('pointer-events');
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    };

    const enterActive = (el: HTMLElement, first: boolean): void => {
      const liveSize = activeHandle ? el.getBoundingClientRect()[axis] : undefined;
      stopActive();
      opts.onRestChange?.(false);
      unparkSize(el);

      // Inside a `display: none` subtree there is no box to animate (e.g. a drawer slot hidden while
      // the split is focused): settle straight into the unparked end state without WAAPI or writing
      // the reveal var, so the slide plays from the host once the ancestor is shown again.
      if (el.getClientRects().length === 0) return;

      const measured = el.getBoundingClientRect()[axis];
      const target = measured > 0.5 ? measured : lastKnownTarget;
      const revealHost = reveal ? (reveal.target?.(el) ?? el.parentElement) : null;
      if (target <= 0) return;
      lastKnownTarget = target;

      if (first && booting && !opts.appear) {
        if (reveal && revealHost) {
          revealHost.style.setProperty(reveal.varName, `${target}px`);
        }
        return;
      }

      const from = liveSize !== undefined ? Math.max(liveSize, 0) : 0;
      const unpin =
        from <= target
          ? anchorContent(el, axis, resolveSlideAnchor(el, axis, opts.edge))
          : () => {};
      el.setAttribute(MOTION_CLIP_ATTR, 'true');
      el.style.setProperty(minProp, '0px');
      el.style.setProperty(axis, `${from}px`);

      const companions: MotionHandle[] = [];
      if (reveal && revealHost) {
        revealHost.style.setProperty(reveal.varName, `${from}px`);
        companions.push(
          motionAnimate(
            revealHost,
            { [reveal.varName]: [`${from}px`, `${target}px`] },
            {
              ...resolvedTiming,
              settle: (node) => {
                node.style.setProperty(reveal.varName, `${target}px`);
              },
            },
          ),
        );
      }
      const primary = motionAnimate(
        el,
        { [axis]: [from, target] },
        {
          ...resolvedTiming,
          layout: true,
          settle: 'keep',
        },
      );
      const handle = createManagedHandle(primary, companions, (completed) => {
        unpin();
        el.removeAttribute(MOTION_CLIP_ATTR);
        if (activeHandle === handle) activeHandle = undefined;
        if (!completed) return;
        el.style.removeProperty(axis);
        el.style.removeProperty(minProp);
      });
      activeHandle = handle;
    };

    const exitActive = (el: HTMLElement): void => {
      // See `enterActive`: no box inside a `display: none` subtree, so park immediately without
      // WAAPI or writing the reveal var onto its host.
      if (el.getClientRects().length === 0) {
        stopActive();
        parkSize(el);
        opts.onRestChange?.(true);
        return;
      }
      const liveSize = activeHandle ? el.getBoundingClientRect()[axis] : undefined;
      const measured = el.getBoundingClientRect()[axis];
      stopActive();
      const revealHost = reveal ? (reveal.target?.(el) ?? el.parentElement) : null;
      const size = liveSize !== undefined ? liveSize : measured > 0.5 ? measured : lastKnownTarget;
      if (size <= 0.5) {
        parkSize(el);
        if (reveal && revealHost) revealHost.style.setProperty(reveal.varName, '0px');
        opts.onRestChange?.(true);
        return;
      }
      if (lastKnownTarget <= 0) lastKnownTarget = size;
      el.style.setProperty(axis, `${size}px`);
      el.style.setProperty(minProp, '0px');
      const unpin = anchorContent(el, axis, resolveSlideAnchor(el, axis, opts.edge));
      el.setAttribute(MOTION_CLIP_ATTR, 'true');

      const companions: MotionHandle[] = [];
      if (reveal && revealHost) {
        revealHost.style.setProperty(reveal.varName, `${size}px`);
        companions.push(
          motionAnimate(
            revealHost,
            { [reveal.varName]: [`${size}px`, '0px'] },
            {
              ...resolvedTiming,
              settle: (node) => {
                node.style.setProperty(reveal.varName, '0px');
              },
            },
          ),
        );
      }
      const primary = motionAnimate(
        el,
        { [axis]: [size, 0] },
        {
          ...resolvedTiming,
          layout: true,
          settle: 'keep',
        },
      );
      const handle = createManagedHandle(primary, companions, (completed) => {
        unpin();
        el.removeAttribute(MOTION_CLIP_ATTR);
        if (activeHandle === handle) activeHandle = undefined;
        if (!completed) return;
        parkSize(el);
        opts.onRestChange?.(true);
      });
      activeHandle = handle;
    };

    createEffect(
      () => ({ el: element(), active: Boolean(active()) }),
      ({ el, active: nextActive }) => {
        if (!el || lastActive === nextActive) return;
        const first = lastActive === undefined;
        lastActive = nextActive;
        if (first && !nextActive) {
          parkSize(el);
          const revealHost = reveal ? (reveal.target?.(el) ?? el.parentElement) : null;
          if (reveal && revealHost) revealHost.style.setProperty(reveal.varName, '0px');
          opts.onRestChange?.(true);
          return;
        }
        if (nextActive) enterActive(el, first);
        else exitActive(el);
      },
    );
    onCleanup(() => {
      stopActive();
    });
    return (el: HTMLElement) => setElement(el);
  }

  return createPresence({
    appear: opts.appear,
    enter: (el, { interruptedRect }) => {
      const target = el.getBoundingClientRect()[axis];
      if (target <= 0 || opts.skip?.('enter')) return;
      const from = interruptedRect ? Math.min(interruptedRect[axis], target) : 0;
      const unpin = anchorContent(el, axis, resolveSlideAnchor(el, axis, opts.edge));
      el.setAttribute(MOTION_CLIP_ATTR, 'true');
      el.style.setProperty(minProp, '0px');
      const revealHost = reveal ? (reveal.target?.(el) ?? el.parentElement) : null;
      const revealHandle =
        reveal && revealHost
          ? motionAnimate(
              revealHost,
              { [reveal.varName]: [`${from}px`, `${target}px`] },
              {
                ...resolvedTiming,
                settle: (node) => {
                  node.style.setProperty(reveal.varName, `${target}px`);
                },
              },
            )
          : undefined;
      const handle = motionAnimate(
        el,
        { [axis]: [from, target] },
        {
          ...resolvedTiming,
          layout: true,
          settle: (node) => {
            unpin();
            node.removeAttribute(MOTION_CLIP_ATTR);
            node.style.removeProperty(axis);
            node.style.removeProperty(minProp);
          },
        },
      );
      if (!revealHandle) return handle;
      return {
        finished: Promise.all([handle.finished, revealHandle.finished]).then(() => undefined),
        stop: () => {
          handle.stop();
          revealHandle.stop();
        },
        completed: () => handle.completed() && revealHandle.completed(),
      };
    },
    exit: (ghost, { rect }) => {
      const size = rect[axis];
      if (size <= 0 || opts.skip?.('exit')) return;
      ghost.style.flexShrink = '0';
      ghost.style.flexGrow = '0';
      ghost.style.flexBasis = 'auto';
      ghost.style.setProperty(axis, `${size}px`);
      ghost.style.setProperty(minProp, '0px');
      anchorContent(ghost, axis, resolveSlideAnchor(ghost, axis, opts.edge));
      const revealHost = reveal ? (reveal.target?.(ghost) ?? ghost.parentElement) : null;
      const revealHandle =
        reveal && revealHost
          ? motionAnimate(
              revealHost,
              { [reveal.varName]: [`${size}px`, '0px'] },
              {
                ...resolvedTiming,
                settle: (node) => {
                  node.style.setProperty(reveal.varName, '0px');
                },
              },
            )
          : undefined;
      const handle = motionAnimate(
        ghost,
        { [axis]: [size, 0] },
        {
          ...resolvedTiming,
          layout: true,
          settle: 'keep',
        },
      );
      if (!revealHandle) return handle;
      return {
        finished: Promise.all([handle.finished, revealHandle.finished]).then(() => undefined),
        stop: () => {
          handle.stop();
          revealHandle.stop();
        },
        completed: () => handle.completed() && revealHandle.completed(),
      };
    },
  });
}
