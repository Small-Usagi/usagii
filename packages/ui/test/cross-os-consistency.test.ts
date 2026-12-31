import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isModKey } from '../src/lib/platform';
import { shouldOpenExternal } from '../src/lib/preview-address-bar';
import { computeEdgeAlignedPhysicalBounds } from '../src/primitives/webview-surface/scale-factor';
import { readStyles } from './helpers/read-styles';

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

describe('WebView2Surface edge-aligned physical bounds DPI rounding', () => {
  it('snaps slot edges inward at 1.25x DPI', () => {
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
    expect(origin).toBe(126);
  });
});

describe('cross-OS CSS invariants (WebKit / WebKitGTK)', () => {
  const indexCss = readStyles();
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
