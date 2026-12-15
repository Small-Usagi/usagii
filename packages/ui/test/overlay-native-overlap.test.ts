import { describe, expect, test } from 'bun:test';
import {
  isNativeSurfaceSettling,
  NATIVE_SURFACE_SETTLE_MS,
  notifyNativeSurfaceMoved,
  onNativeSurfaceMoved,
  rectOverlapsNativeSurface,
  registerSurfaceBounds,
  resetOverlayBoundsRegistry,
  setSurfacePending,
} from '../src/primitives/overlay/OverlayBoundsRegistry';

const rect = (left: number, top: number, width: number, height: number): DOMRectReadOnly =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRectReadOnly;

describe('rectOverlapsNativeSurface', () => {
  test('false with no native surface mounted', () => {
    expect(rectOverlapsNativeSurface({ left: 0, top: 0, right: 100, bottom: 100 })).toBe(false);
  });

  test('true only when the box crosses a mounted surface', () => {
    const dispose = registerSurfaceBounds('overlap-test', () => rect(200, 200, 100, 100));
    try {
      expect(rectOverlapsNativeSurface({ left: 0, top: 0, right: 150, bottom: 150 })).toBe(false);
      expect(rectOverlapsNativeSurface({ left: 250, top: 0, right: 260, bottom: 210 })).toBe(true);
      expect(rectOverlapsNativeSurface({ left: 300, top: 200, right: 340, bottom: 260 })).toBe(
        false,
      );
    } finally {
      dispose();
    }
    expect(rectOverlapsNativeSurface({ left: 250, top: 0, right: 260, bottom: 210 })).toBe(false);
  });

  test('ignores a surface with no box yet', () => {
    const dispose = registerSurfaceBounds('overlap-empty', () => null);
    try {
      expect(rectOverlapsNativeSurface({ left: 0, top: 0, right: 1000, bottom: 1000 })).toBe(false);
    } finally {
      dispose();
    }
  });
});

describe('onNativeSurfaceMoved', () => {
  test('fires when a surface appears or shows again, not when it hides', () => {
    let calls = 0;
    const stop = onNativeSurfaceMoved(() => {
      calls += 1;
    });
    const dispose = registerSurfaceBounds('moved-test', () => rect(0, 0, 10, 10));
    try {
      expect(calls).toBe(1);
      setSurfacePending('moved-test', true);
      expect(calls).toBe(1);
      setSurfacePending('moved-test', false);
      expect(calls).toBe(2);
    } finally {
      dispose();
      stop();
    }
    registerSurfaceBounds('moved-test-2', () => null)();
    expect(calls).toBe(2);
  });
});

describe('isNativeSurfaceSettling', () => {
  test('false before any native view has moved', () => {
    resetOverlayBoundsRegistry();
    expect(isNativeSurfaceSettling()).toBe(false);
  });

  test('true just after a move, false once the settle window has passed', () => {
    resetOverlayBoundsRegistry();
    const before = performance.now();
    notifyNativeSurfaceMoved();
    expect(isNativeSurfaceSettling()).toBe(true);
    expect(isNativeSurfaceSettling(before + NATIVE_SURFACE_SETTLE_MS - 1)).toBe(true);
    expect(isNativeSurfaceSettling(performance.now() + NATIVE_SURFACE_SETTLE_MS + 1)).toBe(false);
    resetOverlayBoundsRegistry();
    expect(isNativeSurfaceSettling()).toBe(false);
  });
});
