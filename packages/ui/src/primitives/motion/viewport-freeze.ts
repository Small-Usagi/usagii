/**
 * Event emitted by the Tauri `"main"` window host when its minimized state transitions.
 * Payload: `{ minimized: boolean }`.
 */
export const WINDOW_MINIMIZED_EVENT = 'ura:window-minimized';

/** Dispatched on `document` when the viewport leaves the frozen/minimized state. */
export const VIEWPORT_RESTORE_EVENT = 'ura:viewportrestore';

/** Root attribute set on `document.documentElement` while the viewport is frozen/minimized. */
export const VIEWPORT_FROZEN_ATTR = 'data-viewport-frozen';

/**
 * Iconic Win32 minimize client rects (e.g. `160x28`) are well below both the detached (`420x320`)
 * and main (`900x600`) desktop window minimums; treat anything smaller on Tauri desktop as collapsed
 * even when `--disable-features=CalculateNativeWinOcclusion` keeps `visibilityState === 'visible'`.
 */
export const MIN_DESKTOP_VIEWPORT_WIDTH_PX = 300;
export const MIN_DESKTOP_VIEWPORT_HEIGHT_PX = 200;

let hostMinimized = false;
let frozen = false;
let domListenersAttached = false;
let restoreCheckInFlight = false;

const freezeListeners = new Set<(nextFrozen: boolean) => void>();
const restoreListeners = new Set<() => void>();

function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isCollapsedViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
  if (window.innerWidth <= 0 || window.innerHeight <= 0) return true;
  if (
    isTauriDesktop() &&
    (window.innerWidth < MIN_DESKTOP_VIEWPORT_WIDTH_PX ||
      window.innerHeight < MIN_DESKTOP_VIEWPORT_HEIGHT_PX)
  ) {
    return true;
  }
  return false;
}

function commitFrozen(next: boolean): void {
  if (next === frozen) return;
  const prev = frozen;
  frozen = next;
  if (typeof document !== 'undefined' && document.documentElement) {
    if (next) document.documentElement.setAttribute(VIEWPORT_FROZEN_ATTR, 'true');
    else document.documentElement.removeAttribute(VIEWPORT_FROZEN_ATTR);
  }
  for (const listener of [...freezeListeners]) {
    listener(next);
  }
  if (prev && !next) {
    for (const listener of [...restoreListeners]) {
      listener();
    }
    if (typeof document !== 'undefined' && typeof CustomEvent !== 'undefined') {
      document.dispatchEvent(new CustomEvent(VIEWPORT_RESTORE_EVENT));
    }
  }
}

function recoverIfNotMinimized(): void {
  if (!hostMinimized || isCollapsedViewport()) return;
  if (!isTauriDesktop()) {
    setHostWindowMinimized(false);
    return;
  }
  if (restoreCheckInFlight) return;
  restoreCheckInFlight = true;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().isMinimized())
    .then((minimized) => {
      if (!minimized) setHostWindowMinimized(false);
    })
    .catch(() => undefined)
    .finally(() => {
      restoreCheckInFlight = false;
    });
}

function ensureDomListeners(): void {
  if (domListenersAttached || typeof window === 'undefined') return;
  domListenersAttached = true;
  window.addEventListener('resize', () => {
    syncViewportFreeze();
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      syncViewportFreeze();
    });
  }
  window.addEventListener('focus', recoverIfNotMinimized, { passive: true });
  window.addEventListener('pointerdown', recoverIfNotMinimized, { passive: true });
  window.addEventListener('keydown', recoverIfNotMinimized, { passive: true });
  syncViewportFreeze();
}

/**
 * @primitive ViewportFreeze
 * @invariants
 * - Leaf module with zero internal or `features/*` imports so `animate.ts`, `presence.ts`,
 *   `WindowControls.tsx`, `inspector-narrow.ts`, and `AppShell.tsx` share one authoritative
 *   minimize/iconic-viewport freeze signal with no import cycles.
 * - Freezes ONLY viewport/layout geometry and WAAPI animations while minimized/hidden/iconic
 *   (including Tauri Windows iconic rects like `160x28` where `CalculateNativeWinOcclusion` is
 *   disabled so `document.visibilityState` stays `'visible'`). Background chat streaming, engine
 *   IPC, terminal PTYs, and subagents keep running live.
 * - `isViewportFrozen()` is a pure, side-effect-free read (safe inside `ResizeObserver` callbacks
 *   and `canAnimate()` with zero re-entrant notifications). Transitions commit and notify strictly
 *   through `syncViewportFreeze()` and host minimize updates; `recoverIfNotMinimized` never
 *   unfreezes on a transient Tauri IPC error.
 * - Sets `data-viewport-frozen="true"` on `document.documentElement` while frozen, notifies
 *   freeze subscribers (letting `animate.ts` hold a paired `trackLayoutMotion()` lease), and
 *   fires restore subscribers + `ura:viewportrestore` on the `frozen -> active` transition.
 * @consumers `animate.ts`, `presence.ts`, `WindowControls.tsx`, `inspector-narrow.ts`, `AppShell.tsx`
 */
export function syncViewportFreeze(): boolean {
  ensureDomListeners();
  const next = hostMinimized || isCollapsedViewport();
  commitFrozen(next);
  return frozen;
}

/** Pure read of whether the viewport is currently minimized, hidden, or at an iconic/collapsed size. */
export function isViewportFrozen(): boolean {
  return hostMinimized || isCollapsedViewport();
}

/** Updates the authoritative host window minimized flag and immediately syncs freeze state. */
export function setHostWindowMinimized(minimized: boolean): void {
  ensureDomListeners();
  hostMinimized = minimized;
  commitFrozen(hostMinimized || isCollapsedViewport());
}

/** Pre-marks the window as minimizing right before invoking Tauri `minimize()`. */
export function markHostWindowMinimizing(): void {
  setHostWindowMinimized(true);
}

/** Subscribes to `frozen` state transitions. Returns an unsubscribe function. */
export function subscribeViewportFreeze(listener: (nextFrozen: boolean) => void): () => void {
  ensureDomListeners();
  freezeListeners.add(listener);
  return () => {
    freezeListeners.delete(listener);
  };
}

/** Subscribes to `frozen -> active` restore transitions. Returns an unsubscribe function. */
export function subscribeViewportRestore(listener: () => void): () => void {
  ensureDomListeners();
  restoreListeners.add(listener);
  return () => {
    restoreListeners.delete(listener);
  };
}

/**
 * Seeds and listens for Tauri `"main"` `ura:window-minimized` events. Safe no-op in plain browser
 * and unit-test environments without `__TAURI_INTERNALS__`.
 */
export function initHostViewportFreeze(): () => void {
  ensureDomListeners();
  if (!isTauriDesktop()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().isMinimized())
    .then((minimized) => {
      if (!disposed) setHostWindowMinimized(Boolean(minimized));
    })
    .catch(() => undefined);

  void import('@tauri-apps/api/event')
    .then(({ listen }) =>
      listen<{ minimized?: boolean }>(WINDOW_MINIMIZED_EVENT, (ev) => {
        if (!disposed) setHostWindowMinimized(Boolean(ev.payload?.minimized));
      }),
    )
    .then((off) => {
      if (disposed) off();
      else unlisten = off;
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Resets module state between unit tests. */
export function resetViewportFreezeForTest(): void {
  hostMinimized = false;
  commitFrozen(false);
}
