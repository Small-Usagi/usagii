import type { BrowserMenuEntry } from '@usagii/shared';
import { createEffect, createSignal, flush, onCleanup } from 'solid-js';
import type { BrowserOverlayIpc } from '../../lib/engine-ipc/browser-overlay';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { LAYOUT_MOTION_START_EVENT } from '../../primitives/motion/animate';
import {
  ActiveWebViewRects,
  acquireSurfaceParkReason,
  type BrowserMenuTierDecision,
  readComputedBrowserMenuTheme,
  resolveBrowserMenuTier,
} from '../../primitives/webview-surface';
import { isTauriRuntime } from '../../primitives/webview-surface/scale-factor';
import type { BrowserOverflowLabels } from './BrowserOverflowMenu';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;
const DEFAULT_MENU_SIZE = { width: 200, height: 280 } as const;
const WINDOW_PAD_PX = 8;
let nextMenuToken = 1;

/** The in-page menu now open: closing it must name the tab it was opened in, not the active one. */
interface OpenTier1Menu {
  readonly tabId: string;
  readonly menuToken: number;
}

/** Resting height of the SolidJS menu for `entries` (rows, dividers and headings plus their gaps), in CSS px. */
export function estimateMenuHeight(entries: readonly BrowserMenuEntry[]): number {
  const rows = { item: 38, radio: 38, separator: 13, section: 28 } as const;
  return entries.reduce((height, entry) => height + rows[entry.kind], 10);
}

/** Moves OS keyboard focus between the shell (`"main"`) and a tab's native view. */
function focusNativeView(target: string): void {
  if (!isTauriRuntime()) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('preview_focus', { target }))
    .catch(() => undefined);
}

export interface BrowserOverflowDeviceMenu {
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly value: string;
  readonly canRotate?: boolean;
  readonly onSelect: (id: string) => void;
  readonly onRotate: () => void;
}

/** Builds the serialized Tier 1 isolated-world menu entries matching the SolidJS menu rows. */
export function buildTier1OverflowEntries(input: {
  readonly labels: BrowserOverflowLabels;
  readonly narrow: boolean;
  readonly device?: BrowserOverflowDeviceMenu;
  readonly shortcuts: {
    readonly openExternal: string;
    readonly devtools: string;
    readonly zoomIn: string;
    readonly zoomOut: string;
    readonly zoomReset: string;
    readonly hardReload?: string;
    readonly find?: string;
  };
}): BrowserMenuEntry[] {
  const { labels, narrow, device, shortcuts } = input;
  const entries: BrowserMenuEntry[] = [
    {
      kind: 'item',
      id: 'openExternal',
      label: labels.openExternal,
      shortcut: shortcuts.openExternal,
    },
    { kind: 'separator' },
    { kind: 'item', id: 'devtools', label: labels.devtools, shortcut: shortcuts.devtools },
    { kind: 'separator' },
    { kind: 'item', id: 'zoomIn', label: labels.zoomIn, shortcut: shortcuts.zoomIn },
    { kind: 'item', id: 'zoomOut', label: labels.zoomOut, shortcut: shortcuts.zoomOut },
    { kind: 'item', id: 'zoomReset', label: labels.zoomReset, shortcut: shortcuts.zoomReset },
    { kind: 'separator' },
    {
      kind: 'item',
      id: 'hardReload',
      label: labels.hardReload,
      ...(shortcuts.hardReload ? { shortcut: shortcuts.hardReload } : {}),
    },
    {
      kind: 'item',
      id: 'find',
      label: labels.find,
      ...(shortcuts.find ? { shortcut: shortcuts.find } : {}),
    },
    { kind: 'item', id: 'clearData', label: labels.clearData, danger: true },
  ];
  if (narrow && device) {
    entries.push({ kind: 'separator' }, { kind: 'section', label: labels.device });
    for (const opt of device.options) {
      entries.push({
        kind: 'radio',
        id: `device:${opt.id}`,
        label: opt.label,
        checked: device.value === opt.id,
      });
    }
    entries.push({
      kind: 'item',
      id: 'device:rotate',
      label: labels.deviceRotate,
      disabled: device.canRotate === false,
    });
  }
  return entries;
}

