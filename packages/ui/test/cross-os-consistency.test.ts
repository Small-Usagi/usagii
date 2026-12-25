import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isModKey } from '../src/lib/platform';
import { shouldOpenExternal } from '../src/lib/preview-address-bar';
import type { OverlayCutoutRect } from '../src/primitives/overlay/OverlayBoundsRegistry';
import { computeEdgeAlignedPhysicalBounds } from '../src/primitives/webview-surface/scale-factor';
import { computePhysicalCutouts } from '../src/primitives/webview-surface/WebView2Surface';

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');

function setNavigatorPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', {
    configurable: true,
    value,
  });
}

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(navigator, 'platform', originalPlatformDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'platform');
  }
});

describe('cross-OS shortcut modifier helper (isModKey)', () => {
  it('uses Meta on macOS and Ctrl on Windows/Linux', () => {
    setNavigatorPlatform('MacIntel');
    expect(isModKey({ metaKey: true, ctrlKey: false })).toBe(true);
    expect(isModKey({ metaKey: false, ctrlKey: true })).toBe(false);
    expect(shouldOpenExternal({ key: 'Enter', metaKey: true, ctrlKey: false })).toBe(true);
    expect(shouldOpenExternal({ key: 'Enter', metaKey: false, ctrlKey: true })).toBe(false);

    setNavigatorPlatform('Win32');
    expect(isModKey({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(isModKey({ ctrlKey: false, metaKey: true })).toBe(false);
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: true, metaKey: false })).toBe(true);
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: false, metaKey: true })).toBe(false);

    setNavigatorPlatform('Linux x86_64');
    expect(isModKey({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(isModKey({ ctrlKey: false, metaKey: true })).toBe(false);
  });
});

describe('WebView2Surface computePhysicalCutouts inward DPI rounding', () => {
  const slotRect = {
    left: 100,
    top: 50,
    right: 900,
    bottom: 650,
    width: 800,
    height: 600,
    x: 100,
    y: 50,
    toJSON: () => ({}),
  } as DOMRectReadOnly;

  const makeCutout = (
    left: number,
    top: number,
    right: number,
    bottom: number,
    radius = 14,
  ): OverlayCutoutRect => ({
    left,
    top,
    right,
    bottom,
    radius,
    borderRadius: radius,
    transformOrigin: 'top left',
    animating: false,
    bloomSource: null,
  });

  it('snaps cutout edges inward (ceil left/top, floor right/bottom) at 1.25x and 1.5x DPI', () => {
    // At 1.25x: slotOrigin = (125, 63).
    // Cutout left=110.2 -> 137.75 (ceil=138), top=60.2 -> 75.25 (ceil=76),
    // right=310.6 -> 388.25 (floor=388), bottom=260.6 -> 325.75 (floor=325).
    const cutouts125 = computePhysicalCutouts(
      [makeCutout(110.2, 60.2, 310.6, 260.6, 14)],
      slotRect,
      null,
      1.25,
    );
    expect(cutouts125).toEqual([
      {
        x: 138 - 125,
        y: 76 - 63,
        width: 388 - 138,
        height: 325 - 76,
        radius: 18,
      },
    ]);

    // At 1.5x: slotOrigin = (150, 75).
    // Cutout left=110.1 -> 165.15 (ceil=166), top=60.1 -> 90.15 (ceil=91),
    // right=310.5 -> 465.75 (floor=465), bottom=260.5 -> 390.75 (floor=390).
    const cutouts150 = computePhysicalCutouts(
      [makeCutout(110.1, 60.1, 310.5, 260.5, 14)],
      slotRect,
      null,
      1.5,
    );
    expect(cutouts150).toEqual([
      {
        x: 166 - 150,
        y: 91 - 75,
        width: 465 - 166,
        height: 390 - 91,
        radius: 21,
      },
    ]);
  });

  it('keeps edges that land on a whole pixel despite floating-point noise', () => {
    // 110 * 1.2 = 132.00000000000003 and 200 * 1.15 = 229.99999999999997.
    const [at120] = computePhysicalCutouts([makeCutout(110, 60, 310, 260)], slotRect, null, 1.2);
    expect(at120).toMatchObject({ x: 132 - 120, width: 372 - 132 });
    const [at115] = computePhysicalCutouts([makeCutout(120, 60, 200, 260)], slotRect, null, 1.15);
    expect(at115).toMatchObject({ x: 138 - 115, width: 230 - 138 });
  });

  it('measures cutouts from the same origin as the native view', () => {
    const left = 100.3;
    const slot: DOMRectReadOnly = {
      left,
      top: 50,
      right: 900,
      bottom: 650,
      width: 900 - left,
      height: 600,
      x: left,
      y: 50,
      toJSON: () => ({}),
    };
    const origin = computeEdgeAlignedPhysicalBounds(slot, 1.25)?.x;
    expect(origin).toBe(126); // 125.375: rounding would give 125
    const [cutout] = computePhysicalCutouts([makeCutout(200, 60, 300, 260)], slot, null, 1.25);
    expect(cutout?.x).toBe(250 - 126);
  });
});

describe('cross-OS CSS invariants (WebKit / WebKitGTK)', () => {
  const indexCss = readFileSync(resolve(import.meta.dir, '../src/styles/index.css'), 'utf8');
  const tokensCss = readFileSync(resolve(import.meta.dir, '../src/styles/tokens.css'), 'utf8');

  it('does not animate filter: blur() in @keyframes ura-stream-token-in', () => {
    const match = indexCss.match(/@keyframes ura-stream-token-in\s*\{[\s\S]*?\n\}/);
    expect(match).not.toBeNull();
    expect(match?.[0]).not.toContain('filter: blur');
  });

  it('decouples backdrop-filter onto .ura-drop-zone-overlay::before and moves size with position', () => {
    const baseMatch = indexCss.match(/\.ura-drop-zone-overlay\s*\{[\s\S]*?\n\}/);
    const beforeMatch = indexCss.match(/\.ura-drop-zone-overlay::before\s*\{[\s\S]*?\n\}/);
    expect(baseMatch).not.toBeNull();
    expect(beforeMatch).not.toBeNull();
    expect(baseMatch?.[0]).not.toContain('backdrop-filter');
    for (const property of ['transform', 'width', 'height']) {
      expect(baseMatch?.[0]).toContain(`${property} var(--ura-motion-fast)`);
    }
    expect(beforeMatch?.[0]).toContain('-webkit-backdrop-filter:');
    expect(beforeMatch?.[0]).toContain('backdrop-filter:');
  });

  it('pairs -webkit-backdrop-filter with frosted utility classes in tokens.css', () => {
    const surfaceMatch = tokensCss.match(/\.ura-frosted-surface\s*\{[\s\S]*?\n\}/);
    const safetyMatch = tokensCss.match(/\.ura-frosted-safety\s*\{[\s\S]*?\n\}/);
    expect(surfaceMatch?.[0]).toContain('-webkit-backdrop-filter:');
    expect(safetyMatch?.[0]).toContain('-webkit-backdrop-filter:');
    // Forced colors turns both spellings off again.
    expect(tokensCss).toMatch(
      /\.ura-frosted-safety\s*\{\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/,
    );
  });
});
