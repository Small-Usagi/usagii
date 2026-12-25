import './setup-dom';
import { expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { createComponent, createSignal, flush } from 'solid-js';
import { Splitter } from '../src/components/primitives/Splitter';
import {
  registerOverlayBounds,
  resetOverlayBoundsRegistry,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import {
  computeEdgeAlignedPhysicalBounds,
  createClonedBackdropBitmap,
  createEdgeAlignedBoundsTracker,
  WebView2Surface,
  WebViewPopoverBackdrop,
} from '../src/primitives/webview-surface';

test('live-resize never mirrors, hides native, or captures frames during pane drags while preserving modal handoff', async () => {
  const win = window as unknown as Record<string, unknown>;
  const previousTauri = win.__TAURI_INTERNALS__;
  const previousEvents = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
  const previousObserver = globalThis.ResizeObserver;
  const previousDpr = window.devicePixelRatio;
  const phases: string[] = [];
  const commands: string[] = [];
  const rects: DOMRect[] = [];
  let width = 400;
  let height = 300;
  let resize = (): void => {
    throw new Error('Expected an observed preview surface');
  };

  Object.defineProperty(window, 'devicePixelRatio', {
    configurable: true,
    value: 1.25,
  });
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      resize = () => callback([], this as unknown as ResizeObserver);
    }
    observe(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  win.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (command: string, args?: { visible?: boolean }) => {
      if (command === 'plugin:event|listen') return 1;
      if (command === 'plugin:window|scale_factor') return 1.25;
      commands.push(
        command === 'webview2_bridge_set_visible' ? `visible:${String(args?.visible)}` : command,
      );
      if (command === 'webview2_bridge_capture_frame') return [137, 80, 78, 71];
      if (command === 'webview2_bridge_set_visible') return true;
      return null;
    },
  };
  win.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };

  try {
    const { container } = render(() =>
      createComponent(WebView2Surface, {
        surfaceId: 'live-resize-surface',
        targetLabel: 'preview-1',
        active: true,
        refSlot: (host) => {
          host.getBoundingClientRect = () => new window.DOMRect(20.4, 30.2, width, height);
        },
        onSurfaceModeChange: (mode) => phases.push(mode),
        onRectChange: (rect) => rects.push(rect),
      }),
    );
    const surface = container.querySelector('[data-webview2-surface="live-resize-surface"]');
    expect(surface?.getAttribute('data-webview2-mode')).toBe('native');
    expect(rects).toHaveLength(1);

    // Rapid resize ticks within one animation frame coalesce into <= 1 measurement and zero mirroring.
    width = 450;
    resize();
    width = 480;
    resize();
    width = 520;
    resize();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(rects).toHaveLength(2);
    expect(rects[1]?.width).toBe(520);
    expect(surface?.getAttribute('data-webview2-mode')).toBe('native');
    expect(phases).toEqual([]);
    expect(commands).not.toContain('visible:false');
    expect(commands).not.toContain('webview2_bridge_capture_frame');

    // Unchanged rect emits 0 updates.
    resize();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(rects).toHaveLength(2);

    // Empty (0x0) rect (e.g., hidden/inactive tab) is ignored and never snaps bounds to (0, 0).
    width = 0;
    height = 0;
    resize();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(rects).toHaveLength(2);

    // Restoring non-empty size resumes live measurements, and overlay modal handoff still works.
    width = 520;
    height = 300;
    const overlay = document.createElement('div');
    overlay.getBoundingClientRect = () => new window.DOMRect(0, 0, 800, 600);
    const unregister = registerOverlayBounds({ kind: 'modal', element: overlay });
    flush();
    await waitFor(() => expect(commands).toContain('visible:false'));
    expect(surface?.getAttribute('data-webview2-mode')).toBe('mirrored');
    unregister();
    flush();
    await waitFor(() => expect(commands).toContain('visible:true'));
    await waitFor(() => expect(surface?.getAttribute('data-webview2-mode')).toBe('native'));
  } finally {
    cleanup();
    resetOverlayBoundsRegistry();
    globalThis.ResizeObserver = previousObserver;
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: previousDpr,
    });
    if (previousTauri === undefined) delete win.__TAURI_INTERNALS__;
    else win.__TAURI_INTERNALS__ = previousTauri;
    if (previousEvents === undefined) delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    else win.__TAURI_EVENT_PLUGIN_INTERNALS__ = previousEvents;
  }
});

