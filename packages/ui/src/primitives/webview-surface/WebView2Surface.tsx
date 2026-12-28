import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../motion/animate';
import {
  getSurfaceIntersection,
  notifyNativeSurfaceMoved,
  notifyOverlayBoundsChanged,
  type OverlayKind,
  registerSurfaceBounds,
} from '../overlay/OverlayBoundsRegistry';
import {
  type CanvasFramePresenter,
  createCanvasFramePresenter,
  parseCssColorToRgb,
} from './canvas-presenter';
import { isWebViewDragFreezeActive } from './drag-freeze';
import {
  computeEdgeAlignedPhysicalBounds,
  fallbackDeviceScale,
  isTauriRuntime,
  physicalBoundsKey,
  subscribeOsScaleFactor,
} from './scale-factor';
import { getActiveParkReasonsForSurface, type SwapState, SwapStateMachine } from './swap-state';
import { removeActiveWebViewRect, setActiveWebViewRect } from './webview-rects';

function toBlobPart(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) return Uint8Array.from(raw);
  return null;
}

function decodeBase64ToBytes(b64: string): Uint8Array | null {
  if (!b64 || typeof atob !== 'function') return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function decodeImageSource(
  bytes: Uint8Array,
  mime: string,
): Promise<{
  readonly source: ImageBitmap | HTMLImageElement;
  readonly release: () => void;
} | null> {
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blob = new Blob([blobBytes], { type: mime });
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, release: () => bitmap.close() };
    } catch {
      return null;
    }
  }
  if (
    typeof Image === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return await new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => resolve({ source: img, release: () => URL.revokeObjectURL(url) });
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }
  return null;
}