/** Coordinates 3-tier routing, Tier 1 IPC/focus, Tier 3 SwapStateMachine parking, and dismiss triggers. */
export function createBrowserOverflowController(opts: {
  readonly session: () => PreviewTabSession;
  readonly surfaceId: () => string | undefined;
  readonly overlayIpc: () => BrowserOverlayIpc | undefined;
  readonly labels: () => BrowserOverflowLabels;
  readonly device: () => BrowserOverflowDeviceMenu | undefined;
  readonly onBeforeOpen: () => (() => void) | undefined;
  readonly buildTier1Entries: () => BrowserMenuEntry[];
  readonly runActionById: (id: string) => void;
  readonly getTriggerEl: () => HTMLButtonElement | undefined;
  readonly getRootEl: () => HTMLDivElement | undefined;
  readonly getMenuEl: () => HTMLDivElement | undefined;
  readonly getItems: () => HTMLButtonElement[];
  readonly setActiveItem: (btn: HTMLButtonElement | undefined) => void;
}) {
  const [decision, setDecision] = createSignal<BrowserMenuTierDecision | null>(null);
  const [tier1Menu, setTier1Menu] = createSignal<OpenTier1Menu | null>(null);
  const [solidMaxHeight, setSolidMaxHeight] = createSignal<number>(DEFAULT_MENU_SIZE.height);
  let openTier1: OpenTier1Menu | null = null;
  let closedByPress = false;
  let openSeq = 0;

  const isOpen = () => decision() !== null;
  const isSolidMenuOpen = () => {
    const d = decision();
    return d !== null && (d.tier === 2 || d.tier === 3);
  };
  const solidRect = () => {
    const d = decision();
    return d && (d.tier === 2 || d.tier === 3) ? d.rect : null;
  };
  const isTier3 = () => decision()?.tier === 3;
  const isTier1 = () => decision()?.tier === 1;

  function closeMenu(restoreFocus: boolean, notifyEngine = true): void {
    openSeq += 1;
    const inPage = openTier1;
    openTier1 = null;
    setDecision(null);
    setTier1Menu(null);
    opts.setActiveItem(undefined);
    if (notifyEngine && inPage) closeInPage(inPage);
    if (restoreFocus) {
      if (inPage) focusNativeView('main');
      opts.getTriggerEl()?.focus();
    }
  }

  function closeInPage(menu: OpenTier1Menu): void {
    void opts
      .overlayIpc()
      ?.closeBrowserMenu?.(menu)
      .catch(() => undefined);
  }

  /**
   * Pressing the trigger takes focus from the page, which dismisses an in-page menu before the click arrives.
   * So the press closes it and the click that follows does not open it again.
   */
  function pressTrigger(): void {
    closedByPress = openTier1 !== null;
    if (closedByPress) closeMenu(false);
  }

  function clickTrigger(): void {
    const handled = closedByPress;
    closedByPress = false;
    if (handled) return;
    if (isOpen()) closeMenu(false);
    else openMenu('none');
  }

  function openSolidMenu(
    nextDecision: Exclude<BrowserMenuTierDecision, { readonly tier: 1 }>,
    focusTarget: 'none' | 'first' | 'last',
  ): void {
    openTier1 = null;
    flush(() => {
      setTier1Menu(null);
      setDecision(nextDecision);
    });
    const target = opts.getItems().at(focusTarget === 'last' ? -1 : 0);
    opts.setActiveItem(target);
    if (focusTarget !== 'none') target?.focus();
  }

  function openMenu(focusTarget: 'none' | 'first' | 'last'): void {
    opts.onBeforeOpen()?.();
    const mySeq = ++openSeq;
    ActiveWebViewRects.refresh();
    const triggerRect = opts.getTriggerEl()?.getBoundingClientRect() ?? {
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    };
    const sid = opts.surfaceId();
    const paneRect = (sid ? ActiveWebViewRects.get(sid) : null) ?? triggerRect;
    const windowSize = {
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 800,
    };
    const activeWebViewRects = ActiveWebViewRects.getAll();
    const tab = opts.session().activeTab();
    const tabId = tab?.tabId ?? null;
    const fallbackZoom = tab?.zoom ?? 1;
    const dev = opts.device();
    const isEmulated = Boolean(dev && dev.value !== 'responsive');
    const ipc = opts.overlayIpc();

    const routeWith = (pageState: {
      readonly cdpReady: boolean;
      readonly isHtmlDocument: boolean;
      readonly isDeviceEmulated: boolean;
      readonly pageZoom: number;
    }): void => {
      if (mySeq !== openSeq) return;
      const items = opts.buildTier1Entries();
      const route = (height: number, cdpReady: boolean): BrowserMenuTierDecision =>
        resolveBrowserMenuTier({
          paneRect,
          triggerRect,
          windowSize,
          menuSize: { width: DEFAULT_MENU_SIZE.width, height },
          activeWebViewRects,
          pageState: { ...pageState, cdpReady },
        });
      const openOutsidePage = (): void => {
        if (mySeq !== openSeq) return;
        // The in-page menu scrolls inside the pane; this one is placed for its full height, up to the window's.
        const height = Math.max(
          120,
          Math.min(estimateMenuHeight(items), windowSize.height - WINDOW_PAD_PX * 2),
        );
        const outside = route(height, false);
        setSolidMaxHeight(height);
        if (outside.tier !== 1) openSolidMenu(outside, focusTarget);
      };
      const next = route(DEFAULT_MENU_SIZE.height, pageState.cdpReady);

      if (next.tier === 1 && tabId && ipc?.openBrowserMenu) {
        const token = nextMenuToken++;
        openTier1 = { tabId, menuToken: token };
        setDecision(next);
        setTier1Menu(openTier1);
        void ipc
          .openBrowserMenu({
            tabId,
            menuToken: token,
            anchor: next.anchor,
            items,
            theme: readComputedBrowserMenuTheme(),
            ariaLabel: opts.labels().menu,
            initialFocus: focusTarget,
          })
          .then((ack) => {
            if (mySeq !== openSeq) return;
            if (ack.ok) focusNativeView(tabId);
            else openOutsidePage();
          })
          .catch(openOutsidePage);
        return;
      }

      openOutsidePage();
    };

    if (tabId && ipc?.probeBrowserPage) {
      void ipc
        .probeBrowserPage(tabId)
        .then((s) =>
          routeWith({
            cdpReady: s.cdpReady,
            isHtmlDocument: s.isHtmlDocument,
            isDeviceEmulated: s.isDeviceEmulated || isEmulated,
            pageZoom: fallbackZoom !== 1 ? fallbackZoom : s.pageZoom,
          }),
        )
        .catch(() =>
          routeWith({
            cdpReady: false,
            isHtmlDocument: false,
            isDeviceEmulated: isEmulated,
            pageZoom: fallbackZoom,
          }),
        );
      return;
    }

    routeWith({
      cdpReady: false,
      isHtmlDocument: false,
      isDeviceEmulated: isEmulated,
      pageZoom: fallbackZoom,
    });
  }

  createEffect(
    () => ({ park: isTier3(), surfaceId: opts.surfaceId() }),
    ({ park, surfaceId }) => {
      if (!park || !surfaceId) return undefined;
      return acquireSurfaceParkReason(surfaceId, 'menu:more-options');
    },
  );

  createEffect(
    () => ({ menu: tier1Menu(), ipc: opts.overlayIpc() }),
    ({ menu, ipc }) => {
      if (!menu || !ipc?.subscribeBrowserMenuEvents) return undefined;
      return ipc.subscribeBrowserMenuEvents((ev) => {
        if (ev.tabId !== menu.tabId || ev.menuToken !== menu.menuToken) return;
        closeMenu(Boolean(ev.restoreFocus), false);
        if (ev.kind === 'select' && ev.itemId) opts.runActionById(ev.itemId);
      });
    },
  );

  createEffect(
    () => opts.session().activeTabId(),
    () => {
      if (isOpen()) closeMenu(false);
    },
  );

  createEffect(
    () => ({ open: isOpen(), tier3: isTier3(), tier1: isTier1() }),
    ({ open, tier3, tier1 }) => {
      if (!open) return undefined;
      const handlePointerDown = (event: PointerEvent): void => {
        const target = event.target;
        if (target instanceof Node) {
          if (opts.getTriggerEl()?.contains(target)) return;
          if (
            !tier1 &&
            (opts.getRootEl()?.contains(target) || opts.getMenuEl()?.contains(target))
          ) {
            return;
          }
        }
        closeMenu(false);
      };
      const handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        }
      };
      const handleWheel = (event: WheelEvent): void => {
        if (!tier3) return;
        if (event.target instanceof Node && opts.getMenuEl()?.contains(event.target)) return;
        closeMenu(false);
      };
      const handleDismiss = (): void => closeMenu(false);

      document.addEventListener('pointerdown', handlePointerDown, { capture: true });
      document.addEventListener('keydown', handleKeyDown, { capture: tier1 });
      document.addEventListener(LAYOUT_MOTION_START_EVENT, handleDismiss);
      // Opening the in-page menu moves focus into the page, which blurs this window; that menu watches its own.
      if (!tier1) window.addEventListener('blur', handleDismiss);
      window.addEventListener('resize', handleDismiss, { passive: true });
      if (tier3) window.addEventListener('wheel', handleWheel, { capture: true, passive: true });
      return () => {
        document.removeEventListener('pointerdown', handlePointerDown, { capture: true });
        document.removeEventListener('keydown', handleKeyDown, { capture: tier1 });
        document.removeEventListener(LAYOUT_MOTION_START_EVENT, handleDismiss);
        window.removeEventListener('blur', handleDismiss);
        window.removeEventListener('resize', handleDismiss);
        if (tier3) window.removeEventListener('wheel', handleWheel, { capture: true });
      };
    },
  );

  onCleanup(() => {
    openSeq += 1;
    if (openTier1) closeInPage(openTier1);
    openTier1 = null;
  });

  return {
    isOpen,
    isSolidMenuOpen,
    solidRect,
    solidMaxHeight,
    openMenu,
    closeMenu,
    pressTrigger,
    clickTrigger,
  };
}