test('computeEdgeAlignedPhysicalBounds eliminates 1px fractional DPI seams and ignores empty rects', () => {
  expect(
    computeEdgeAlignedPhysicalBounds(
      { left: 100.4, top: 40.4, right: 500.4, bottom: 440.4, width: 400, height: 400 },
      1.25,
    ),
  ).toEqual({ x: 126, y: 51, width: 625 - 126, height: 550 - 51, scale: 1.25 });
  expect(
    computeEdgeAlignedPhysicalBounds(
      { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      1.5,
    ),
  ).toBeNull();
});

test.each([1.25, 1.5, 1.75])(
  'a pane resized from its left keeps its right pixel at scale %p',
  (scale) => {
    const rect = (left: number, right: number) => new window.DOMRect(left, 40, right - left, 600);
    // Right edges that land on, just before, halfway between and just after a whole physical pixel.
    for (const physicalRight of [1426, 1425.95, 1426.5, 1426.1, 1426.9]) {
      const tracker = createEdgeAlignedBoundsTracker();
      const right = physicalRight / scale;
      const seen = new Set<number>();
      for (const jitter of [0, 0.05, -0.05, 1 / 64, -1 / 64, 0]) {
        const bounds = tracker.compute(rect(500 - jitter * 900, right + jitter), scale);
        if (!bounds) throw new Error('Expected bounds');
        seen.add(bounds.x + bounds.width);
        // Never over the border on either side of the slot (apart from the rounding slack).
        expect(bounds.x).toBeGreaterThanOrEqual((500 - jitter * 900) * scale - 0.11);
      }
      expect(seen.size).toBe(1);
      expect([...seen][0]).toBeLessThanOrEqual(physicalRight + 0.11);
    }
  },
);

test('a right edge that really moves is followed at once, however slowly', () => {
  const tracker = createEdgeAlignedBoundsTracker();
  const right = (css: number, scale = 1.5) => {
    const bounds = tracker.compute(new window.DOMRect(100, 0, css - 100, 300), scale);
    return bounds ? bounds.x + bounds.width : Number.NaN;
  };
  expect(right(800)).toBe(1200);
  expect(right(801)).toBe(1201);
  for (let css = 801; css <= 811; css += 0.0625) right(css);
  expect(right(811)).toBe(1216);
  // A scale change and a window resize both start over.
  expect(right(811, 1.25)).toBe(1013);
  tracker.reset();
  expect(right(811.05, 1.25)).toBe(1013);
});

test('Splitter captures pointer on drag, ends cleanly on lostpointercapture, and unmounts mid-drag without Solid 2.0 scope errors', () => {
  const changes: Array<[number, boolean]> = [];
  const dragStates: boolean[] = [];
  const capturedIds: number[] = [];
  const releasedIds: number[] = [];
  let heldPointerId: number | null = null;

  const { container, unmount } = render(() =>
    createComponent(Splitter, {
      orientation: 'vertical',
      ariaLabel: 'Resize preview split',
      value: 500,
      min: 200,
      max: 900,
      onChange: (next, commit) => changes.push([next, commit]),
      onReset: () => undefined,
      onDragStateChange: (dragging) => dragStates.push(dragging),
    }),
  );
  const hr = container.querySelector('hr');
  expect(hr).not.toBeNull();
  if (hr) {
    hr.setPointerCapture = (id: number) => {
      heldPointerId = id;
      capturedIds.push(id);
    };
    hr.hasPointerCapture = (id: number) => heldPointerId === id;
    hr.releasePointerCapture = (id: number) => {
      if (heldPointerId === id) heldPointerId = null;
      releasedIds.push(id);
    };

    // Start drag -> capture pointer -> move -> end on lostpointercapture.
    fireEvent.pointerDown(hr, { button: 0, pointerId: 7, clientX: 500, clientY: 100 });
    expect(capturedIds).toEqual([7]);
    expect(hr.getAttribute('data-dragging')).toBe('true');
    expect(dragStates).toEqual([true]);

    fireEvent(
      window,
      new window.PointerEvent('pointermove', { pointerId: 7, clientX: 560, clientY: 100 }),
    );
    expect(changes).toEqual([[560, false]]);

    fireEvent(hr, new window.Event('lostpointercapture'));
    expect(releasedIds).toEqual([7]);
    expect(hr.getAttribute('data-dragging')).toBeNull();
    expect(dragStates).toEqual([true, false]);
    expect(changes).toEqual([
      [560, false],
      [560, true],
    ]);

    // Start a second drag and unmount mid-drag: must NOT throw REACTIVE_WRITE_IN_OWNED_SCOPE.
    fireEvent.pointerDown(hr, { button: 0, pointerId: 9, clientX: 560, clientY: 100 });
    expect(capturedIds).toEqual([7, 9]);
    expect(() => unmount()).not.toThrow();
    expect(releasedIds).toEqual([7, 9]);
  }
});

test('clones a borrowed backdrop frame and tolerates decoding failure without closing the source', async () => {
  const previous = globalThis.createImageBitmap;
  const makeBitmap = () => ({ width: 80, height: 60, close: mock(() => {}) });
  const source = makeBitmap();
  const clone = makeBitmap();
  const createBitmap = mock(async () => clone as unknown as ImageBitmap);
  globalThis.createImageBitmap = createBitmap;
  try {
    expect(await createClonedBackdropBitmap(source as unknown as ImageBitmap)).toBe(
      clone as unknown as ImageBitmap,
    );
    expect(createBitmap).toHaveBeenCalledWith(source);
    createBitmap.mockRejectedValueOnce(new Error('Invalid bitmap'));
    expect(await createClonedBackdropBitmap(source as unknown as ImageBitmap)).toBeNull();
    expect(source.close).not.toHaveBeenCalled();
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap');
    else globalThis.createImageBitmap = previous;
  }
});

test('draws valid backdrop updates at bitmap dimensions and ignores empty frames', () => {
  const [bitmap, setBitmap] = createSignal<ImageBitmap | null>(null);
  const drawImage = mock((_frame: ImageBitmap, _x: number, _y: number) => {});
  const getContext = mock(() => ({ drawImage }));
  const frame = (width: number, height: number) => ({ width, height }) as ImageBitmap;
  try {
    const { container } = render(() =>
      createComponent(WebViewPopoverBackdrop, {
        paneRect: null,
        popoverUnscaledRect: null,
        get bitmap() {
          return bitmap();
        },
        onCanvasReady: (canvas) => {
          if (canvas) Object.defineProperty(canvas, 'getContext', { value: getContext });
        },
      }),
    );
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    const first = frame(80, 60);
    setBitmap(first);
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([80, 60]);

    setBitmap(frame(80, 0));
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([80, 60]);
    expect(drawImage.mock.calls).toEqual([[first, 0, 0]]);

    const next = frame(120, 90);
    setBitmap(next);
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([120, 90]);
    expect(drawImage.mock.calls).toEqual([
      [first, 0, 0],
      [next, 0, 0],
    ]);
    expect(getContext).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});

test('clears the backdrop when the bitmap is withdrawn and survives a closed bitmap', () => {
  const [bitmap, setBitmap] = createSignal<ImageBitmap | null>(null);
  const drawImage = mock((_frame: ImageBitmap, _x: number, _y: number) => {});
  const clearRect = mock((_x: number, _y: number, _w: number, _h: number) => {});
  const getContext = mock(() => ({ drawImage, clearRect }));
  const frame = (width: number, height: number) => ({ width, height }) as ImageBitmap;
  try {
    const { container } = render(() =>
      createComponent(WebViewPopoverBackdrop, {
        paneRect: null,
        popoverUnscaledRect: null,
        get bitmap() {
          return bitmap();
        },
        onCanvasReady: (canvas) => {
          if (canvas) Object.defineProperty(canvas, 'getContext', { value: getContext });
        },
      }),
    );
    expect(container.querySelector('canvas')).not.toBeNull();
    setBitmap(frame(80, 60));
    flush();
    expect(drawImage).toHaveBeenCalledTimes(1);

    clearRect.mockClear();
    setBitmap(null);
    flush();
    expect(clearRect.mock.calls).toEqual([[0, 0, 80, 60]]);

    drawImage.mockImplementationOnce(() => {
      throw new DOMException('The image source is detached', 'InvalidStateError');
    });
    expect(() => {
      setBitmap(frame(80, 60));
      flush();
    }).not.toThrow();
    expect(drawImage).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
  }
});
