/**
 * OS monitor scale tracking and edge-aligned physical-pixel bounds helpers for `<WebView2Surface />`.
 * Uses Tauri's `getCurrentWindow().scaleFactor()` + `onScaleChanged()` so main-window page zoom
 * never desynchronizes native child HWND coordinates, falling back to `window.devicePixelRatio || 1`
 * only in non-Tauri runtimes/tests.
 */

export interface EdgeAlignedPhysicalBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function fallbackDeviceScale(): number {
  if (typeof window === 'undefined') return 1;
  const dpr = window.devicePixelRatio || 1;
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

/**
 * Computes edge-aligned physical pixel bounds from a CSS DOMRect and OS monitor scale.
 * Returns `null` for non-finite or empty (`width <= 0 || height <= 0`) rects so hidden/inactive
 * tabs never snap native child HWNDs to `(0, 0)`.
 */
export function computeEdgeAlignedPhysicalBounds(
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  scale: number,
): EdgeAlignedPhysicalBounds | null {
  if (
    !Number.isFinite(rect.left) ||
    !Number.isFinite(rect.top) ||
    !Number.isFinite(rect.right) ||
    !Number.isFinite(rect.bottom) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return null;
  }
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const effectiveScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const x = Math.round(rect.left * effectiveScale);
  const y = Math.round(rect.top * effectiveScale);
  const right = Math.round(rect.right * effectiveScale);
  const bottom = Math.round(rect.bottom * effectiveScale);
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  return { x, y, width, height, scale: effectiveScale };
}

export function physicalBoundsKey(bounds: EdgeAlignedPhysicalBounds): string {
  return `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}:${bounds.scale}`;
}

/**
 * Subscribes to the current Tauri window's OS monitor scale factor (`scaleFactor()` + `onScaleChanged()`).
 * @primitive OS monitor scale subscription. Returns a disposer.
 * @invariants A valid scale event takes precedence over the initial read. No-ops outside Tauri.
 * @consumers `BrowserPreviewPanel` and `WebView2Surface`.
 */
export function subscribeOsScaleFactor(onScale: (scale: number) => void): () => void {
  if (!isTauriRuntime()) {
    return () => undefined;
  }
  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/window')
    .then(async ({ getCurrentWindow }) => {
      if (disposed) return;
      const win = getCurrentWindow();
      let receivedScaleEvent = false;
      const stop = await win
        .onScaleChanged(({ payload }) => {
          const next = payload?.scaleFactor;
          if (!disposed && typeof next === 'number' && Number.isFinite(next) && next > 0) {
            receivedScaleEvent = true;
            onScale(next);
          }
        })
        .catch(() => undefined);
      if (disposed) {
        stop?.();
        return;
      }
      unlisten = stop;
      const initial = await win.scaleFactor().catch(() => null);
      if (
        !disposed &&
        !receivedScaleEvent &&
        typeof initial === 'number' &&
        Number.isFinite(initial) &&
        initial > 0
      ) {
        onScale(initial);
      }
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  };
}
