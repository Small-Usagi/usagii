import { type PushFrameBus, subscribeReplaySafe } from './push-bus';
import type { EngineTransport, PayloadOf } from './transport';

export interface BrowserOverlayIpc {
  setBrowserAnnotation?(
    input: PayloadOf<'browser.annotation.set'>,
  ): Promise<PayloadOf<'browser.annotation.state'>>;
  subscribeBrowserAnnotations?(listener: {
    readonly onState: (payload: PayloadOf<'browser.annotation.state'>) => void;
    readonly onCreated: (payload: PayloadOf<'browser.annotation.created'>) => void;
  }): () => void;
  openBrowserMenu?(input: PayloadOf<'browser.menu.open'>): Promise<PayloadOf<'browser.menu.ack'>>;
  closeBrowserMenu?(input: PayloadOf<'browser.menu.close'>): Promise<PayloadOf<'browser.menu.ack'>>;
  probeBrowserPage?(tabId: string): Promise<PayloadOf<'browser.page.state'>>;
  setBrowserOverlayParked?(
    tabId: string,
    parked: boolean,
  ): Promise<PayloadOf<'browser.overlay.ack'>>;
  subscribeBrowserMenuEvents?(
    listener: (payload: PayloadOf<'browser.menu.event'>) => void,
  ): () => void;
  subscribeBrowserOverlayFrames?(
    listener: (payload: PayloadOf<'browser.overlay.frame'>) => void,
  ): () => void;
}

export function createBrowserOverlayIpc(
  transport: EngineTransport,
  pushBus: PushFrameBus,
): Required<BrowserOverlayIpc> {
  const { request } = transport;
  return {
    setBrowserAnnotation(input) {
      return request('browser.annotation.set', input, 'browser.annotation.state');
    },
    subscribeBrowserAnnotations(listener) {
      return subscribeReplaySafe(
        pushBus,
        ['browser.annotation.state', 'browser.annotation.created'],
        (msg) => {
          if (msg.type === 'browser.annotation.state') listener.onState(msg.payload);
          else if (msg.type === 'browser.annotation.created') listener.onCreated(msg.payload);
        },
      );
    },
    openBrowserMenu(input) {
      return request('browser.menu.open', input, 'browser.menu.ack');
    },
    closeBrowserMenu(input) {
      return request('browser.menu.close', input, 'browser.menu.ack');
    },
    probeBrowserPage(tabId) {
      return request('browser.page.probe', { tabId }, 'browser.page.state');
    },
    setBrowserOverlayParked(tabId, parked) {
      return request('browser.overlay.park', { tabId, parked }, 'browser.overlay.ack');
    },
    subscribeBrowserMenuEvents(listener) {
      return pushBus.subscribe('browser.menu.event', (msg) => {
        listener(msg.payload);
      });
    },
    subscribeBrowserOverlayFrames(listener) {
      return pushBus.subscribe('browser.overlay.frame', (msg) => {
        listener(msg.payload);
      });
    },
  };
}
