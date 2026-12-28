import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from '../../lib/sync-signal';

/** Maximum time to wait for `CapturePreview` before parking anyway so overlays never hang. */
export const CAPTURE_TIMEOUT_MS = 300;

/** Number of `requestAnimationFrame` paints required before hiding WebView2 or clearing `<canvas>`. */
export const PRESENT_DRAWS = 2;

/** Discriminated state of {@link SwapStateMachine}. */
export type SwapState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'asked'; readonly gen: number; readonly startedAt: number }
  | { readonly kind: 'drawing'; readonly gen: number; readonly drawsLeft: number }
  | { readonly kind: 'parked'; readonly gen: number }
  | { readonly kind: 'restoring'; readonly gen: number; readonly drawsLeft: number };

/** Host side-effect adapter injected into {@link SwapStateMachine}. */
export interface SwapHostAdapter {
  /** Yields keyboard focus away from the preview WebView2 (`lendKeys`) as soon as parking starts. */
  readonly lendKeys?: () => void;
  /** Requests one 1x lossless `CapturePreview` PNG for `gen`. */
  readonly requestCapture: (gen: number) => void;
  /** Toggles `ICoreWebView2Controller::put_IsVisible(visible)` for `gen`. */
  readonly setNativeVisible: (visible: boolean, gen: number) => void;
  /** Shows or hides the 2D snapshot `<canvas>` (`opacity: 1` vs `0`). */
  readonly setCanvasVisible: (visible: boolean) => void;
  /** Clears the 2D snapshot `<canvas>` buffer after restore finishes. */
  readonly clearCanvas: () => void;
  /** Optional state change observer. */
  readonly onStateChange?: (state: SwapState) => void;
  /**
   * Generation this machine counts from (default `0`). The host rejects older generations per surface, so a
   * machine that may reuse a surface id must start above every generation an earlier one sent.
   */
  readonly firstGeneration?: number;
  /** Injectable clock (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Injectable rAF scheduler (defaults to global `requestAnimationFrame`). */
  readonly scheduleRaf?: (cb: () => void) => number;
  /** Injectable rAF canceler (defaults to global `cancelAnimationFrame`). */
  readonly cancelRaf?: (id: number) => void;
  /** Injectable timer (defaults to global `setTimeout`). */
  readonly setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  /** Injectable timer canceler (defaults to global `clearTimeout`). */
  readonly clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * @primitive SwapStateMachine
 * @invariants
 * - Pure, generation-fenced state machine (`Idle → Asked(300ms) → Drawing(2 rAF) → Parked → Restoring(2 rAF) → Idle`)
 *   for parking a native `WebView2` behind a 1x `CapturePreview` 2D `<canvas>` without flicker.
 * - Reference-counted park reasons (`Set<string>`): `0 → 1` lends keys and requests one capture while keeping
 *   `WebView2` visible; `N → N+1` reuses the active snapshot without duplicate captures; `1 → 0` calls
 *   `put_IsVisible(true)` first and waits `PRESENT_DRAWS` (2) `rAF`s before hiding/clearing `<canvas>`.
 * - Any `CapturePreview` failure or `CAPTURE_TIMEOUT_MS` (300ms) expiry transitions straight to `Parked` and
 *   calls `put_IsVisible(false)` so an overlay is never blocked by a hung renderer.
 * - Stale `gen` completions from rapid open/close spam are discarded safely.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `<WebView2Surface />`, `<ModalHost />`, `<BrowserOverflowMenu />` (Tier 3), `drag-freeze.ts`
 */
export class SwapStateMachine {
  private currentState: SwapState = { kind: 'idle' };
  private gen: number;
  private readonly parkReasons = new Set<string>();
  private captureTimer: ReturnType<typeof setTimeout> | undefined;
  private rafHandle: number | undefined;
  private nativeHidden = false;
  private disposed = false;

  private readonly now: () => number;
  private readonly scheduleRaf: (cb: () => void) => number;
  private readonly cancelRaf: (id: number) => void;
  private readonly setTimer: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;

