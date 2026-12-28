import type {
  BrowserMenuAnchor,
  BrowserMenuEntry,
  BrowserMenuEvent,
  BrowserMenuTheme,
} from '@usagii/shared';
import type { BrowserCdp } from '../preview/isolated-world';
import {
  buildTier1MenuCloseExpression,
  buildTier1MenuMountExpression,
} from './menu-overlay-script';

export { buildTier1MenuCloseExpression, buildTier1MenuMountExpression };

/** Dedicated isolated world name for Tier 1 browser chrome overlays. */
export const URA_CHROME_OVERLAY_WORLD = 'ura_chrome_overlay';

/** Scoped `Runtime.addBinding` callback name registered inside `ura_chrome_overlay`. */
export const URA_OVERLAY_EMIT_BINDING = '__ura_overlay_emit';

export interface OpenBrowserMenuInput {
  readonly tabId: string;
  readonly menuToken: number;
  readonly anchor: BrowserMenuAnchor;
  readonly items: readonly BrowserMenuEntry[];
  readonly theme: BrowserMenuTheme;
  readonly ariaLabel: string;
  readonly initialFocus?: 'first' | 'last' | 'none';
}

export interface BrowserMenuOverlayPorts {
  readonly connect: (tabId: string) => Promise<BrowserCdp>;
  /** True while an agent holds the tab: its input could click the menu, and the user's would end its run. */
  readonly isAgentHeld?: (tabId: string) => boolean;
  readonly onEvent: (event: BrowserMenuEvent) => void;
}

interface ActiveMenuSession {
  readonly tabId: string;
  readonly menuToken: number;
  readonly allowedIds: ReadonlySet<string>;
}

interface FrameTreeResult {
  readonly frameTree?: {
    readonly frame?: {
      readonly id?: string;
    };
  };
}

/**
 * @primitive BrowserMenuOverlayController
 * @invariants
 * - Hosts Tier 1 top-layer (`popover="manual"`) Closed Shadow DOM menus inside a preview tab's
 *   dedicated CDP isolated world (`ura_chrome_overlay`) using `BrowserAgentService`'s single CDP
 *   connection and one scoped binding (`__ura_overlay_emit`).
 * - Security: tracks per-tab `{ menuToken, allowedIds }` and rejects any binding callback whose
 *   `menuToken` is stale or whose `itemId` is not in the exact allowlist sent at open time.
 * - Opens and closes run one after another per tab, so a close never overtakes the open it belongs to; a
 *   close for an older `menuToken` leaves a newer menu alone.
 * - Never open while an agent holds the tab. Only trusted input drives the menu.
 * - Auto-dismisses immediately on `Page.frameNavigated`, renderer disconnect, tab close, or agent control.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-menu-overlay.test.ts`
 */
