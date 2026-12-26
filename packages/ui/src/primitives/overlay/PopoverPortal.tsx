import type { JSX } from '@solidjs/web';
import { Portal } from '@solidjs/web';
import {
  type Accessor,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import {
  animateOriginBloom,
  animateOriginDropdown,
  canAnimate,
  DROPDOWN_UNROLLING_ATTR,
  type MotionHandle,
  motionAnimate,
  type SpringPresetName,
  stopMotion,
} from '../motion';
import {
  isNativeSurfaceSettling,
  MOTION_BLOOM_ATTR,
  notifyOverlayBoundsChanged,
  onNativeSurfaceMoved,
  rectOverlapsNativeSurface,
} from './OverlayBoundsRegistry';

/**
 * Retained open/exit state shared by a bloom consumer and its {@link PopoverPortal}.
 * Create it with {@link createPopoverBloom} and pass it as the portal's `bloom` prop.
 */
export interface PopoverBloom {
  /** Open, or closed with its exit bloom still running. Gate bridge registration and panel refs on this. */
  readonly present: Accessor<boolean>;
  /** Closed with its exit bloom still running (panel is inert, `data-exiting="true"`). */
  readonly exiting: Accessor<boolean>;
}

interface PopoverBloomDriver {
  beginExit(): number;
  finishExit(token: number): void;
}

const BLOOM_DRIVER_KEY = Symbol.for('ura.popoverBloomDriver');

interface PopoverBloomInternal extends PopoverBloom {
  [BLOOM_DRIVER_KEY]?: PopoverBloomDriver;
}

function getBloomDriver(bloom: PopoverBloom | undefined): PopoverBloomDriver | undefined {
  return (bloom as PopoverBloomInternal | undefined)?.[BLOOM_DRIVER_KEY];
}

/**
 * @primitive createPopoverBloom
 * @invariants
 * - `present` turns true with `open` and only turns false when the exit bloom of the latest close finishes;
 *   every toggle bumps a token so a stale exit never disposes a reopened surface.
 * - Pure state: the owning {@link PopoverPortal} runs the motion on its retained panel.
 * - Consumers that opt in must drop the legacy `data-origin-bloom` marker so CSS keyframes never double the
 *   WAAPI bloom.
 * @consumers `<GlassPopover />`; next: `<Menu />`, `<ComposerPopover />`, `<BrowserOverflowMenu />`
 */
export function createPopoverBloom(open: Accessor<boolean>): PopoverBloom {
  const [retained, setRetained] = createSignal(untrack(open));
  let token = 0;
  let initialized = false;
  createRenderEffect(open, (isOpen) => {
    if (!initialized) {
      initialized = true;
      return;
    }
    token += 1;
    if (isOpen) setRetained(true);
  });
  const present = (): boolean => open() || retained();
  const bloom: PopoverBloomInternal = { present, exiting: () => retained() && !open() };
  bloom[BLOOM_DRIVER_KEY] = {
    beginExit: () => token,
    finishExit: (exitToken) => {
      if (exitToken === token && !untrack(open)) setRetained(false);
    },
  };
  return bloom;
}

/** Props for {@link PopoverPortal}. */
export interface PopoverPortalProps {
  readonly open: boolean;
  readonly mount?: Element | ShadowRoot;
  readonly anchorEl?: () => HTMLElement | undefined;
  readonly panelEl?: () => HTMLElement | undefined;
  /**
   * `'down'` / `'up'` flip vertically to the roomier side. `'left'` places the panel beside the
   * anchor's left edge, vertically centred on it, and flips to the anchor's right edge
   * (`data-flipped="true"`) only when the left side cannot fit the panel and the right side is roomier.
   * When neither side fits, a side panel drops below the anchor (or above, when below is cramped).
   * `'right'` mirrors it: beside the anchor's right edge, flipping left when cramped.
   */
  readonly placement?: 'down' | 'up' | 'left' | 'right';
  /**
   * Optional container for side placements. When given, a `'left'` panel sits outside the container's
   * left edge (a `'right'` panel outside its right edge), vertically centred on the anchor, and never
   * flips to the other side: when it does not fit outside the container it drops below the anchor
   * (or above, when below is cramped). Down/up placements ignore it.
   */
  readonly sideBoundaryEl?: () => HTMLElement | undefined;
  readonly align?: 'start' | 'center' | 'end';
  readonly matchAnchorWidth?: boolean;
  /** Optional upper bound on panel width (px), still clamped to the viewport width. */
  readonly maxWidthPx?: number;
  readonly offsetPx?: number;
  /**
   * Opt-in retained origin bloom: the portal stays mounted while `panelEl` blooms out, reversing on the same
   * element when reopened mid-exit. Omitted keeps the immediate mount/unmount behaviour.
   */
  readonly bloom?: PopoverBloom;
  /** Optional spring preset for the open bloom (defaults to `'popover'`). */
  readonly bloomSpring?: SpringPresetName;
  /**
   * How the retained bloom moves: `'scale'` (default) grows the panel from its anchor, `'dropdown'`
   * unrolls it out of the anchor's corner and back ({@link animateOriginDropdown}).
   */
  readonly bloomMotion?: 'scale' | 'dropdown';
  /**
   * Opt-in glide for a surface shared by many anchors (a hover card over list rows): while it stays open,
   * moving to another anchor, or a size change that moves it, slides the panel from where it was drawn
   * to its new spot instead of jumping. Scrolling and window resizes still follow at once.
   */
  readonly glide?: boolean;
  readonly children: JSX.Element;
}

/** Spring the shared hover card glides on between anchors. */
const GLIDE_SPRING: SpringPresetName = 'soft';

/**
 * How far past its resting box a glide of `distance` px may be drawn. The soft spring's own overshoot is well under
 * 1%; 5% plus 2px leaves room for rounding and a mid-glide retarget that starts from a moving spot.
 */
function glideOvershootPx(distance: number): number {
  return Math.ceil(Math.abs(distance) * 0.05) + 2;
}

function parsePx(value: string): number | undefined {
  if (!value) return undefined;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Live offset of a running glide, read from the computed `translate` (`"none"`, `"Xpx"` or `"Xpx Ypx"`). */
function liveGlideOffset(panel: HTMLElement): { x: number; y: number } {
  if (typeof getComputedStyle !== 'function') return { x: 0, y: 0 };
  const raw = getComputedStyle(panel).getPropertyValue('translate').trim();
  if (!raw || raw === 'none') return { x: 0, y: 0 };
  const [x, y] = raw.split(/\s+/).map((part) => parsePx(part) ?? 0);
  return { x: x ?? 0, y: y ?? 0 };
}

/** The glide running on each shared surface, so an immediate placement or a moved native view can end it. */
const runningGlides = new Map<HTMLElement, MotionHandle>();

let stopGlidesOnSurfaceMove: (() => void) | undefined;

/**
 * A native view that appears, moves or shows again during a glide may now sit on the card's path, and its cutout
 * covers only the resting box. So any such change ends every running glide and lands each card at once.
 */
function watchNativeSurfaces(): void {
  if (stopGlidesOnSurfaceMove) return;
  stopGlidesOnSurfaceMove = onNativeSurfaceMoved(() => {
    for (const panel of [...runningGlides.keys()]) stopGlide(panel);
  });
}

/** Ends a running glide and drops its offset, leaving the bloom's own `transform` animation alone. */
function stopGlide(panel: HTMLElement): void {
  const running = runningGlides.get(panel);
  if (!running) return;
  runningGlides.delete(panel);
  running.stop();
  panel.style.removeProperty('translate');
}

/**
 * Repositions `panel` with `reposition`, then animates the CSS `translate` from the old drawn spot to the new
 * one. `translate` composes with the bloom's `transform`, so a glide never cancels an open or close bloom, and
 * an interrupted glide starts from where it was drawn. No motion under reduced or instant motion, when the
 * path crosses a native WebView2 surface, or while a native view is still moving to new bounds: its cutout covers
 * only the resting box, so the card would slide under the native view.
 */
function glideReposition(panel: HTMLElement, reposition: () => void): void {
  const prevLeft = parsePx(panel.style.left);
  const prevTop = parsePx(panel.style.top);
  const live = liveGlideOffset(panel);
  stopGlide(panel);
  reposition();
  const nextLeft = parsePx(panel.style.left);
  const nextTop = parsePx(panel.style.top);
  if (prevLeft === undefined || prevTop === undefined) return;
  if (nextLeft === undefined || nextTop === undefined) return;
  const dx = prevLeft + live.x - nextLeft;
  const dy = prevTop + live.y - nextTop;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  if (!canAnimate(panel)) return;
  // A native view that just moved may still be drawn at its old bounds, which no slot check can see.
  if (isNativeSurfaceSettling()) return;
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  // The spring can overshoot the resting box a little, so the checked path reaches past both ends of the move.
  const padX = glideOvershootPx(dx);
  const padY = glideOvershootPx(dy);
  const envelope = {
    left: Math.min(nextLeft, nextLeft + dx) - padX,
    top: Math.min(nextTop, nextTop + dy) - padY,
    right: Math.max(nextLeft, nextLeft + dx) + width + padX,
    bottom: Math.max(nextTop, nextTop + dy) + height + padY,
  };
  if (rectOverlapsNativeSurface(envelope)) return;
  const handle = motionAnimate(
    panel,
    { translate: [`${Math.round(dx)}px ${Math.round(dy)}px`, '0px 0px'] },
    { spring: GLIDE_SPRING },
  );
  runningGlides.set(panel, handle);
  watchNativeSurfaces();
  void handle.finished.then(() => {
    if (runningGlides.get(panel) === handle) runningGlides.delete(panel);
  });
}

const authoredPointerEvents = new WeakMap<HTMLElement, string>();

function setBloomExiting(panel: HTMLElement, exiting: boolean): void {
  if (exiting) {
    if (!authoredPointerEvents.has(panel)) {
      authoredPointerEvents.set(panel, panel.style.getPropertyValue('pointer-events'));
    }
    panel.setAttribute('inert', '');
    panel.setAttribute('data-exiting', 'true');
    panel.style.setProperty('pointer-events', 'none');
    return;
  }
  if (!authoredPointerEvents.has(panel)) return;
  const authored = authoredPointerEvents.get(panel) ?? '';
  authoredPointerEvents.delete(panel);
  panel.removeAttribute('inert');
  panel.removeAttribute('data-exiting');
  if (authored) panel.style.setProperty('pointer-events', authored);
  else panel.style.removeProperty('pointer-events');
}

const VIEWPORT_MARGIN_PX = 8;
const DEFAULT_OFFSET_PX = 8;

function resolvePortalMount(
  explicitMount: Node | undefined,
  originEl: HTMLElement | undefined,
): Node | undefined {
  if (explicitMount) return explicitMount;
  if (typeof document === 'undefined') return undefined;
  if (originEl?.isConnected) {
    const modalHost = originEl.closest('[data-modal-host="true"]');
    if (modalHost) {
      return modalHost;
    }
    let cursor: HTMLElement | null = originEl;
    while (cursor?.parentElement && cursor.parentElement !== document.body) {
      cursor = cursor.parentElement;
    }
    if (cursor && cursor.parentElement === document.body && cursor.id !== 'root') {
      return cursor;
    }
  }
  return document.body;
}

/**
 * Syncs floating viewport position (`fixed`) for an open portaled surface without altering
 * parent scroll heights, then notifies `OverlayBoundsRegistry` on a post-position rAF.
 */
function syncAnchoredPopoverPosition(
  anchor: HTMLElement | undefined,
  panel: HTMLElement,
  opts: {
    readonly placement: 'down' | 'up' | 'left' | 'right';
    readonly align: 'start' | 'center' | 'end';
    readonly matchAnchorWidth: boolean;
    readonly maxWidthPx?: number;
    readonly offsetPx: number;
    readonly sideBoundary?: HTMLElement;
  },
): void {
  // A dropdown unroll animates the panel's own size: measuring it mid-way would move the panel
  // after its shrinking box. The unroll keeps the spot it started from and lets go when it settles.
  if (panel.getAttribute(DROPDOWN_UNROLLING_ATTR) === 'true') return;
  if (typeof window === 'undefined' || !anchor || !anchor.isConnected || !panel.isConnected) {
    return;
  }
  const anchorRect = anchor.getBoundingClientRect();
  if (anchorRect.width <= 0 && anchorRect.height <= 0) {
    return;
  }

  panel.style.maxHeight = '';
  const viewportMaxW = Math.max(120, Math.floor(window.innerWidth - VIEWPORT_MARGIN_PX * 2));
  const effectiveMaxW =
    opts.maxWidthPx !== undefined
      ? // An explicit cap is honoured as given (a tooltip may ask for 96px); only the viewport bounds it.
        Math.max(0, Math.min(opts.maxWidthPx, viewportMaxW))
      : viewportMaxW;
  panel.style.maxWidth = `${effectiveMaxW}px`;
  if (opts.matchAnchorWidth) {
    panel.style.minWidth = `${Math.round(anchorRect.width)}px`;
  } else {
    panel.style.minWidth = '';
  }

  const panelRect = panel.getBoundingClientRect();
  const panelW = Math.max(panelRect.width, panel.offsetWidth);
  const panelH = Math.max(panelRect.height, panel.offsetHeight);

  // With a side boundary, the side edges are the container's, and the panel stays on the asked side.
  const boundary =
    opts.sideBoundary?.isConnected === true ? opts.sideBoundary.getBoundingClientRect() : undefined;
  const edgeLeft = boundary ? boundary.left : anchorRect.left;
  const edgeRight = boundary ? boundary.right : anchorRect.right;
  const sideSpaceLeft = edgeLeft - opts.offsetPx - VIEWPORT_MARGIN_PX;
  const sideSpaceRight = window.innerWidth - VIEWPORT_MARGIN_PX - (edgeRight + opts.offsetPx);
  // A side panel that fits on neither side drops below the anchor (or above, when below is cramped).
  const sideFits = boundary
    ? opts.placement === 'left'
      ? panelW <= sideSpaceLeft
      : panelW <= sideSpaceRight
    : panelW <= sideSpaceLeft || panelW <= sideSpaceRight;
  if ((opts.placement === 'left' || opts.placement === 'right') && sideFits) {
    const spaceLeft = sideSpaceLeft;
    const spaceRight = sideSpaceRight;
    const placeOnLeft = boundary
      ? opts.placement === 'left'
      : opts.placement === 'left'
        ? panelW <= spaceLeft || spaceLeft >= spaceRight
        : !(panelW <= spaceRight || spaceRight >= spaceLeft);
    const availableH = Math.max(120, Math.floor(window.innerHeight - VIEWPORT_MARGIN_PX * 2));
    if (panelH > availableH) {
      panel.style.maxHeight = `${availableH}px`;
    }
    const clampedH = Math.min(panelH, availableH);
    const anchorCenterY = anchorRect.top + anchorRect.height / 2;
    const top = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(
        Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - VIEWPORT_MARGIN_PX - clampedH),
        anchorCenterY - clampedH / 2,
      ),
    );
    const rawLeft = placeOnLeft ? edgeLeft - opts.offsetPx - panelW : edgeRight + opts.offsetPx;
    const left = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(
        Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - VIEWPORT_MARGIN_PX - panelW),
        rawLeft,
      ),
    );
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const originX = placeOnLeft ? Math.round(panelW) : 0;
    const originY = Math.max(0, Math.min(clampedH, Math.round(anchorCenterY - top)));
    panel.style.transformOrigin = `${originX}px ${originY}px`;
    panel.setAttribute('data-placement', opts.placement);
    panel.setAttribute('data-align', opts.align);
    // `data-flipped="true"` marks a side panel that fell to the other edge for lack of room;
    // `OverlayBoundsRegistry` reads it to pick the matching `center left`/`center right` origin.
    if (placeOnLeft === (opts.placement === 'left')) panel.removeAttribute('data-flipped');
    else panel.setAttribute('data-flipped', 'true');
    return;
  }
  panel.removeAttribute('data-flipped');

  const spaceBelow = window.innerHeight - VIEWPORT_MARGIN_PX - (anchorRect.bottom + opts.offsetPx);
  const spaceAbove = anchorRect.top - opts.offsetPx - VIEWPORT_MARGIN_PX;

  let effectivePlacement: 'down' | 'up' = opts.placement === 'up' ? 'up' : 'down';
  if (effectivePlacement === 'down' && panelH > spaceBelow && spaceAbove > spaceBelow) {
    effectivePlacement = 'up';
  } else if (opts.placement === 'up' && panelH > spaceAbove && spaceBelow > spaceAbove) {
    effectivePlacement = 'down';
  }

  const availableH = Math.max(
    120,
    Math.floor(effectivePlacement === 'down' ? spaceBelow : spaceAbove),
  );
  if (panelH > availableH) {
    panel.style.maxHeight = `${availableH}px`;
  }
  const clampedH = Math.min(panelH, availableH);

  let top =
    effectivePlacement === 'down'
      ? anchorRect.bottom + opts.offsetPx
      : anchorRect.top - opts.offsetPx - clampedH;
  top = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - VIEWPORT_MARGIN_PX - clampedH), top),
  );

  let left =
    opts.align === 'end'
      ? anchorRect.right - panelW
      : opts.align === 'center'
        ? anchorRect.left + (anchorRect.width - panelW) / 2
        : anchorRect.left;
  left = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - VIEWPORT_MARGIN_PX - panelW), left),
  );

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
  const originX = Math.max(
    0,
    Math.min(panelW, Math.round(anchorRect.left + anchorRect.width / 2 - left)),
  );
  const originY = effectivePlacement === 'up' ? Math.round(clampedH) : 0;
  panel.style.transformOrigin = `${originX}px ${originY}px`;
  panel.setAttribute('data-placement', effectivePlacement);
  panel.setAttribute('data-align', opts.align);
}

