import { type Message, PROTOCOL_VERSION } from '@usagii/shared';
import type { BrowserAgentService } from './preview/browser-agent-service';

type BrowserOverlayInbound = Extract<
  Message,
  {
    type:
      | 'browser.annotation.set'
      | 'browser.menu.open'
      | 'browser.menu.close'
      | 'browser.page.probe'
      | 'browser.overlay.park';
  }
>;

const BROWSER_OVERLAY_TYPES: ReadonlySet<string> = new Set([
  'browser.annotation.set',
  'browser.menu.open',
  'browser.menu.close',
  'browser.page.probe',
  'browser.overlay.park',
]);

export function isBrowserOverlayMessage(msg: Message): msg is BrowserOverlayInbound {
  return BROWSER_OVERLAY_TYPES.has(msg.type);
}

/** Dispatches browser annotation, Tier 1 menu, page-probe, and parked-refresh IPC requests. */
export async function handleBrowserOverlayMessage(
  msg: BrowserOverlayInbound,
  browserAgent: BrowserAgentService | undefined,
): Promise<Message> {
  if (msg.type === 'browser.annotation.set') {
    const { tabId, ...request } = msg.payload;
    const off = { tabId, mode: 'off', pinned: false, reason: 'tab_unavailable' } as const;
    const payload = (await browserAgent?.setAnnotation(tabId, request)) ?? off;
    return { v: PROTOCOL_VERSION, id: msg.id, type: 'browser.annotation.state', payload };
  }
  if (msg.type === 'browser.menu.open') {
    const res = (await browserAgent?.overlays.openMenu(msg.payload)) ?? {
      ok: false,
      reason: 'service_unavailable',
    };
    return {
      v: PROTOCOL_VERSION,
      id: msg.id,
      type: 'browser.menu.ack',
      payload: {
        ok: res.ok,
        tabId: msg.payload.tabId,
        menuToken: msg.payload.menuToken,
        ...(res.reason ? { reason: res.reason } : {}),
      },
    };
  }
  if (msg.type === 'browser.menu.close') {
    const res = (await browserAgent?.overlays.closeMenu(
      msg.payload.tabId,
      msg.payload.menuToken,
    )) ?? { ok: true };
    return {
      v: PROTOCOL_VERSION,
      id: msg.id,
      type: 'browser.menu.ack',
      payload: {
        ok: res.ok,
        tabId: msg.payload.tabId,
        ...(msg.payload.menuToken !== undefined ? { menuToken: msg.payload.menuToken } : {}),
      },
    };
  }
  if (msg.type === 'browser.page.probe') {
    const payload = (await browserAgent?.overlays.probePageState(msg.payload.tabId)) ?? {
      tabId: msg.payload.tabId,
      cdpReady: false,
      isHtmlDocument: false,
      isDeviceEmulated: false,
      pageZoom: 1,
    };
    return { v: PROTOCOL_VERSION, id: msg.id, type: 'browser.page.state', payload };
  }
  browserAgent?.overlays.setTabParked(msg.payload.tabId, msg.payload.parked);
  return { v: PROTOCOL_VERSION, id: msg.id, type: 'browser.overlay.ack', payload: { ok: true } };
}