  constructor(private readonly host: SwapHostAdapter) {
    this.gen = host.firstGeneration ?? 0;
    this.now = host.now ?? (() => Date.now());
    this.scheduleRaf =
      host.scheduleRaf ??
      ((cb) =>
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => cb())
          : (setTimeout(cb, 0) as unknown as number));
    this.cancelRaf =
      host.cancelRaf ??
      ((id) => {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(id);
        } else {
          clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
        }
      });
    this.setTimer = host.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimer = host.clearTimer ?? ((id) => clearTimeout(id));
  }

  get state(): SwapState {
    return this.currentState;
  }

  get generation(): number {
    return this.gen;
  }

  get reasonCount(): number {
    return this.parkReasons.size;
  }

  hasReason(reason: string): boolean {
    return this.parkReasons.has(reason);
  }

  private setState(next: SwapState): void {
    this.currentState = next;
    this.host.onStateChange?.(next);
  }

  private clearPendingAsync(): void {
    if (this.captureTimer !== undefined) {
      this.clearTimer(this.captureTimer);
      this.captureTimer = undefined;
    }
    if (this.rafHandle !== undefined) {
      this.cancelRaf(this.rafHandle);
      this.rafHandle = undefined;
    }
  }

  /** Acquires a park reason (`0 → 1` starts capture; `N → N+1` reuses active snapshot). */
  addParkReason(reason: string): void {
    if (this.disposed || this.parkReasons.has(reason)) return;
    const prevCount = this.parkReasons.size;
    this.parkReasons.add(reason);

    // N -> N+1: already Asked, Drawing, or Parked — never issue a duplicate CapturePreview.
    if (prevCount > 0) return;

    this.beginCapture();
  }

  /**
   * Captures and hides again under the reasons already held, after another native view took this surface's
   * place (a tab switch under an open modal). The view hidden before is no longer this machine's to restore.
   */
  restart(): void {
    if (this.disposed || this.parkReasons.size === 0) return;
    this.nativeHidden = false;
    this.host.setCanvasVisible(false);
    this.beginCapture();
  }

  /** Starts a fresh generation and asks for its one capture. */
  private beginCapture(): void {
    this.clearPendingAsync();
    this.gen += 1;
    const myGen = this.gen;

    // If we were mid-restore, hide canvas while re-capturing fresh live surface.
    if (this.currentState.kind === 'restoring') {
      this.host.setCanvasVisible(false);
    }

    this.setState({ kind: 'asked', gen: myGen, startedAt: this.now() });
    this.host.lendKeys?.();

    this.captureTimer = this.setTimer(() => {
      this.captureTimer = undefined;
      this.onCaptureFailed(myGen);
    }, CAPTURE_TIMEOUT_MS);

    this.host.requestCapture(myGen);
  }

  /** Called once `CapturePreview` PNG has been decoded and drawn to the 2D `<canvas>`. */
  onCaptureReady(gen: number): void {
    if (this.disposed) return;
    if (this.currentState.kind !== 'asked' || this.currentState.gen !== gen) return;

    this.clearPendingAsync();
    this.host.setCanvasVisible(true);
    this.setState({ kind: 'drawing', gen, drawsLeft: PRESENT_DRAWS });
    this.stepDrawing(gen);
  }

  /** Called if `CapturePreview` errors or exceeds `CAPTURE_TIMEOUT_MS` (300ms). */
  onCaptureFailed(gen: number): void {
    if (this.disposed) return;
    if (this.currentState.kind !== 'asked' || this.currentState.gen !== gen) return;

    this.clearPendingAsync();
    this.nativeHidden = true;
    this.setState({ kind: 'parked', gen });
    this.host.setNativeVisible(false, gen);
  }

  /** Releases a park reason (`1 → 0` restores native WebView2 before hiding `<canvas>`). */
  removeParkReason(reason: string): void {
    if (this.disposed || !this.parkReasons.delete(reason)) return;
    if (this.parkReasons.size > 0) return;

    // 1 -> 0: restore.
    this.clearPendingAsync();
    const prevKind = this.currentState.kind;
    this.gen += 1;
    const myGen = this.gen;

    // If we were still in `asked`, WebView2 was never hidden and canvas was never shown.
    if (prevKind === 'asked' && !this.nativeHidden) {
      this.setState({ kind: 'idle' });
      return;
    }

    this.nativeHidden = false;
    this.setState({ kind: 'restoring', gen: myGen, drawsLeft: PRESENT_DRAWS });
    // Restore WebView2 visibility FIRST, then wait 2 rAFs before clearing canvas.
    this.host.setNativeVisible(true, myGen);
    this.stepRestoring(myGen);
  }

  /** Clears all park reasons immediately and restores native visibility (for unmount / beforeunload). */
  clearAllReasons(): void {
    if (this.disposed) return;
    this.clearPendingAsync();
    this.parkReasons.clear();
    this.gen += 1;
    const myGen = this.gen;
    if (this.nativeHidden || this.currentState.kind !== 'idle') {
      this.nativeHidden = false;
      this.host.setNativeVisible(true, myGen);
      this.host.setCanvasVisible(false);
      this.host.clearCanvas();
    }
    this.setState({ kind: 'idle' });
  }

  /** Disposes the machine, restoring native visibility if currently hidden. */
  dispose(): void {
    if (this.disposed) return;
    this.clearAllReasons();
    this.disposed = true;
  }

  private stepDrawing(gen: number): void {
    this.rafHandle = this.scheduleRaf(() => {
      this.rafHandle = undefined;
      if (this.disposed || this.currentState.kind !== 'drawing' || this.currentState.gen !== gen) {
        return;
      }
      const remaining = this.currentState.drawsLeft - 1;
      if (remaining > 0) {
        this.setState({ kind: 'drawing', gen, drawsLeft: remaining });
        this.stepDrawing(gen);
      } else {
        this.nativeHidden = true;
        this.setState({ kind: 'parked', gen });
        this.host.setNativeVisible(false, gen);
      }
    });
  }

  private stepRestoring(gen: number): void {
    this.rafHandle = this.scheduleRaf(() => {
      this.rafHandle = undefined;
      if (
        this.disposed ||
        this.currentState.kind !== 'restoring' ||
        this.currentState.gen !== gen
      ) {
        return;
      }
      const remaining = this.currentState.drawsLeft - 1;
      if (remaining > 0) {
        this.setState({ kind: 'restoring', gen, drawsLeft: remaining });
        this.stepRestoring(gen);
      } else {
        this.host.setCanvasVisible(false);
        this.host.clearCanvas();
        this.setState({ kind: 'idle' });
      }
    });
  }
}