/**
 * @primitive PopoverPortal
 * @invariants
 * - Mounts floating popover, menu, and listbox surfaces into a zero-reflow fixed portal layer (`position: fixed; inset: 0; pointer-events: none; z-index: 50`) on `document.body` (or the enclosing `[data-modal-host="true"]` when opened inside a modal dialog, or isolated test root under `document.body`) so tall menus never alter parent scroll heights, shift toolbars, or lose pointer events (`pointer-events: auto` on surface).
 * - Positions surfaces in fixed viewport coordinates from `anchorEl`, flips cleanly to avoid clipping, observes size/layout via `ResizeObserver` + post-position `requestAnimationFrame`, re-positions on window `resize`, capture-phase `scroll` and window `focus` (a surface kept open across a window blur re-measures when the window comes back), and reports final rects to `OverlayBoundsRegistry`.
 * - `placement="left"` sits `offsetPx` left of the anchor, vertically centred and viewport-clamped, with its
 *   transform origin on the edge facing the anchor; it flips to the anchor's right (`data-flipped="true"`,
 *   origin on the panel's left edge) only when the left side is too narrow and the right side is roomier.
 *   `data-placement` stays `"left"` either way. `placement="right"` mirrors it (flips to the anchor's left).
 * - `sideBoundaryEl` moves a side panel outside that container's edge (still centred on the anchor) and
 *   turns off the side flip: a panel that cannot fit outside the container drops below or above the anchor.
 *   When neither side fits, a side panel takes the `'down'` path (flipping up when below is cramped).
 * - Opt-in `bloom` ({@link createPopoverBloom}): positions the panel, then runs `animateOriginBloom` from the
 *   inline resting-box origin; on close keeps the portal and panel mounted (inert, `pointer-events: none`,
 *   `data-exiting="true"`) until the latest exit finishes, restoring authored inline `pointer-events` on reopen.
 *   Without `bloom` the surface mounts and unmounts with `open` exactly as before.
 * - Opt-in `glide`: while the surface stays shown, a new anchor (or a size change that moves it) slides the panel
 *   from its drawn spot with a `soft` spring on the CSS `translate`, which composes with the bloom's `transform`;
 *   the first placement, scrolling and window resizes never glide, and reduced/instant motion snaps.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas; grace-handles `0x0` HappyDOM test environments.
 * @consumers `<GlassPopover />`, `<GlassMenu />`, `<Menu />`, `<Select />`, `<BrowserOverflowMenu />`, `<BrowserToolbar />`, `<ComposerPopover />` (`ModelPicker`, `EffortPopover`, `IconPillMenu`); `placement="left"`: `<SubagentInspectorCard />` step tooltips via `<GlassPopover />`
 */