/** Centered device viewport inset inside the outer surface host (in CSS pixels). */
export interface WebView2ViewportInset {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Lifecycle state of the native-to-canvas mirror handoff. */
export type WebView2SurfaceMode = 'native' | 'priming' | 'mirrored' | 'restoring';

/** Tone of the frame a {@link WebView2Surface} draws around the native view. */
export type WebView2SurfaceFrameTone = 'idle' | 'active';

/** Width of that frame in CSS px; the native view's corner radii shrink by it. */
export const WEBVIEW2_SURFACE_FRAME_PX = 2;

/** Optional single-frame refresh pushed when `BrowserAgentService` mutates a parked tab. */
export interface WebView2RefreshedFrame {
  readonly mimeType: 'image/png' | 'image/jpeg';
  readonly data: string;
}

/** Props for {@link WebView2Surface}. */
export interface WebView2SurfaceProps {
  readonly surfaceId: string;
  readonly targetLabel: string | null;
  readonly active: boolean;
  readonly hiddenNative?: boolean;
  readonly viewportInset?: WebView2ViewportInset | null;
  readonly dataNativePreviewSlot?: boolean;
  /**
   * Draws a permanent 2px frame around the native view: blended into the canvas when `idle`, lit in
   * the accent colour when `active`. Set once per surface; only the tone may change.
   */
  readonly frameTone?: WebView2SurfaceFrameTone;
  /** Outer bottom-corner radii (CSS px) of the frame, matching the card it sits in. */
  readonly frameRadii?: { readonly bl: number; readonly br: number };
  /** Single-frame post-action CDP screenshot pushed while parked so dimmed modals stay fresh. */
  readonly refreshedFrame?: WebView2RefreshedFrame | null;
  readonly refSlot?: (el: HTMLDivElement) => void;
  readonly class?: string;
  readonly onRectChange?: (rect: DOMRect) => void;
  readonly onSwapActiveChange?: (swapped: boolean) => void;
  readonly onSurfaceModeChange?: (mode: WebView2SurfaceMode) => void;
  readonly onIntersectionChange?: (state: { active: boolean; mode: OverlayKind | null }) => void;
  readonly onParkedChange?: (parked: boolean) => void;
  readonly children?: JSX.Element;
}

function modeFromSwapState(state: SwapState): WebView2SurfaceMode {
  switch (state.kind) {
    case 'idle':
      return 'native';
    case 'asked':
    case 'drawing':
      return 'priming';
    case 'parked':
      return 'mirrored';
    case 'restoring':
      return 'restoring';
  }
}

/**
 * @primitive WebView2Surface
 * @invariants
 * - Live-resize single-writer surface: keeps the native `WebView2` visible throughout pane drags,
 *   window resizes, and scale changes with zero `SetWindowRgn` popover cutouts and zero continuous
 *   CDP `Page.startScreencast` streams.
 * - Registers its live CSS `DOMRect` in `ActiveWebViewRects` so Tier 2 menus shift outside every
 *   visible native surface without parking.
 * - Tier 3 & `<ModalHost />` handoff uses `SwapStateMachine` (`Idle → Asked(300ms) → Drawing(2 rAF)
 *   → Parked → Restoring(2 rAF)`) over a single 1x `CapturePreview` PNG painted upright on a 2D
 *   `<canvas>` (`alpha: false`), immediately closing `ImageBitmap` in `finally`.
 * - Yields keyboard focus (`preview_focus` → `"main"`) as soon as a park reason is acquired, and
 *   supports single-frame post-action `refreshedFrame` repaints while parked.
 * - Syncs active `--ura-bg-canvas` RGB to `ICoreWebView2Controller2::SetDefaultBackgroundColor`.
 * - Cleans up all park reasons and restores visibility on unmount or `beforeunload`.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<BrowserPreviewPanel />`, `SEP-1865` `ui://` embedded surfaces, embedded plugin WebViews
 */
export function WebView2Surface(props: WebView2SurfaceProps): JSX.Element {
  let slotRef: HTMLDivElement | undefined;
  let canvasRef: HTMLCanvasElement | undefined;
  let presenter: CanvasFramePresenter | null = null;
  let lastRectKey = '';
  let measureRaf: number | undefined;
  let pendingAfterLayout = false;
  let lastBgSync: { target: string | null; r: number; g: number; b: number } | null = null;
  let appliedReasons = new Set<string>();

  const [slotRect, setSlotRect] = createSignal<DOMRect | null>(null);
  const [canvasVisible, setCanvasVisible] = createSignal(false);
  const [swapState, setSwapState] = createSignal<SwapState>({ kind: 'idle' });
  const [osScale, setOsScale] = createSignal<number | null>(null);

  const currentScale = (): number => untrack(osScale) ?? fallbackDeviceScale();

  const surfaceMode = createMemo<WebView2SurfaceMode>(() => modeFromSwapState(swapState()));
  const swapped = createMemo(() => swapState().kind === 'parked');

  const intersection = createMemo(() => {
    if (isWebViewDragFreezeActive()) {
      return {
        active: true,
        mode: 'modal' as const,
        intersectingIds: new Set<string>(['__workspace_drag__']),
        cutouts: [],
      };
    }
    return getSurfaceIntersection(slotRect());
  });

  const desiredParkReasons = createMemo<ReadonlySet<string>>(() => {
    if (!props.active || props.hiddenNative || !props.targetLabel) {
      return new Set<string>();
    }
    const reasons = new Set<string>(getActiveParkReasonsForSurface(props.surfaceId));
    if (isWebViewDragFreezeActive()) {
      reasons.add('workspace-drag');
    }
    const inter = intersection();
    if (inter.active) {
      if (inter.mode === 'modal') {
        reasons.add('modal:overlay');
      } else {
        for (const id of inter.intersectingIds) {
          reasons.add(`popover:${id}`);
        }
      }
    }
    return reasons;
  });

  const readCanvasBgRgb = (): { r: number; g: number; b: number } | null => {
    if (!slotRef || typeof getComputedStyle !== 'function') return null;
    const cs = getComputedStyle(slotRef);
    return (
      parseCssColorToRgb(cs.getPropertyValue('--ura-bg-canvas')) ??
      parseCssColorToRgb(cs.backgroundColor)
    );
  };

  const paintBytes = async (bytes: Uint8Array, mime: string): Promise<boolean> => {
    if (!canvasRef) return false;
    const measured = untrack(slotRect) ?? slotRef?.getBoundingClientRect() ?? null;
    const inset = props.viewportInset;
    const dpr = currentScale();
    const pixelW = Math.max(1, Math.round((inset?.width ?? measured?.width ?? 1) * dpr));
    const pixelH = Math.max(1, Math.round((inset?.height ?? measured?.height ?? 1) * dpr));
    if (!presenter) {
      presenter = createCanvasFramePresenter(canvasRef);
    }
    if (!presenter) return false;
    const decoded = await decodeImageSource(bytes, mime);
    if (!decoded) return false;
    try {
      return presenter.drawSource(decoded.source, pixelW, pixelH, readCanvasBgRgb());
    } finally {
      decoded.release();
    }
  };

  const swapMachine = new SwapStateMachine({
    lendKeys: () => {
      if (!isTauriRuntime()) return;
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('preview_focus', { target: 'main' }))
        .catch(() => undefined);
    },
    requestCapture: (gen) => {
      const target = props.targetLabel;
      if (!isTauriRuntime() || !target) {
        swapMachine.onCaptureFailed(gen);
        return;
      }
      void import('@tauri-apps/api/core')
        .then(async ({ invoke }) => {
          const raw = await invoke<unknown>('webview2_bridge_capture_frame', {
            targetLabel: target,
          });
          const bytes = toBlobPart(raw);
          if (!bytes || bytes.byteLength === 0) {
            swapMachine.onCaptureFailed(gen);
            return;
          }
          const drawn = await paintBytes(bytes, 'image/png');
          if (drawn) {
            swapMachine.onCaptureReady(gen);
          } else {
            swapMachine.onCaptureFailed(gen);
          }
        })
        .catch(() => {
          swapMachine.onCaptureFailed(gen);
        });
    },
    setNativeVisible: (visible, gen) => {
      const target = props.targetLabel;
      if (!isTauriRuntime() || !target) return;
      void import('@tauri-apps/api/core')
        .then(({ invoke }) =>
          invoke('webview2_bridge_set_visible', {
            surfaceId: props.surfaceId,
            targetLabel: target,
            visible,
            generation: gen,
          }),
        )
        .catch(() => undefined);
    },
    setCanvasVisible: (visible) => {
      setCanvasVisible(visible);
    },
    clearCanvas: () => {
      presenter?.clear();
    },
    onStateChange: (next) => {
      setSwapState(next);
    },
  });

