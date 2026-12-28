import type { WebViewSurfaceRect } from './webview-rects';

/** Default menu dimensions used when routing before measurement. */
export const DEFAULT_BROWSER_MENU_SIZE = { width: 200, height: 240 } as const;

/** Default viewport/pane padding in CSS px. */
export const DEFAULT_BROWSER_MENU_PAD_PX = 8;

/** Default fractional-DPI safety margin inflated around every active WebView2 rect in CSS px. */
export const DEFAULT_BROWSER_MENU_DPI_MARGIN_PX = 2;

/** Vertical gap between trigger bottom and SolidJS menu top in CSS px. */
const TRIGGER_GAP_PX = 6;

/** Minimal viewport-space rect accepted by {@link resolveBrowserMenuTier}. */
export interface RouterRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** Live page eligibility state reported by `BrowserAgentService` / preview session. */
export interface BrowserMenuPageState {
  readonly cdpReady: boolean;
  readonly isHtmlDocument: boolean;
  readonly isDeviceEmulated: boolean;
  readonly pageZoom: number;
}

/** Pure input for {@link resolveBrowserMenuTier}. */
export interface ResolveBrowserMenuTierInput {
  readonly paneRect: RouterRect;
  readonly triggerRect: RouterRect;
  readonly windowSize: { readonly width: number; readonly height: number };
  readonly menuSize?: { readonly width: number; readonly height: number };
  readonly activeWebViewRects: readonly (DOMRectReadOnly | WebViewSurfaceRect | RouterRect)[];
  readonly pageState: BrowserMenuPageState;
  readonly pad?: number;
  readonly dpiMargin?: number;
}

/** Tier 1: isolated-world top-layer Closed Shadow DOM menu inside the preview WebView2. */
export interface BrowserMenuTier1Decision {
  readonly tier: 1;
  readonly anchor: {
    readonly right: number;
    readonly top: number;
    readonly maxWidth: number;
    readonly maxHeight: number;
  };
}

/** Tier 2: native SolidJS `<GlassMenu />` shifted strictly outside all active WebView2 rects. */
export interface BrowserMenuTier2Decision {
  readonly tier: 2;
  readonly rect: { readonly x: number; readonly y: number };
  readonly parkWebView: false;
}

/** Tier 3: native SolidJS `<GlassMenu />` rendered over a SwapStateMachine-parked WebView2. */
export interface BrowserMenuTier3Decision {
  readonly tier: 3;
  readonly rect: { readonly x: number; readonly y: number };
  readonly parkWebView: true;
}

/** Discriminated routing decision returned by {@link resolveBrowserMenuTier}. */
export type BrowserMenuTierDecision =
  | BrowserMenuTier1Decision
  | BrowserMenuTier2Decision
  | BrowserMenuTier3Decision;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function rectIntersectsInflated(
  candidate: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  target: DOMRectReadOnly | WebViewSurfaceRect | RouterRect,
  margin: number,
): boolean {
  if (target.width <= 0 || target.height <= 0) return false;
  const cLeft = candidate.x;
  const cTop = candidate.y;
  const cRight = candidate.x + candidate.width;
  const cBottom = candidate.y + candidate.height;
  return (
    cLeft < target.right + margin &&
    cRight > target.left - margin &&
    cTop < target.bottom + margin &&
    cBottom > target.top - margin
  );
}

function fitsInWindow(
  candidate: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  windowSize: { readonly width: number; readonly height: number },
  pad: number,
): boolean {
  return (
    candidate.x >= pad &&
    candidate.y >= pad &&
    candidate.x + candidate.width <= windowSize.width - pad &&
    candidate.y + candidate.height <= windowSize.height - pad
  );
}

/**
 * @primitive resolveBrowserMenuTier
 * @invariants
 * - Pure, side-effect-free 3-tier overlay router for browser pane dropdowns and menus.
 * - Tier 1 requires `cdpReady && isHtmlDocument`, `!isDeviceEmulated && pageZoom === 1`, and
 *   `paneRect` large enough for `menuSize + pad * 2` on both axes.
 * - Tier 2 tests candidate SolidJS positions strictly outside `paneRect` in priority order
 *   (left → above → right), accepting the first candidate inside `[pad, windowSize - pad]` that
 *   has zero intersection with every `activeWebViewRects` entry inflated by `dpiMargin` (`2px`).
 * - Tier 3 falls back to a clamped SolidJS position with `parkWebView: true` when neither Tier 1
 *   nor Tier 2 fits.
 * - Zero DOM, Tauri, `features/*`, or domain imports.
 * @consumers `<BrowserOverflowMenu />`, future right-click browser context menu, browser toolbar dropdowns
 */
export function resolveBrowserMenuTier(
  input: ResolveBrowserMenuTierInput,
): BrowserMenuTierDecision {
  const pad = input.pad ?? DEFAULT_BROWSER_MENU_PAD_PX;
  const dpiMargin = input.dpiMargin ?? DEFAULT_BROWSER_MENU_DPI_MARGIN_PX;
  const menuW = Math.min(
    DEFAULT_BROWSER_MENU_SIZE.width,
    Math.max(1, input.menuSize?.width ?? DEFAULT_BROWSER_MENU_SIZE.width),
  );
  const menuH = Math.max(1, input.menuSize?.height ?? DEFAULT_BROWSER_MENU_SIZE.height);
  const { paneRect, triggerRect, windowSize, pageState, activeWebViewRects } = input;

  // Tier 1: normal loaded responsive HTML pane at 100% zoom with sufficient room.
  const tier1Eligible =
    pageState.cdpReady &&
    pageState.isHtmlDocument &&
    !pageState.isDeviceEmulated &&
    pageState.pageZoom === 1 &&
    paneRect.width >= menuW + pad * 2 &&
    paneRect.height >= menuH + pad * 2;

  if (tier1Eligible) {
    return {
      tier: 1,
      anchor: {
        right: pad,
        top: pad,
        maxWidth: menuW,
        maxHeight: paneRect.height - pad * 2,
      },
    };
  }

  // Tier 2: shift SolidJS <GlassMenu /> strictly outside every visible WebView2Surface.
  const clampedY = clamp(triggerRect.bottom + TRIGGER_GAP_PX, pad, windowSize.height - menuH - pad);
  const clampedX = clamp(triggerRect.right - menuW, pad, windowSize.width - menuW - pad);

  const candidates: ReadonlyArray<{ readonly x: number; readonly y: number }> = [
    // 1. Left of pane
    { x: paneRect.left - menuW - pad, y: clampedY },
    // 2. Above pane (e.g., bottom drawer / lower split)
    { x: clampedX, y: paneRect.top - menuH - pad },
    // 3. Right of pane (e.g., Browser in Right Pane 1 with Terminal/Diff in Right Pane 2)
    { x: paneRect.right + pad, y: clampedY },
  ];

  for (const candidate of candidates) {
    const box = { x: candidate.x, y: candidate.y, width: menuW, height: menuH };
    if (!fitsInWindow(box, windowSize, pad)) continue;
    const collides = activeWebViewRects.some((rect) =>
      rectIntersectsInflated(box, rect, dpiMargin),
    );
    if (!collides) {
      return {
        tier: 2,
        rect: { x: candidate.x, y: candidate.y },
        parkWebView: false,
      };
    }
  }

  // Tier 3: degenerate tiny/detached pane with no clear SolidJS space → park WebView2.
  return {
    tier: 3,
    rect: { x: clampedX, y: clampedY },
    parkWebView: true,
  };
}
