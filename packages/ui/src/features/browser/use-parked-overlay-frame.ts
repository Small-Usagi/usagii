import { type Accessor, createEffect, createSignal } from 'solid-js';
import type { BrowserOverlayIpc } from '../../lib/engine-ipc/browser-overlay';
import type { WebView2RefreshedFrame } from '../../primitives/webview-surface';

/**
 * Coordinates Tier 3 / Modal parked state with `BrowserAgentService` and receives optional
 * single-frame post-action `Page.captureScreenshot` pushes while parked.
 */
export function createParkedOverlayFrame(options: {
  readonly ipc: Accessor<BrowserOverlayIpc | undefined>;
  readonly tabId: Accessor<string | null>;
  readonly parked: Accessor<boolean>;
}): Accessor<WebView2RefreshedFrame | null> {
  const [frame, setFrame] = createSignal<WebView2RefreshedFrame | null>(null);

  createEffect(
    () => ({ ipc: options.ipc(), tabId: options.tabId(), parked: options.parked() }),
    ({ ipc, tabId, parked }) => {
      if (!parked) setFrame(null);
      if (!ipc || !tabId) return undefined;
      void ipc.setBrowserOverlayParked?.(tabId, parked)?.catch(() => undefined);
      if (!parked || !ipc.subscribeBrowserOverlayFrames) return undefined;
      return ipc.subscribeBrowserOverlayFrames((payload) => {
        if (payload.tabId !== tabId) return;
        setFrame({ mimeType: payload.mimeType, data: payload.data });
      });
    },
  );

  return frame;
}

export function buildBrowserOverflowLabels(
  b: (key: string) => string,
  device: string,
  deviceRotate: string,
) {
  return {
    menu: b('menu'),
    devtools: b('devtools'),
    zoomIn: b('zoomIn'),
    zoomOut: b('zoomOut'),
    zoomReset: b('zoomReset'),
    hardReload: b('hardReload'),
    clearData: b('clearData'),
    clearDataNote: b('clearDataNote'),
    find: b('find'),
    theme: b('theme'),
    themeLight: b('themeLight'),
    themeDark: b('themeDark'),
    themeSystem: b('themeSystem'),
    device,
    deviceRotate,
    openExternal: b('openExternal'),
  };
}

export function buildBrowserControlLabels(b: (key: string) => string) {
  return {
    group: b('control.group'),
    agent: b('control.agent'),
    human: b('control.human'),
    credential: b('control.credential'),
    takeOver: b('control.takeOver'),
    handBack: b('control.handBack'),
    stop: b('control.stop'),
  };
}
