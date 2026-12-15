import { describe, expect, test } from 'bun:test';
import {
  onNativeSurfaceMoved,
  rectOverlapsNativeSurface,
  registerSurfaceBounds,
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