export function PopoverPortal(props: PopoverPortalProps): JSX.Element {
  const [resolvedMount, setResolvedMount] = createSignal<Node>();
  let markerEl: HTMLSpanElement | undefined;

  createEffect(
    () => undefined,
    () => {
      setResolvedMount(resolvePortalMount(props.mount, props.anchorEl?.() ?? markerEl));
    },
  );

  // Hoisted so the lazy memo behind an expression `open` prop is created here, not in an effect.
  const isOpen = createMemo(() => Boolean(props.open));
  // Hoisted so the prop memo is created in the component body, not inside an effect's apply phase.
  const bloomMotion = createMemo(() => props.bloomMotion);
  const glideEnabled = createMemo(() => Boolean(props.glide));
  const shown = (): boolean => isOpen() || (props.bloom?.present() ?? false);

  const markedPanel = createMemo(() => {
    const bloom = props.bloom;
    return getBloomDriver(bloom) && shown() ? props.panelEl?.() : undefined;
  });

  // Native overlay registration can sample the panel before user effects run.
  createRenderEffect(markedPanel, (panel) => {
    if (!panel) return;
    const previous = panel.getAttribute(MOTION_BLOOM_ATTR);
    if (previous === 'true') return;
    panel.setAttribute(MOTION_BLOOM_ATTR, 'true');
    return () => {
      if (panel.getAttribute(MOTION_BLOOM_ATTR) !== 'true') return;
      if (previous === null) panel.removeAttribute(MOTION_BLOOM_ATTR);
      else panel.setAttribute(MOTION_BLOOM_ATTR, previous);
    };
  });

  const mountNode = (): Element | ShadowRoot | undefined => {
    if (!shown()) return undefined;
    if (props.mount) return props.mount;
    const liveOrigin = props.anchorEl?.() ?? markerEl;
    if (liveOrigin?.isConnected) {
      return resolvePortalMount(undefined, liveOrigin) as Element | ShadowRoot;
    }
    return resolvedMount() as Element | ShadowRoot | undefined;
  };

  const positionOpts = createMemo(() => ({
    placement: props.placement ?? 'down',
    align: props.align ?? 'start',
    matchAnchorWidth: Boolean(props.matchAnchorWidth),
    maxWidthPx: props.maxWidthPx,
    offsetPx: props.offsetPx ?? DEFAULT_OFFSET_PX,
    sideBoundary: props.sideBoundaryEl?.(),
  }));

  const syncPosition = (panel: HTMLElement): void => {
    syncAnchoredPopoverPosition(
      untrack(() => props.anchorEl?.()),
      panel,
      untrack(positionOpts),
    );
  };

  // The panel and anchor the last position run placed, so a glide knows when the shared surface moved on.
  let placedPanel: HTMLElement | undefined;
  let placedAnchor: HTMLElement | undefined;

  createEffect(
    () =>
      shown()
        ? { panel: props.panelEl?.(), anchor: props.anchorEl?.(), opts: positionOpts() }
        : null,
    (tracked) => {
      if (!tracked) {
        placedPanel = undefined;
        placedAnchor = undefined;
        return;
      }
      const { panel, anchor } = tracked;
      if (!panel || typeof window === 'undefined') return;

      const glide = untrack(glideEnabled);
      // Only a surface already drawn for another anchor glides; the first placement blooms in place.
      const moved =
        glide && placedPanel === panel && placedAnchor !== undefined && placedAnchor !== anchor;
      placedPanel = panel;
      placedAnchor = anchor;

      let rafId: number | undefined;
      const place = (smooth: boolean): void => {
        if (smooth) {
          glideReposition(panel, () => syncPosition(panel));
        } else {
          // Scroll, resize or a first placement: end any glide so the card sits on its new box.
          stopGlide(panel);
          syncPosition(panel);
        }
      };
      const scheduleNotify = (smooth: boolean): void => {
        if (typeof requestAnimationFrame !== 'function') {
          notifyOverlayBoundsChanged();
          return;
        }
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        rafId = requestAnimationFrame(() => {
          rafId = undefined;
          place(smooth);
          notifyOverlayBoundsChanged();
        });
      };

      const updateNow = (smooth: boolean): void => {
        place(smooth);
        notifyOverlayBoundsChanged();
        scheduleNotify(smooth);
      };

      updateNow(moved);

      // With glide on, new content changing the card's size (and so its centred top) slides too.
      const ro =
        typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => updateNow(glide)) : null;
      ro?.observe(panel);
      if (anchor) {
        ro?.observe(anchor);
      }

      const onViewportChange = (): void => updateNow(false);
      const onScroll = (ev: Event): void => {
        const target = ev.target;
        if (target instanceof Node && panel.contains(target)) {
          return;
        }
        updateNow(false);
      };

      window.addEventListener('resize', onViewportChange);
      // A surface kept open across a window blur (`<GlassPopover dismissOnWindowBlur={false} />`)
      // re-measures its anchor and re-reports its bounds to the native-view bridge on return.
      window.addEventListener('focus', onViewportChange);
      document.addEventListener('scroll', onScroll, { capture: true, passive: true });

      return () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        ro?.disconnect();
        window.removeEventListener('resize', onViewportChange);
        window.removeEventListener('focus', onViewportChange);
        document.removeEventListener('scroll', onScroll, { capture: true });
      };
    },
  );

  let bloomPanel: HTMLElement | undefined;
  let bloomOpen: boolean | undefined;
  // Closing reads the anchor too: it may have moved since the open.
  const runBloom = (panel: HTMLElement, open: boolean) =>
    bloomMotion() === 'dropdown'
      ? animateOriginDropdown(panel, {
          open,
          trigger: props.anchorEl?.(),
          spring: open ? props.bloomSpring : undefined,
        })
      : animateOriginBloom(panel, open ? { open, spring: props.bloomSpring } : { open });
  let pendingBloomObserver: MutationObserver | undefined;

  const cancelPendingBloom = (): void => {
    pendingBloomObserver?.disconnect();
    pendingBloomObserver = undefined;
  };

  createEffect(
    () => {
      const driver = getBloomDriver(props.bloom);
      return driver ? { driver, open: isOpen(), panel: props.panelEl?.() } : null;
    },
    (tracked) => {
      if (!tracked) return;
      const { driver, open, panel } = tracked;
      if (panel !== bloomPanel) {
        cancelPendingBloom();
        bloomPanel = panel;
        bloomOpen = undefined;
      }
      if (!panel || (!open && bloomOpen === undefined)) {
        cancelPendingBloom();
        if (!open) driver.finishExit(driver.beginExit());
        return;
      }
      if (open === bloomOpen) return;
      bloomOpen = open;
      untrack(() => {
        cancelPendingBloom();
        if (open) {
          setBloomExiting(panel, false);
          // Position first: the origin comes from the untransformed resting box the sync writes inline,
          // which stays correct when reversing an exit that left the panel scaled down.
          syncPosition(panel);
          if (!canAnimate(panel)) return;
          // If WebView2 is still capturing Frame 0 (`data-webview-pending="true"`), wait until it
          // reveals the panel so the bloom plays from scale(0.78) instead of popping in mid-flight.
          if (
            panel.getAttribute('data-webview-pending') === 'true' &&
            typeof MutationObserver === 'function'
          ) {
            const obs = new MutationObserver(() => {
              if (panel.getAttribute('data-webview-pending') === 'true') return;
              cancelPendingBloom();
              if (bloomPanel === panel && bloomOpen === true && panel.isConnected) {
                runBloom(panel, true);
              }
            });
            obs.observe(panel, { attributes: true, attributeFilter: ['data-webview-pending'] });
            pendingBloomObserver = obs;
            return;
          }
          runBloom(panel, true);
          return;
        }
        const token = driver.beginExit();
        if (!canAnimate(panel)) {
          driver.finishExit(token);
          return;
        }
        setBloomExiting(panel, true);
        const handle = runBloom(panel, false);
        void handle.finished.then(
          () => driver.finishExit(token),
          () => driver.finishExit(token),
        );
      });
    },
  );

  onCleanup(() => {
    cancelPendingBloom();
    if (bloomPanel) stopMotion(bloomPanel);
  });

  return (
    <>
      <span
        ref={(el) => {
          markerEl = el;
        }}
        class="hidden"
        aria-hidden="true"
      />
      <Show when={mountNode()} keyed>
        {(target) => (
          <Portal mount={target}>
            <div class="ura-popover-portal-layer" data-popover-portal-layer="true">
              {props.children}
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
