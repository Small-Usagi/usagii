import type { BrowserControlMode, BrowserMenuEvent, BrowserPageState } from '@usagii/shared';
import {
  BrowserMenuOverlayController,
  type OpenBrowserMenuInput,
  URA_CHROME_OVERLAY_WORLD,
} from '../browser/menu-overlay';
import type { BrowserCdp } from './isolated-world';

export interface BrowserOverlayBridgePorts {
  readonly controlMode: (tabId: string) => BrowserControlMode;
  readonly isDeviceEmulated: (tabId: string) => boolean;
  readonly connect: (tabId: string) => Promise<BrowserCdp>;
  readonly onMenuEvent: (event: BrowserMenuEvent) => void;
  readonly onOverlayFrame: (frame: {
    readonly tabId: string;
    readonly mimeType: 'image/png' | 'image/jpeg';
    readonly data: string;
  }) => void;
}

interface PageProbeResult {
  readonly isHtml?: boolean;
  readonly zoom?: number;
}

const isAgentHeld = (mode: BrowserControlMode): boolean =>
  mode === 'agent' || mode === 'credential_fill';

const PAGE_PROBE_EXPRESSION = `(() => {
  const href = String(location.href || '');
  const disallowed = !href || href === 'about:blank' || href.startsWith('chrome-error://') || href.startsWith('edge://');
  const ct = String(document.contentType || '').toLowerCase();
  const isHtml = !disallowed && (ct === 'text/html' || ct === 'application/xhtml+xml');
  const zoom = typeof visualViewport !== 'undefined' && visualViewport && Number.isFinite(visualViewport.scale) && visualViewport.scale > 0
    ? visualViewport.scale
    : 1;
  return { isHtml, zoom };
})()`;

/**
 * @primitive BrowserOverlayBridge
 * @invariants
 * - Coordinates Tier 1 isolated-world menus (`BrowserMenuOverlayController`), live page
 *   eligibility probes (`browser.page.probe`), and single-frame post-action `Page.captureScreenshot`
 *   refreshes while a tab is Tier-3 parked.
 * - Reuses `BrowserAgentService`'s single per-tab CDP connection (zero extra CDP clients, zero
 *   `Page.startScreencast` streams).
 * - Parked-tab refresh is generation-fenced and throttled to at most 1 in-flight capture per tab.
 * @consumers `BrowserAgentService`, `pipe-browser-handlers.ts`
 */
export class BrowserOverlayBridge {
  readonly menu: BrowserMenuOverlayController;
  private readonly parkedTabs = new Set<string>();
  private readonly parkGenByTab = new Map<string, number>();
  private readonly refreshInFlight = new Set<string>();

  constructor(private readonly ports: BrowserOverlayBridgePorts) {
    this.menu = new BrowserMenuOverlayController({
      connect: (tabId) => this.ports.connect(tabId),
      isAgentHeld: (tabId) => isAgentHeld(this.ports.controlMode(tabId)),
      onEvent: (event) => this.ports.onMenuEvent(event),
    });
  }

  get bindingName(): string {
    return this.menu.bindingName;
  }

  openMenu(input: OpenBrowserMenuInput): Promise<{ ok: boolean; reason?: string }> {
    return this.menu.open(input);
  }

  closeMenu(tabId: string, menuToken?: number): Promise<{ ok: boolean }> {
    return this.menu.close(tabId, menuToken);
  }

  onBinding(tabId: string, payload: unknown): boolean {
    return this.menu.onBinding(tabId, payload);
  }

  onAgentControl(tabId: string, mode: BrowserControlMode): void {
    if (isAgentHeld(mode)) this.menu.onAgentHeld(tabId);
  }

  onNavigated(tabId: string): void {
    this.menu.onNavigated(tabId);
  }

  onDisconnected(tabId: string): void {
    this.menu.onDisconnected(tabId);
    this.parkedTabs.delete(tabId);
    this.refreshInFlight.delete(tabId);
  }

