import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';
import { hasVisibleNativeSurface } from '../overlay/OverlayBoundsRegistry';

let generationSeq = 0;
const [activeGeneration, rawSetActiveGeneration] = createSignal<number | null>(
  null,
  EXTERNAL_STORE_SIGNAL,
);
const setActiveGeneration: typeof rawSetActiveGeneration = (next) =>
  syncFlush(() => rawSetActiveGeneration(next));

/**
 * Returns the active monotonic `dragGeneration` token while a pointer drag has frozen visible
 * `<WebView2Surface />` panes, or `null` when idle.
 */
export function activeWebViewDragFreezeGeneration(): number | null {
  return activeGeneration();
}

/** Returns `true` while a pointer drag freeze is active for native WebView2 panes. */
export function isWebViewDragFreezeActive(): boolean {
  return activeGeneration() !== null;
}

/**
 * Begins a monotonic `dragGeneration`-gated 1:1 `CapturePreview` freeze across visible
 * `<WebView2Surface />` instances (no-op when no native WebView2 surface is currently visible,
 * unless `force` is passed for testing).
 *
 * Never registers dynamic per-pointermove rects in `OverlayBoundsRegistry` or punches `SetWindowRgn` holes.
 */
export function beginWebViewDragFreeze(options?: { readonly force?: boolean }): number {
  generationSeq += 1;
  const token = generationSeq;
  if (options?.force || hasVisibleNativeSurface()) {
    setActiveGeneration(token);
  }
  return token;
}

/**
 * Restores native WebView2 rendering once the drag identified by `generation` ends, is cancelled
 * via `Escape`, or loses pointer capture. Stale tokens are ignored so overlapping drags never
 * prematurely unfreeze a newer drag.
 */
export function endWebViewDragFreeze(generation: number): void {
  if (activeGeneration() === generation) {
    setActiveGeneration(null);
  }
}

/** Resets drag-freeze state between unit tests. */
export function resetWebViewDragFreeze(): void {
  generationSeq = 0;
  setActiveGeneration(null);
}