export class BrowserMenuOverlayController {
  readonly bindingName = URA_OVERLAY_EMIT_BINDING;
  private readonly activeByTab = new Map<string, ActiveMenuSession>();
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly ports: BrowserMenuOverlayPorts) {}

  isOpen(tabId: string): boolean {
    return this.activeByTab.has(tabId);
  }

  getActiveToken(tabId: string): number | null {
    return this.activeByTab.get(tabId)?.menuToken ?? null;
  }

  private enqueue<T>(tabId: string, run: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(tabId) ?? Promise.resolve()).then(run);
    this.tails.set(tabId, next);
    const settle = (): void => {
      if (this.tails.get(tabId) === next) this.tails.delete(tabId);
    };
    next.then(settle, settle);
    return next;
  }

  open(input: OpenBrowserMenuInput): Promise<{ ok: boolean; reason?: string }> {
    return this.enqueue(input.tabId, () => this.mount(input));
  }

  /** Closes the tab's menu. With a `menuToken`, only the menu opened under that token. */
  close(tabId: string, menuToken?: number): Promise<{ ok: boolean }> {
    return this.enqueue(tabId, async () => {
      const active = this.activeByTab.get(tabId);
      if (active && (menuToken === undefined || active.menuToken === menuToken)) {
        this.activeByTab.delete(tabId);
        await this.unmount(tabId);
      }
      return { ok: true };
    });
  }

  private async mount(input: OpenBrowserMenuInput): Promise<{ ok: boolean; reason?: string }> {
    const allowedIds = new Set<string>();
    for (const entry of input.items) {
      if ((entry.kind === 'item' || entry.kind === 'radio') && !entry.disabled) {
        allowedIds.add(entry.id);
      }
    }

    let cdp: BrowserCdp;
    try {
      cdp = await this.ports.connect(input.tabId);
    } catch {
      return { ok: false, reason: 'cdp_unavailable' };
    }

    try {
      const frameTree = await cdp.callCdp<FrameTreeResult>('Page.getFrameTree');
      const mainFrameId = frameTree.frameTree?.frame?.id;
      if (!mainFrameId) return { ok: false, reason: 'no_main_frame' };

      await cdp.callCdp('Runtime.addBinding', {
        name: this.bindingName,
        executionContextName: URA_CHROME_OVERLAY_WORLD,
      });

      const { executionContextId } = await cdp.callCdp<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        {
          frameId: mainFrameId,
          worldName: URA_CHROME_OVERLAY_WORLD,
          grantUniveralAccess: false,
        },
      );

      if (this.ports.isAgentHeld?.(input.tabId)) return { ok: false, reason: 'agent_in_control' };
      this.activeByTab.set(input.tabId, {
        tabId: input.tabId,
        menuToken: input.menuToken,
        allowedIds,
      });

      const expression = buildTier1MenuMountExpression({
        bindingName: this.bindingName,
        menuToken: input.menuToken,
        anchor: input.anchor,
        items: input.items,
        theme: input.theme,
        ariaLabel: input.ariaLabel,
        initialFocus: input.initialFocus ?? 'first',
      });

      const evalReply = await cdp.callCdp<{
        result?: { value?: { ok?: boolean; reason?: string } };
      }>('Runtime.evaluate', {
        expression,
        contextId: executionContextId,
        returnByValue: true,
      });

      const value = evalReply.result?.value;
      if (!value?.ok) {
        if (this.activeByTab.get(input.tabId)?.menuToken === input.menuToken) {
          this.activeByTab.delete(input.tabId);
        }
        return { ok: false, reason: value?.reason ?? 'mount_failed' };
      }

      return { ok: true };
    } catch {
      if (this.activeByTab.get(input.tabId)?.menuToken === input.menuToken) {
        this.activeByTab.delete(input.tabId);
      }
      return { ok: false, reason: 'cdp_failed' };
    }
  }

  private async unmount(tabId: string): Promise<void> {
    try {
      const cdp = await this.ports.connect(tabId);
      const frameTree = await cdp.callCdp<FrameTreeResult>('Page.getFrameTree');
      const mainFrameId = frameTree.frameTree?.frame?.id;
      if (!mainFrameId) return;

      const { executionContextId } = await cdp.callCdp<{ executionContextId: number }>(
        'Page.createIsolatedWorld',
        {
          frameId: mainFrameId,
          worldName: URA_CHROME_OVERLAY_WORLD,
          grantUniveralAccess: false,
        },
      );

      await cdp.callCdp('Runtime.evaluate', {
        expression: buildTier1MenuCloseExpression(),
        contextId: executionContextId,
        returnByValue: true,
      });
    } catch {
      // Best-effort cleanup when tab is already gone or navigated.
    }
  }

  /**
   * Handles a `Runtime.bindingCalled` payload from `__ura_overlay_emit`.
   * Validates `menuToken` and `itemId` against the exact open-time allowlist.
   */
  onBinding(tabId: string, rawPayload: unknown): boolean {
    if (typeof rawPayload !== 'string') return false;
    const active = this.activeByTab.get(tabId);
    if (!active) return false;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== 'object') return false;
    const rec = parsed as Record<string, unknown>;

    if (rec.menuToken !== active.menuToken) {
      return false;
    }

    if (rec.kind === 'select') {
      if (typeof rec.itemId !== 'string' || !active.allowedIds.has(rec.itemId)) {
        return false;
      }
      this.activeByTab.delete(tabId);
      this.ports.onEvent({
        tabId,
        menuToken: active.menuToken,
        kind: 'select',
        itemId: rec.itemId,
        restoreFocus: rec.restoreFocus === true,
      });
      return true;
    }

    if (rec.kind === 'dismiss') {
      this.activeByTab.delete(tabId);
      const reason =
        typeof rec.reason === 'string' && rec.reason.length > 0 && rec.reason.length <= 64
          ? rec.reason
          : 'dismissed';
      this.ports.onEvent({
        tabId,
        menuToken: active.menuToken,
        kind: 'dismiss',
        reason,
        restoreFocus: rec.restoreFocus === true,
      });
      return true;
    }

    return false;
  }

  onNavigated(tabId: string): void {
    this.dismissForLifecycle(tabId, 'navigated');
  }

  onDisconnected(tabId: string): void {
    this.dismissForLifecycle(tabId, 'disconnected');
  }

  onTabClosed(tabId: string): void {
    this.dismissForLifecycle(tabId, 'tab_closed');
  }

  /** An agent took the tab: take the menu off the page before its input can reach it. */
  onAgentHeld(tabId: string): void {
    if (!this.activeByTab.has(tabId)) return;
    this.dismissForLifecycle(tabId, 'agent_in_control');
    void this.enqueue(tabId, () => this.unmount(tabId));
  }

  private dismissForLifecycle(tabId: string, reason: string): void {
    const active = this.activeByTab.get(tabId);
    if (!active) return;
    this.activeByTab.delete(tabId);
    this.ports.onEvent({
      tabId,
      menuToken: active.menuToken,
      kind: 'dismiss',
      reason,
      restoreFocus: false,
    });
  }
}
