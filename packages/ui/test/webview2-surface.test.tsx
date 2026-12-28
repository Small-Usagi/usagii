import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import {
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
      expect(calls.some((c) => c.cmd === 'preview_focus' && c.args.target === 'main')).toBe(true);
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
});
