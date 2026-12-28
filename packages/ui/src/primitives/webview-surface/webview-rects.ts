import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from '../../lib/sync-signal';

/** Viewport-space CSS pixel rectangle of a visible `<WebView2Surface />`. */
export interface WebViewSurfaceRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

const activeRects = new Map<string, WebViewSurfaceRect>();
const [rectsVersion, setRectsVersion] = createSignal(0, EXTERNAL_STORE_SIGNAL);

function bumpRectsVersion(): void {
  setRectsVersion((value) => (value + 1) % 1_000_000);
}

function normalizeRect(
  rect: DOMRectReadOnly | WebViewSurfaceRect | null,
): WebViewSurfaceRect | null {
  if (!rect) return null;
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return null;
  }
  return {
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
  };
}

function rectsEqual(a: WebViewSurfaceRect | undefined, b: WebViewSurfaceRect): boolean {
  if (!a) return false;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/**
 * Updates or removes a visible `<WebView2Surface />` bounding rect in the live registry.
 * Empty or non-finite rects remove the surface so hidden panes never block Tier 2 routing.
 */
export function setActiveWebViewRect(
  surfaceId: string,
  rect: DOMRectReadOnly | WebViewSurfaceRect | null,
): void {
  const normalized = normalizeRect(rect);
  if (!normalized) {
    if (activeRects.delete(surfaceId)) {
      bumpRectsVersion();
    }
    return;
  }
  const prev = activeRects.get(surfaceId);
  if (rectsEqual(prev, normalized)) return;
  activeRects.set(surfaceId, normalized);
  bumpRectsVersion();
}

/** Removes a `<WebView2Surface />` entry on unmount or hide. */
export function removeActiveWebViewRect(surfaceId: string): void {
  if (activeRects.delete(surfaceId)) {
    bumpRectsVersion();
  }
}

/** Returns a snapshot array of all currently visible `<WebView2Surface />` CSS rects (reactive). */
export function getActiveWebViewRects(): readonly WebViewSurfaceRect[] {
  rectsVersion();
  return Array.from(activeRects.values());
}

/** Returns the current CSS rect for a specific `<WebView2Surface />` id, or `null` if hidden/unmounted. */
export function getActiveWebViewRect(surfaceId: string): WebViewSurfaceRect | null {
  rectsVersion();
  return activeRects.get(surfaceId) ?? null;
}

const measures = new Map<string, () => void>();

/** Registers how to re-measure one surface. Returns its unregister function. */
export function registerActiveWebViewMeasure(surfaceId: string, measure: () => void): () => void {
  measures.set(surfaceId, measure);
  return () => {
    if (measures.get(surfaceId) === measure) measures.delete(surfaceId);
  };
}

/** Re-measures every mounted surface: a slot that only moved fires no resize, so its rect can be old. */
export function refreshActiveWebViewRects(): void {
  for (const measure of [...measures.values()]) measure();
}

/** Clears all registered rects (intended for unit test isolation). */
export function resetActiveWebViewRects(): void {
  measures.clear();
  if (activeRects.size === 0) return;
  activeRects.clear();
  bumpRectsVersion();
}

/**
 * @primitive ActiveWebViewRects
 * @invariants
 * - Domain-free reactive registry tracking every currently visible `<WebView2Surface />` CSS `DOMRect` (at most 2 right panes + detached).
 * - Empty or hidden rects are removed immediately so Tier 2 overlay routing only avoids live native HWNDs.
 * - `refresh()` re-measures every mounted surface; call it from an event handler before routing a menu.
 * - Uses `EXTERNAL_STORE_SIGNAL` for Solid 2.0 compliance; zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `<WebView2Surface />`, `resolveBrowserMenuTier`, `<BrowserOverflowMenu />`, future browser dropdowns
 */
export const ActiveWebViewRects = {
  set: setActiveWebViewRect,
  remove: removeActiveWebViewRect,
  get: getActiveWebViewRect,
  getAll: getActiveWebViewRects,
  registerMeasure: registerActiveWebViewMeasure,
  refresh: refreshActiveWebViewRects,
  reset: resetActiveWebViewRects,
} as const;
