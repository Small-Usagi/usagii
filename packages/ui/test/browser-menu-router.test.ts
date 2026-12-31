import { afterEach, describe, expect, test } from 'bun:test';
import {
  ActiveWebViewRects,
  type BrowserMenuPageState,
  type RouterRect,
  resolveBrowserMenuTier,
} from '../src/primitives/webview-surface';

function rect(left: number, top: number, width: number, height: number): RouterRect {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

const HEALTHY_PAGE: BrowserMenuPageState = {
  cdpReady: true,
  isHtmlDocument: true,
  isDeviceEmulated: false,
  pageZoom: 1,
};

const WINDOW = { width: 1440, height: 900 };
const MENU = { width: 200, height: 240 };

describe('resolveBrowserMenuTier', () => {
  test('selects Tier 1 for a normal loaded responsive HTML pane at 100% zoom', () => {
    const pane = rect(700, 80, 680, 760);
    const trigger = rect(1340, 44, 28, 28);
    const decision = resolveBrowserMenuTier({
      paneRect: pane,
      triggerRect: trigger,
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [pane],
      pageState: HEALTHY_PAGE,
    });
    expect(decision).toEqual({
      tier: 1,
      anchor: { right: 8, top: 8, maxWidth: 200, maxHeight: 744 },
    });
  });

  test('rejects Tier 1 when pane is too narrow or too short', () => {
    const narrowPane = rect(900, 80, 210, 600); // needs >= 200 + 16 = 216
    const trigger = rect(1080, 44, 28, 28);
    const d1 = resolveBrowserMenuTier({
      paneRect: narrowPane,
      triggerRect: trigger,
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [narrowPane],
      pageState: HEALTHY_PAGE,
    });
    expect(d1.tier).toBe(2);

    const shortPane = rect(900, 500, 500, 250); // needs >= 240 + 16 = 256
    const d2 = resolveBrowserMenuTier({
      paneRect: shortPane,
      triggerRect: rect(1360, 464, 28, 28),
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [shortPane],
      pageState: HEALTHY_PAGE,
    });
    expect(d2.tier).toBe(2);
  });

  test('rejects Tier 1 on about:blank / non-HTML, cdpReady=false, device emulation, or zoom !== 1', () => {
    const pane = rect(700, 80, 680, 760);
    const trigger = rect(1340, 44, 28, 28);
    const ineligibleStates: BrowserMenuPageState[] = [
      { ...HEALTHY_PAGE, cdpReady: false },
      { ...HEALTHY_PAGE, isHtmlDocument: false },
      { ...HEALTHY_PAGE, isDeviceEmulated: true },
      { ...HEALTHY_PAGE, pageZoom: 1.25 },
      { ...HEALTHY_PAGE, pageZoom: 0.9 },
    ];
    for (const pageState of ineligibleStates) {
      const decision = resolveBrowserMenuTier({
        paneRect: pane,
        triggerRect: trigger,
        windowSize: WINDOW,
        menuSize: MENU,
        activeWebViewRects: [pane],
        pageState,
      });
      expect(decision.tier).toBe(2);
      if (decision.tier === 2) {
        expect(decision.parkWebView).toBe(false);
        expect(decision.rect.x).toBe(pane.left - MENU.width - 8);
      }
    }
  });

  test('Tier 2 tries left -> above -> right in strict priority order', () => {
    const trigger = rect(220, 320, 28, 28);
    // 1. Left blocked by window edge -> falls back to Above.
    const paneAtLeftEdge = rect(100, 360, 500, 500);
    const above = resolveBrowserMenuTier({
      paneRect: paneAtLeftEdge,
      triggerRect: trigger,
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [paneAtLeftEdge],
      pageState: { ...HEALTHY_PAGE, cdpReady: false },
    });
    expect(above.tier).toBe(2);
    if (above.tier === 2) {
      expect(above.rect.y).toBe(paneAtLeftEdge.top - MENU.height - 8);
    }

    // 2. Left and Above both blocked -> falls back to Right (e.g., Browser in Right Pane 1 with Terminal in Pane 2).
    const paneAtTopLeft = rect(80, 80, 500, 760);
    const right = resolveBrowserMenuTier({
      paneRect: paneAtTopLeft,
      triggerRect: rect(540, 44, 28, 28),
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [paneAtTopLeft],
      pageState: { ...HEALTHY_PAGE, cdpReady: false },
    });
    expect(right.tier).toBe(2);
    if (right.tier === 2) {
      expect(right.rect.x).toBe(paneAtTopLeft.right + 8);
    }
  });

  test('Tier 2 rejects a left shift that collides with a second browser pane including 2px DPI margin', () => {
    // Pane 1 is on the left, Pane 2 is on the right.
    // Gap between them is exactly 209px: left shift puts menu at x = 900 - 200 - 8 = 692,
    // which is only 1px right of pane1.right (691) -> violates 2px dpiMargin!
    const pane1 = rect(200, 80, 491, 760); // right = 691
    const pane2 = rect(900, 80, 300, 760); // left = 900, right = 1200 (room on right!)
    const trigger = rect(1160, 44, 28, 28);

    const decision = resolveBrowserMenuTier({
      paneRect: pane2,
      triggerRect: trigger,
      windowSize: WINDOW,
      menuSize: MENU,
      activeWebViewRects: [pane1, pane2],
      pageState: { ...HEALTHY_PAGE, cdpReady: false },
    });
    // Left collided with pane1 + 2px margin, Above has no room (top=80), so it picks Right!
    expect(decision.tier).toBe(2);
    if (decision.tier === 2) {
      expect(decision.rect.x).toBe(pane2.right + 8);
    }
  });

  test('falls back to Tier 3 (parkWebView: true) when no clear SolidJS space exists', () => {
    const tinyWindow = { width: 320, height: 300 };
    const fullPane = rect(8, 44, 304, 248);
    const trigger = rect(280, 10, 28, 28);

    const decision = resolveBrowserMenuTier({
      paneRect: fullPane,
      triggerRect: trigger,
      windowSize: tinyWindow,
      menuSize: MENU,
      activeWebViewRects: [fullPane],
      pageState: { ...HEALTHY_PAGE, cdpReady: false },
    });
    expect(decision.tier).toBe(3);
    if (decision.tier === 3) {
      expect(decision.parkWebView).toBe(true);
      expect(decision.rect.x).toBeGreaterThanOrEqual(8);
      expect(decision.rect.y).toBeGreaterThanOrEqual(8);
    }
  });
});

describe('ActiveWebViewRects', () => {
  afterEach(() => {
    ActiveWebViewRects.reset();
  });

  test('tracks visible surface rects and drops empty or removed entries', () => {
    ActiveWebViewRects.set('pane-1', rect(700, 80, 400, 600));
    ActiveWebViewRects.set('pane-2', rect(1120, 80, 300, 600));
    expect(ActiveWebViewRects.getAll()).toHaveLength(2);

    // Empty rect removes the surface
    ActiveWebViewRects.set('pane-2', rect(0, 0, 0, 0));
    expect(ActiveWebViewRects.getAll()).toHaveLength(1);
    expect(ActiveWebViewRects.get('pane-2')).toBeNull();

    ActiveWebViewRects.remove('pane-1');
    expect(ActiveWebViewRects.getAll()).toHaveLength(0);
  });
});