  let lastReportedMode: WebView2SurfaceMode = 'native';
  createEffect(surfaceMode, (mode) => {
    if (mode === lastReportedMode) return;
    lastReportedMode = mode;
    props.onSurfaceModeChange?.(mode);
  });

  createEffect(swapped, (isSwapped) => {
    props.onSwapActiveChange?.(isSwapped);
    props.onParkedChange?.(isSwapped);
  });

  createEffect(intersection, (state) => {
    props.onIntersectionChange?.({ active: state.active, mode: state.mode });
  });

  createEffect(desiredParkReasons, (nextReasons) => {
    for (const reason of nextReasons) {
      if (!appliedReasons.has(reason)) {
        swapMachine.addParkReason(reason);
      }
    }
    for (const prev of appliedReasons) {
      if (!nextReasons.has(prev)) {
        swapMachine.removeParkReason(prev);
      }
    }
    appliedReasons = new Set(nextReasons);
  });

  // Repaint the parked 2D <canvas> when BrowserAgentService pushes a single-frame post-action refresh.
  createEffect(
    () => ({ frame: props.refreshedFrame ?? null, isParked: swapped() }),
    ({ frame, isParked }) => {
      if (!frame || !isParked) return;
      const bytes = decodeBase64ToBytes(frame.data);
      if (!bytes) return;
      void paintBytes(bytes, frame.mimeType);
    },
  );

