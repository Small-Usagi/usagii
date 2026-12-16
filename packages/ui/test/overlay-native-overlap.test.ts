import { describe, expect, test } from 'bun:test';
import {
  createLatestSender,
  forgetNativeSurface,
  isNativeSurfaceSettling,
  NATIVE_SURFACE_SETTLE_MS,
  noteNativeSurfaceShown,
  notifyNativeSurfaceMoved,
  onNativeSurfaceMoved,
  rectOverlapsNativeSurface,
  registerSurfaceBounds,
  resetOverlayBoundsRegistry,
  setSurfacePending,
  trackNativeSurfaceHide,
  trackNativeSurfaceMove,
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

describe('trackNativeSurfaceMove', () => {
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const later = () => performance.now() + NATIVE_SURFACE_SETTLE_MS + 1_000;

  test('holds glides back until the host confirms, then for the settle window', async () => {
    resetOverlayBoundsRegistry();
    const move = deferred();
    let moved = 0;
    const stop = onNativeSurfaceMoved(() => {
      moved += 1;
    });
    trackNativeSurfaceMove(move.promise);
    expect(moved).toBe(1);
    // Unconfirmed: still settling long after the plain window would have passed.
    expect(isNativeSurfaceSettling(later())).toBe(true);
    move.resolve();
    await tick();
    expect(isNativeSurfaceSettling()).toBe(true);
    expect(isNativeSurfaceSettling(later())).toBe(false);
    stop();
    resetOverlayBoundsRegistry();
  });

  test('a failed move keeps glides off until a later move is confirmed', async () => {
    resetOverlayBoundsRegistry();
    const failed = deferred();
    trackNativeSurfaceMove(failed.promise);
    failed.reject(new Error('host refused'));
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(true);
    trackNativeSurfaceMove(Promise.resolve());
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test("a move that works for one view leaves another view's failure in place", async () => {
    resetOverlayBoundsRegistry();
    trackNativeSurfaceMove(Promise.reject(new Error('tab A refused')), 'tab-a');
    trackNativeSurfaceMove(Promise.resolve(), 'tab-b');
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(true);
    trackNativeSurfaceMove(Promise.resolve(), 'tab-a');
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a failed view holds glides back only while it is drawn, and closing it forgets it', async () => {
    resetOverlayBoundsRegistry();
    let drawn = false;
    trackNativeSurfaceMove(Promise.reject(new Error('hidden tab refused')), 'tab-a', () => drawn);
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    drawn = true;
    expect(isNativeSurfaceSettling(later())).toBe(true);
    forgetNativeSurface('tab-a');
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('an older move that fails after a newer one worked does not count', async () => {
    resetOverlayBoundsRegistry();
    const older = deferred();
    trackNativeSurfaceMove(older.promise, 'tab-a');
    trackNativeSurfaceMove(Promise.resolve(), 'tab-a');
    await tick();
    older.reject(new Error('stale'));
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a reset forgets moves still in flight', async () => {
    resetOverlayBoundsRegistry();
    const move = deferred();
    trackNativeSurfaceMove(move.promise);
    resetOverlayBoundsRegistry();
    expect(isNativeSurfaceSettling()).toBe(false);
    move.reject(new Error('late'));
    await tick();
    expect(isNativeSurfaceSettling()).toBe(false);
  });
});

describe('trackNativeSurfaceHide', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const later = () => performance.now() + NATIVE_SURFACE_SETTLE_MS + 1_000;

  test('a failed move keeps glides off until the hide that follows it is confirmed', async () => {
    resetOverlayBoundsRegistry();
    let drawn = true;
    trackNativeSurfaceMove(Promise.reject(new Error('host refused')), 'tab-a', () => drawn);
    await tick();
    let confirmHide!: () => void;
    const hide = new Promise<void>((resolve) => {
      confirmHide = resolve;
    });
    // The pane asks to hide the view: it is no longer meant to be drawn, but the host has not hidden it yet.
    drawn = false;
    trackNativeSurfaceHide(hide, 'tab-a');
    expect(isNativeSurfaceSettling(later())).toBe(true);
    confirmHide();
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });

  test('a confirmed move does not settle a failed hide; a confirmed retry or a show does', async () => {
    resetOverlayBoundsRegistry();
    trackNativeSurfaceHide(Promise.reject(new Error('hide refused')), 'tab-a');
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(true);
    // A resize of the covered tab works, but the tab may still be drawn.
    trackNativeSurfaceMove(Promise.resolve(), 'tab-a', () => false);
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(true);
    trackNativeSurfaceHide(Promise.resolve(), 'tab-a');
    await tick();
    expect(isNativeSurfaceSettling(later())).toBe(false);
    trackNativeSurfaceHide(Promise.reject(new Error('hide refused')), 'tab-a');
    await tick();
    noteNativeSurfaceShown('tab-a');
    expect(isNativeSurfaceSettling(later())).toBe(false);
    resetOverlayBoundsRegistry();
  });
});

describe('createLatestSender', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('sends one value at a time and skips to the newest waiting value', async () => {
    const sent: number[] = [];
    const replies: Array<() => void> = [];
    const send = createLatestSender(
      (value: number) =>
        new Promise<void>((resolve) => {
          sent.push(value);
          replies.push(resolve);
        }),
    );
    const settled: number[] = [];
    void send(1).then(() => settled.push(1));
    void send(2).then(() => settled.push(2));
    void send(3).then(() => settled.push(3));
    await tick();
    expect(sent).toEqual([1]);
    replies[0]?.();
    await tick();
    expect(sent).toEqual([1, 3]);
    expect(settled).toEqual([1]);
    replies[1]?.();
    await tick();
    expect(settled).toEqual([1, 2, 3]);
  });

  test('a failed send rejects its own callers and still sends the next value', async () => {
    const sent: number[] = [];
    const send = createLatestSender(async (value: number) => {
      sent.push(value);
      if (value === 1) throw new Error('refused');
    });
    const first = send(1);
    const second = send(2);
    await expect(first).rejects.toThrow('refused');
    await second;
    expect(sent).toEqual([1, 2]);
  });
});