  onTabClosed(tabId: string): void {
    this.menu.onTabClosed(tabId);
    this.parkedTabs.delete(tabId);
    this.parkGenByTab.delete(tabId);
    this.refreshInFlight.delete(tabId);
  }

  /** Marks whether a tab's native WebView2 is currently parked behind a Tier 3 / Modal `<canvas>`. */
  setTabParked(tabId: string, parked: boolean): void {
    const nextGen = (this.parkGenByTab.get(tabId) ?? 0) + 1;
    this.parkGenByTab.set(tabId, nextGen);
    if (parked) {
      this.parkedTabs.add(tabId);
    } else {
      this.parkedTabs.delete(tabId);
      this.refreshInFlight.delete(tabId);
    }
  }

  isTabParked(tabId: string): boolean {
    return this.parkedTabs.has(tabId);
  }

  /** Probes live page eligibility for Tier 1 routing (`cdpReady`, `isHtmlDocument`, `isDeviceEmulated`, `pageZoom`). */
  async probePageState(tabId: string): Promise<BrowserPageState> {
    const isDeviceEmulated = this.ports.isDeviceEmulated(tabId);
    // While an agent holds the tab, menus stay out of the page (see `BrowserMenuOverlayController`).
    if (isAgentHeld(this.ports.controlMode(tabId))) {
      return {
        tabId,
        cdpReady: false,
        isHtmlDocument: false,
        isDeviceEmulated,
        pageZoom: 1,
      };
    }

    try {
      const cdp = await this.ports.connect(tabId);
      const { frameTree } = await cdp.callCdp<{ frameTree?: { frame?: { id?: string } } }>(
        'Page.getFrameTree',
      );
      const mainFrameId = frameTree?.frame?.id;
      if (!mainFrameId) {
        return { tabId, cdpReady: false, isHtmlDocument: false, isDeviceEmulated, pageZoom: 1 };
      }
      const { executionContextId } = await cdp.callCdp<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        {
          frameId: mainFrameId,
          worldName: URA_CHROME_OVERLAY_WORLD,
          grantUniveralAccess: false,
        },
      );
      const reply = await cdp.callCdp<{ result?: { value?: PageProbeResult } }>(
        'Runtime.evaluate',
        {
          expression: PAGE_PROBE_EXPRESSION,
          contextId: executionContextId,
          returnByValue: true,
        },
      );
      const val = reply.result?.value;
      const zoom =
        typeof val?.zoom === 'number' && Number.isFinite(val.zoom) && val.zoom > 0 ? val.zoom : 1;
      return {
        tabId,
        cdpReady: true,
        isHtmlDocument: val?.isHtml === true,
        isDeviceEmulated,
        pageZoom: zoom,
      };
    } catch {
      return {
        tabId,
        cdpReady: false,
        isHtmlDocument: false,
        isDeviceEmulated,
        pageZoom: 1,
      };
    }
  }

  /**
   * Optional single-frame post-action CDP `Page.captureScreenshot` refresh while a tab is parked.
   * Throttled to max 1 in-flight capture per tab and fenced by `parkGen`.
   */
  notifyMutated(tabId: string): void {
    if (!this.parkedTabs.has(tabId) || this.refreshInFlight.has(tabId)) return;
    const expectedGen = this.parkGenByTab.get(tabId) ?? 0;
    this.refreshInFlight.add(tabId);

    void this.ports
      .connect(tabId)
      .then((cdp) =>
        cdp.callCdp<{ data?: string }>('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 80,
          fromSurface: true,
        }),
      )
      .then((res) => {
        if (!this.parkedTabs.has(tabId)) return;
        if ((this.parkGenByTab.get(tabId) ?? 0) !== expectedGen) return;
        if (typeof res?.data === 'string' && res.data.length > 0) {
          this.ports.onOverlayFrame({
            tabId,
            mimeType: 'image/jpeg',
            data: res.data,
          });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.refreshInFlight.delete(tabId);
      });
  }
}
