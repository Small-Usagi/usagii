import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { trackSeparateWindow } from '../src/lib/own-window';
import { createSyncedSignal } from '../src/lib/sync-signal';
import {
  getSurfaceIntersection,
  registerOverlayBounds,
  resetOverlayBoundsRegistry,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import {
  ActiveWebViewRects,
  acquireSurfaceParkReason,
  resetSurfaceParkReasons,
  WebView2Surface,
} from '../src/primitives/webview-surface';

afterEach(() => {
  cleanup();
  resetOverlayBoundsRegistry();
  ActiveWebViewRects.reset();
  resetSurfaceParkReasons();
  document.body.innerHTML = '';
});

describe('WebView2Surface (SwapStateMachine + ActiveWebViewRects)', () => {
  test('registers live DOMRect in ActiveWebViewRects and removes it on unmount', () => {
    const { container, unmount } = render(() => (
      <WebView2Surface surfaceId="pane-right-1" targetLabel="preview-0" active />
    ));
    flush();

    const host = container.querySelector<HTMLDivElement>('[data-webview2-surface="pane-right-1"]');
    expect(host).not.toBeNull();
    expect(host?.getAttribute('data-webview2-mode')).toBe('native');

    unmount();
    expect(ActiveWebViewRects.get('pane-right-1')).toBeNull();
  });

  test('parks via SwapStateMachine with 1x CapturePreview + SetIsVisible (zero cutouts, zero screencast)', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevBitmap = globalThis.createImageBitmap;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    const closedBitmaps: number[] = [];

    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') {
          return new Uint8Array([137, 80, 78, 71]).buffer;
        }
        if (cmd === 'webview2_bridge_set_visible') {
          return true;
        }
        return undefined;
      },
    };
    globalThis.createImageBitmap = (async () =>
      ({
        width: 400,
        height: 300,
        close: () => closedBitmaps.push(1),
      }) as unknown as ImageBitmap) as typeof createImageBitmap;

    try {
      const { container, unmount } = render(() => (
        <WebView2Surface surfaceId="pane-swap" targetLabel="preview-0" active />
      ));
      flush();

      const canvas = container.querySelector('canvas');
      expect(canvas).not.toBeNull();
      if (canvas) {
        Object.defineProperty(canvas, 'getContext', {
          value: () => ({
            fillStyle: '',
            fillRect: () => {},
            drawImage: () => {},
          }),
        });
      }

      const releasePark = acquireSurfaceParkReason('pane-swap', 'menu:more-options');
      flush();

      await waitFor(() => {
        expect(
          calls.some((c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === false),
        ).toBe(true);
      });

      // Zero cutouts, zero screencast!
      expect(calls.some((c) => c.cmd === 'webview2_bridge_set_cutouts')).toBe(false);
      expect(calls.some((c) => c.cmd === 'webview2_bridge_start_screencast')).toBe(false);
      expect(calls.some((c) => c.cmd === 'webview2_bridge_capture_frame')).toBe(true);
      expect(closedBitmaps.length).toBeGreaterThanOrEqual(1);

      // Release -> restores put_IsVisible(true).
      releasePark();
      flush();
      await waitFor(() => {
        expect(
          calls.some((c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === true),
        ).toBe(true);
      });

      unmount();
    } finally {
      if (prevTauri === undefined) Reflect.deleteProperty(win, '__TAURI_INTERNALS__');
      else win.__TAURI_INTERNALS__ = prevTauri;
      if (prevBitmap === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap');
      else globalThis.createImageBitmap = prevBitmap;
    }
  });

  test('takes keyboard focus from the page only when the app does not already have it', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const calls: string[] = [];
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        calls.push(cmd);
        return cmd === 'webview2_bridge_capture_frame' ? new ArrayBuffer(0) : true;
      },
    };
    const parkWithFocus = async (appHasFocus: boolean): Promise<boolean> => {
      calls.length = 0;
      Object.defineProperty(document, 'hasFocus', { value: () => appHasFocus, configurable: true });
      const surfaceId = `pane-focus-${appHasFocus}`;
      const { unmount } = render(() => (
        <WebView2Surface surfaceId={surfaceId} targetLabel="preview-0" active />
      ));
      flush();
      const release = acquireSurfaceParkReason(surfaceId, 'menu:tab');
      flush();
      await waitFor(() => expect(calls).toContain('webview2_bridge_capture_frame'));
      release();
      unmount();
      return calls.includes('preview_focus');
    };

    try {
      // Focusing the window again would blur it for a moment and close the menu that is opening.
      expect(await parkWithFocus(true)).toBe(false);
      expect(await parkWithFocus(false)).toBe(true);
      // Nor when the user is in a separate window: that would pull them out of it.
      const separate = { closed: false, document: { hasFocus: () => true } } as unknown as Window;
      const untrack = trackSeparateWindow(separate);
      expect(await parkWithFocus(false)).toBe(false);
      untrack();
    } finally {
      Reflect.deleteProperty(document, 'hasFocus');
      if (prevTauri === undefined) Reflect.deleteProperty(win, '__TAURI_INTERNALS__');
      else win.__TAURI_INTERNALS__ = prevTauri;
    }
  });

  test('ignores a menu in a separate window that sits at the same coordinates', () => {
    const rect = (left: number, top: number, right: number, bottom: number): DOMRect =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;
    const menuIn = (doc: Document): HTMLElement => {
      const menu = doc.createElement('div');
      doc.body.append(menu);
      menu.getBoundingClientRect = () => rect(10, 10, 110, 110);
      return menu;
    };
    const page = rect(0, 0, 400, 300);
    const other = document.implementation.createHTMLDocument('separate window');
    registerOverlayBounds({ kind: 'popover', element: menuIn(other) });
    expect(getSurfaceIntersection(page).active).toBe(false);
    registerOverlayBounds({ kind: 'popover', element: menuIn(document) });
    expect(getSurfaceIntersection(page).intersectingIds.size).toBe(1);
  });

  test('parks on full-screen modal registration and cleans up on modal close', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') return new ArrayBuffer(0);
        return true;
      },
    };

    try {
      const { unmount } = render(() => (
        <WebView2Surface surfaceId="pane-modal" targetLabel="preview-0" active />
      ));
      flush();

      const unregModal = registerOverlayBounds({ id: 'modal-1', kind: 'modal', element: null });
      flush();

      await waitFor(() => {
        expect(
          calls.some((c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === false),
        ).toBe(true);
      });

      unregModal();
      flush();
      await waitFor(() => {
        expect(
          calls.some((c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === true),
        ).toBe(true);
      });
      unmount();
    } finally {
      if (prevTauri === undefined) Reflect.deleteProperty(win, '__TAURI_INTERNALS__');
      else win.__TAURI_INTERNALS__ = prevTauri;
    }
  });

  test('a tab switch while parked hides the new tab too, and restores that one', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const visible: Array<[unknown, unknown, number]> = [];
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
        if (cmd === 'webview2_bridge_capture_frame') return new ArrayBuffer(0);
        if (cmd === 'webview2_bridge_set_visible') {
          visible.push([args.targetLabel, args.visible, Number(args.generation)]);
        }
        return true;
      },
    };
    try {
      const [target, setTarget] = createSyncedSignal('preview-0');
      const swaps: boolean[] = [];
      const { container, unmount } = render(() => (
        <WebView2Surface
          surfaceId="pane-tabs"
          targetLabel={target()}
          active
          onSwapActiveChange={(swapped) => swaps.push(swapped)}
        />
      ));
      flush();
      const release = registerOverlayBounds({ id: 'modal-1', kind: 'modal', element: null });
      flush();
      await waitFor(() => expect(visible.at(-1)?.slice(0, 2)).toEqual(['preview-0', false]));

      setTarget('preview-1');
      flush();
      await waitFor(() => expect(visible.at(-1)?.slice(0, 2)).toEqual(['preview-1', false]));

      release();
      flush();
      // Layers below the native view stay hidden until it is drawn again.
      expect(container.querySelector('[data-webview2-mode="restoring"]')).not.toBeNull();
      expect(swaps.at(-1)).toBe(true);
      await waitFor(() => expect(visible.at(-1)?.slice(0, 2)).toEqual(['preview-1', true]));
      await waitFor(() => expect(swaps.at(-1)).toBe(false));

      const generations = visible.map(([, , generation]) => generation);
      expect(generations).toEqual([...generations].sort((a, b) => a - b));
      expect(generations[0]).toBeGreaterThan(1_000_000);
      unmount();
    } finally {
      if (prevTauri === undefined) Reflect.deleteProperty(win, '__TAURI_INTERNALS__');
      else win.__TAURI_INTERNALS__ = prevTauri;
    }
  });
});