  const syncBackgroundColor = (target: string | null): void => {
    if (!isTauriRuntime() || !slotRef) return;
    const rgb = readCanvasBgRgb();
    if (!rgb) return;
    if (
      lastBgSync &&
      lastBgSync.target === target &&
      lastBgSync.r === rgb.r &&
      lastBgSync.g === rgb.g &&
      lastBgSync.b === rgb.b
    ) {
      return;
    }
    lastBgSync = { target, r: rgb.r, g: rgb.g, b: rgb.b };
    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke('webview2_bridge_set_background_color', {
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          ...(target ? { targetLabel: target } : {}),
        }),
      )
      .catch(() => undefined);
  };

  const measureSlot = (): DOMRect | null => {
    if (!slotRef) return null;
    const rect = slotRef.getBoundingClientRect();
    const scale = currentScale();
    const physical = computeEdgeAlignedPhysicalBounds(rect, scale);
    if (!physical) {
      removeActiveWebViewRect(props.surfaceId);
      return null;
    }
    if (props.active && !props.hiddenNative) {
      setActiveWebViewRect(props.surfaceId, rect);
    } else {
      removeActiveWebViewRect(props.surfaceId);
    }
    const rectKey = physicalBoundsKey(physical);
    setSlotRect((prev) => {
      if (prev) {
        const prevPhys = computeEdgeAlignedPhysicalBounds(prev, scale);
        if (prevPhys && physicalBoundsKey(prevPhys) === rectKey) {
          return prev;
        }
      }
      notifyOverlayBoundsChanged();
      notifyNativeSurfaceMoved();
      return rect;
    });
    if (rectKey !== lastRectKey) {
      lastRectKey = rectKey;
      props.onRectChange?.(rect);
    }
    return rect;
  };

  const scheduleMeasureSlot = (): void => {
    if (layoutMotionCount() > 0) {
      pendingAfterLayout = true;
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      measureSlot();
      return;
    }
    if (measureRaf !== undefined) return;
    measureRaf = requestAnimationFrame(() => {
      measureRaf = undefined;
      measureSlot();
    });
  };

  createEffect(
    () => ({ active: props.active, hidden: Boolean(props.hiddenNative) }),
    ({ active, hidden }) => {
      if (!active || hidden) {
        removeActiveWebViewRect(props.surfaceId);
      } else {
        measureSlot();
      }
    },
  );

  createEffect(
    () => props.targetLabel,
    (target) => syncBackgroundColor(target),
  );

  createEffect(
    () => undefined,
    () => {
      measureSlot();
      const unsubscribeScale = subscribeOsScaleFactor((nextScale) => {
        setOsScale(nextScale);
        scheduleMeasureSlot();
      });
      const unregisterSurface = registerSurfaceBounds(props.surfaceId, () =>
        slotRef ? slotRef.getBoundingClientRect() : null,
      );
      const observer =
        typeof ResizeObserver !== 'undefined' && slotRef
          ? new ResizeObserver(() => scheduleMeasureSlot())
          : null;
      if (observer && slotRef) observer.observe(slotRef);

      const themeObserver =
        typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
          ? new MutationObserver(() => syncBackgroundColor(props.targetLabel))
          : null;
      if (themeObserver && typeof document !== 'undefined') {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-mode', 'style', 'class'],
        });
      }

      const onResize = (): void => scheduleMeasureSlot();
      const onLayoutMotionEnd = (): void => {
        if (!pendingAfterLayout) return;
        pendingAfterLayout = false;
        scheduleMeasureSlot();
      };
      const onBeforeUnload = (): void => {
        swapMachine.clearAllReasons();
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onResize, { passive: true });
        window.addEventListener('beforeunload', onBeforeUnload);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
      }

      return () => {
        pendingAfterLayout = false;
        if (measureRaf !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(measureRaf);
          measureRaf = undefined;
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', onResize);
          window.removeEventListener('beforeunload', onBeforeUnload);
        }
        swapMachine.dispose();
        presenter?.dispose();
        presenter = null;
        removeActiveWebViewRect(props.surfaceId);
        unsubscribeScale();
        unregisterSurface();
        observer?.disconnect();
        themeObserver?.disconnect();
      };
    },
  );

  const canvasBoxStyle = createMemo<JSX.CSSProperties>(() => {
    const inset = props.viewportInset;
    const base: JSX.CSSProperties = {
      opacity: canvasVisible() ? '1' : '0',
      'pointer-events': 'none',
    };
    if (!inset) {
      return { ...base, inset: '0', width: '100%', height: '100%' };
    }
    return {
      ...base,
      left: `${inset.left}px`,
      top: `${inset.top}px`,
      width: `${inset.width}px`,
      height: `${inset.height}px`,
    };
  });

  const frameStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    const radii = props.frameRadii;
    if (!radii) return undefined;
    return {
      '--ura-webview-frame-bl': `${radii.bl}px`,
      '--ura-webview-frame-br': `${radii.br}px`,
    };
  });

  const slotNode = (
    <div
      ref={(el) => {
        slotRef = el;
        props.refSlot?.(el);
      }}
      data-webview2-surface={props.surfaceId}
      data-webview2-mode={surfaceMode()}
      data-surface-id={props.surfaceId}
      data-surface-mode={surfaceMode()}
      data-swapped={swapped() ? 'true' : undefined}
      data-native-preview-slot={props.dataNativePreviewSlot ? 'true' : undefined}
      data-native-preview-hidden={props.hiddenNative ? 'true' : 'false'}
      aria-hidden={props.hiddenNative ? 'true' : 'false'}
      class={cn(
        'ura-webview2-surface relative flex-1 min-w-0 min-h-0 overflow-hidden',
        props.class,
      )}
    >
      <canvas
        ref={(el) => {
          canvasRef = el;
        }}
        data-webview2-surface-canvas="true"
        class="ura-webview2-surface-canvas absolute"
        style={canvasBoxStyle()}
      />
      {props.children}
    </div>
  );

  return (
    <Show when={props.frameTone !== undefined} fallback={slotNode}>
      <div
        data-webview2-surface-frame="true"
        data-frame-tone={props.frameTone}
        class="ura-webview2-surface-frame relative flex-1 min-w-0 min-h-0 flex flex-col"
        style={frameStyle()}
      >
        {slotNode}
      </div>
    </Show>
  );
}