/* ── Reactive per-surface & global park-reason coordinator ─────────────────────────────── */

const surfaceParkReasons = new Map<string, Set<string>>();
const [parkReasonVersion, setParkReasonVersion] = createSignal(0, EXTERNAL_STORE_SIGNAL);

function bumpParkReasonVersion(): void {
  setParkReasonVersion((value) => (value + 1) % 1_000_000);
}

/** Acquires a park reason scoped to one `<WebView2Surface />` (e.g. `"menu:more-options"` in Tier 3). */
export function acquireSurfaceParkReason(surfaceId: string, reason: string): () => void {
  let set = surfaceParkReasons.get(surfaceId);
  if (!set) {
    set = new Set();
    surfaceParkReasons.set(surfaceId, set);
  }
  if (!set.has(reason)) {
    set.add(reason);
    bumpParkReasonVersion();
  }
  return () => releaseSurfaceParkReason(surfaceId, reason);
}

/** Releases a per-surface park reason. */
export function releaseSurfaceParkReason(surfaceId: string, reason: string): void {
  const set = surfaceParkReasons.get(surfaceId);
  if (!set) return;
  if (set.delete(reason)) {
    if (set.size === 0) surfaceParkReasons.delete(surfaceId);
    bumpParkReasonVersion();
  }
}

/** Returns the reactive set of all active park reasons affecting `surfaceId`. */
export function getActiveParkReasonsForSurface(surfaceId: string): ReadonlySet<string> {
  parkReasonVersion();
  return surfaceParkReasons.get(surfaceId) ?? EMPTY_REASON_SET;
}

const EMPTY_REASON_SET: ReadonlySet<string> = new Set();

/** Clears all per-surface park reasons (intended for unit test isolation). */
export function resetSurfaceParkReasons(): void {
  if (surfaceParkReasons.size === 0) return;
  surfaceParkReasons.clear();
  bumpParkReasonVersion();
}
