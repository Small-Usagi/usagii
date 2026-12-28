import type { JSX } from '@solidjs/web';
import type { DeviceState } from '@usagii/shared';
import { createEffect, createMemo, createSignal, createUniqueId, onCleanup, Show } from 'solid-js';
import { BrowserOverflowMenu } from '../features/browser/BrowserOverflowMenu';
import { BrowserTabStrip } from '../features/browser/BrowserTabStrip';
import { BrowserToolbar } from '../features/browser/BrowserToolbar';
import { DeviceEmulationBar } from '../features/browser/DeviceEmulationBar';
import { FindBar } from '../features/browser/FindBar';
import {
  buildBrowserControlLabels,
  buildBrowserOverflowLabels,
  createParkedOverlayFrame,
} from '../features/browser/use-parked-overlay-frame';
import { previewErrorKey } from '../i18n/preview-error';
import type { CatalogKey, SupportedLocale } from '../i18n/types';
import type { BrowserAnnotator } from '../lib/browser-annotator';
import type { BrowserControl, BrowserControlAction } from '../lib/browser-control';
import { cn } from '../lib/cn';
import { resolvePaneCornerRadii } from '../lib/pane-corner-radii';
import type { createPreviewHistory } from '../lib/preview-history';
import {
  computePreviewFitScale,
  createDeviceControl,
  PREVIEW_SIZE_MAX,
  PREVIEW_SIZE_MIN,
  type PreviewSession,
  RESPONSIVE_PREVIEW_ID,
  UI_DEVICE_PRESETS,
} from '../lib/preview-session';
import { shownDevice } from '../lib/preview-tab-devices';
import type { createPreviewTabSession } from '../lib/preview-tab-session';
import { withoutSyncFlush } from '../lib/sync-signal';
import { Badge, Button, Input, Select, Sheet } from '../primitives';
import { PenTool, ShieldAlert, Smartphone } from '../primitives/icon';
import {
  hasUntrackedPopoverOverlay,
  isModalOverlayActive,
} from '../primitives/modal/modal-overlay-bridge';
import {
  LAYOUT_MOTION_END_EVENT,
  LAYOUT_MOTION_START_EVENT,
  layoutMotionCount,
  measureSettledRect,
} from '../primitives/motion/animate';
import { MOTION_CLIP_ATTR } from '../primitives/motion/presence';
import { isViewportFrozen } from '../primitives/motion/viewport-freeze';
import { notifyNativeSurfaceMoved } from '../primitives/overlay/OverlayBoundsRegistry';
import { usePrimitiveTranslate } from '../primitives/shared';
import { ResizableStage } from '../primitives/split-pane/ResizableStage';
import {
  BrowserControlPill,
  createEdgeAlignedBoundsTracker,
  fallbackDeviceScale,
  physicalBoundsKey,
  subscribeOsScaleFactor,
  WEBVIEW2_SURFACE_FRAME_PX,
  WebView2Surface,
} from '../primitives/webview-surface';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;
type PreviewHistory = ReturnType<typeof createPreviewHistory>;

/** Tab chrome wiring; without it the panel keeps the single-URL layout. */
export interface BrowserPreviewChrome {
  readonly session: PreviewTabSession;
  readonly history: PreviewHistory;
  readonly findOpen: boolean;
  /** Agent control state; without it no control pill is shown. */
  readonly control?: BrowserControl;
  /** The page annotation tool; without it no annotate button is shown. */
  readonly annotator?: BrowserAnnotator;
  /** Optional Tier 1 menu & parked-tab single-frame refresh IPC. */
  readonly overlayIpc?: import('../lib/engine-ipc/browser-overlay').BrowserOverlayIpc;
  readonly hideTabStrip?: boolean;
  readonly hideNewTabButton?: boolean;
  readonly onOpenFind: () => void;
  readonly onCloseFind: () => void;
  readonly onReady?: (api: { readonly focusAddress: () => void }) => void;
}

export interface BrowserPreviewPanelProps {
  readonly session: PreviewSession;
  readonly locale?: SupportedLocale;
  readonly coveredBySheet?: boolean;
  readonly hidden?: () => boolean;
  readonly layoutSyncKey?: string | number;
  readonly streamingOutput?: string;
  readonly chrome?: BrowserPreviewChrome;
}

// Below this chrome width the overflow menu absorbs the secondary tools.
const NARROW_CHROME_PX = 480;
// Size changes closer together than this count as one resize.
const RESIZE_SETTLED_MS = 300;
// How long the page picture stays after the native view is told to show, so nothing blank appears in between.
const PICTURE_LINGER_MS = 250;
// A page picture younger than this is good enough to start an animation with.
const PICTURE_FRESH_MS = 400;
// Physical left edge of a native view waiting out an animation: off every monitor, yet still laid out and drawn.
const PARKED_X = -20_000;
// Longest a native view waits off-screen if an animation never reports its end.
const MAX_PARKED_MS = 3000;

const CHROME_ICON_BUTTON =
  'ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:cursor-not-allowed disabled:text-fg-disabled transition-colors duration-fast';

/** Decodes an image so it can be painted at once; resolves to its pixel width, or 0 if it can't be read. */
async function decodedWidth(url: string): Promise<number> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
    return img.naturalWidth;
  } catch {
    return 0;
  }
}

/** Accessible isolated browser preview workspace with device emulation and page annotations. */
export function BrowserPreviewPanel(props: BrowserPreviewPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [inspectorOpen, setInspectorOpen] = createSignal(false);
  const [barOpen, setBarOpen] = createSignal(false);
  /** Device each tab had when the user closed the bar, for opening it again. */
  const parkedDevices = new Map<string, DeviceState>();
  // Browser tabs each have their own device, which an agent may change; the chrome-less preview
  // keeps the session's.
  const tabControl = createDeviceControl(
    () => shownDevice(props.chrome?.session.device() ?? null),
    (next) => {
      setBarOpen(true);
      props.chrome?.session.pickDevice(next);
    },
  );
  const control = () => (props.chrome ? tabControl : props.session);
  // A tab with a device always shows the bar, so an agent's choice is never invisible.
  const emulationOpen = () => barOpen() || Boolean(props.chrome?.session.device());
  const toggleEmulation = (): void => {
    const tabs = props.chrome?.session;
    const parkKey = tabs?.activeTabId() ?? '';
    const current = tabs?.device();
    if (emulationOpen()) {
      setBarOpen(false);
      if (!current) return;
      parkedDevices.set(parkKey, current);
      tabs?.pickDevice(null);
      return;
    }
    setBarOpen(true);
    const parked = parkedDevices.get(parkKey);
    if (parked) tabs?.pickDevice(parked);
    parkedDevices.delete(parkKey);
  };
  const emulationId = createUniqueId();
  const surfaceId = `browser-preview-${createUniqueId()}`;
  const [paneSize, setPaneSize] = createSignal<{ width: number; height: number }>();
  const fitScale = createMemo(() => computePreviewFitScale(control().device(), paneSize()));
  // The native view gets the size of the device, so the edges around it can be dragged.
  const stageSize = createMemo(() => {
    const device = props.chrome?.session.device();
    if (!device || device.presetId === RESPONSIVE_PREVIEW_ID) return undefined;
    return { width: device.viewportWidth, height: device.viewportHeight };
  });
  const isResponsive = () => props.session.device().presetId === RESPONSIVE_PREVIEW_ID;
  const [frameRadii, setFrameRadii] = createSignal({ bl: 0, br: 0 });
  const [surfaceSwapped, setSurfaceSwapped] = createSignal(false);
  const [surfaceIntersecting, setSurfaceIntersecting] = createSignal(false);
  const bridgeSupported = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  let toolbarFocusRef: HTMLButtonElement | undefined;
  let slotRef: HTMLDivElement | undefined;
  let osScale: number | null = null;
  let lastSentBoundsKey = '';
  let scheduledBoundsRaf: number | undefined;
  let followRaf: number | undefined;
  let resizeEndTimer: ReturnType<typeof setTimeout> | undefined;
  const boundsTracker = createEdgeAlignedBoundsTracker();
  // Distance (CSS px) from the slot's right edge to the native view's. The layers behind the view end there too:
  // the slot's own edge can lie between two pixels and flip from one to the other during an animation.
  const [edgeInset, setEdgeInset] = createSignal(0);
  const layerStyle = () => ({
    right: `${edgeInset()}px`,
    'border-bottom-left-radius': `${Math.max(0, frameRadii().bl - WEBVIEW2_SURFACE_FRAME_PX)}px`,
    'border-bottom-right-radius': `${Math.max(0, frameRadii().br - WEBVIEW2_SURFACE_FRAME_PX)}px`,
  });
  // While set, the native view waits off-screen and the page picture stands in its place.
  const [parked, setParked] = createSignal(false);
  let parkedTimer: ReturnType<typeof setTimeout> | undefined;
  let motionGeneration = 0;
  let pictureTakenAt = Number.NEGATIVE_INFINITY;
  const takePicture = async (): Promise<string | null> => {
    const startedAt = performance.now();
    const url = (await props.chrome?.session.captureSnapshot()) ?? null;
    if (url) pictureTakenAt = startedAt;
    return url;
  };
  const isPictureFresh = (): boolean => performance.now() - pictureTakenAt < PICTURE_FRESH_MS;
  // Chromium draws a new size a moment after its window takes it, which leaves a strip at the right edge without
  // page. The page's outermost pixel column, stretched sideways, always stands behind the native view: every row
  // keeps its colour, and there is no text or scrollbar in it that could appear twice. Pressing a control
  // refreshes it, so a drag starts with a current one; other resizes refresh it once.
  const refreshUnderlay = (): void => {
    if (!props.chrome) return;
    if (resizeEndTimer !== undefined) clearTimeout(resizeEndTimer);
    else if (!isPictureFresh()) void takePicture();
    resizeEndTimer = setTimeout(() => {
      resizeEndTimer = undefined;
    }, RESIZE_SETTLED_MS);
  };
  let underlayCanvas: HTMLCanvasElement | undefined;
  const drawUnderlay = (img: HTMLImageElement): void => {
    const context = underlayCanvas?.getContext('2d');
    if (!underlayCanvas || !context || img.naturalWidth < 1) return;
    // Setting a canvas's height clears it, even to the same value.
    if (underlayCanvas.height !== img.naturalHeight) underlayCanvas.height = img.naturalHeight;
    context.drawImage(img, 1 - img.naturalWidth, 0);
  };
  let chromeRef: HTMLDivElement | undefined;
  const [narrow, setNarrow] = createSignal(false);

  const key = (id: string): CatalogKey => id as CatalogKey;
  const b = (id: string, params?: Record<string, string>): string =>
    t(key(`preview.browser.${id}`), params);

  const tabStripLabels = createMemo(() => ({
    tabList: b('tabList'),
    newTab: b('newTab'),
    closeTab: (title: string) => b('closeTab', { title }),
    loading: b('loading'),
    untitled: b('untitled'),
  }));
  const toolbarLabels = createMemo(() => ({
    back: b('back'),
    forward: b('forward'),
    reload: b('reload'),
    stop: b('stop'),
    hardReload: b('hardReload'),
    address: b('address'),
    openExternal: b('openExternal'),
    secure: b('secure'),
    insecure: b('insecure'),
    suggestions: b('suggestions'),
    removeSuggestion: (title: string) => b('removeSuggestion', { title }),
  }));
  const overflowLabels = createMemo(() =>
    buildBrowserOverflowLabels(b, t(key('preview.device.label')), t(key('preview.device.rotate'))),
  );
  const parkedOverlayFrame = createParkedOverlayFrame({
    ipc: () => props.chrome?.overlayIpc,
    tabId: () => props.chrome?.session.activeTabId() ?? null,
    parked: surfaceSwapped,
  });
  const controlLabels = createMemo(() => buildBrowserControlLabels(b));
  const controlLease = createMemo(() =>
    props.chrome?.control?.leaseFor(props.chrome.session.activeTabId()),
  );
  const controlStatus = createMemo(() => {
    switch (controlLease()?.mode) {
      case 'agent':
        return 'agent' as const;
      case 'human_takeover':
        return 'human' as const;
      case 'credential_fill':
        return 'credential' as const;
      default:
        return undefined;
    }
  });
  const controlAct = (action: BrowserControlAction): void => {
    const tabId = controlLease()?.tabId;
    if (tabId) props.chrome?.control?.act(tabId, action);
  };
  const annotating = (): boolean =>
    props.chrome?.annotator?.modeFor(props.chrome.session.activeTabId()) !== undefined;
  const annotationNotice = () =>
    props.chrome?.annotator?.noticeFor(props.chrome.session.activeTabId());
  const findLabels = createMemo(() => ({
    find: b('find'),
    next: b('findNext'),
    previous: b('findPrevious'),
    close: b('findClose'),
    matchCase: b('matchCase'),
    unavailable: b('findUnavailable'),
  }));

  const focusAddress = (): void => {
    chromeRef?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
  };

  createEffect(
    () => undefined,
    () => {
      props.chrome?.onReady?.({ focusAddress });
      if (!chromeRef || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => {
        setNarrow((chromeRef?.getBoundingClientRect().width ?? 0) < NARROW_CHROME_PX);
      });
      observer.observe(chromeRef);
      return () => observer.disconnect();
    },
  );

  // While a motion primitive slides this panel in, its content is pinned at full size inside a clipping box.
  // Native webviews can't be clipped, so hide (snapshot) it whenever the slot sticks out of that box.
  const [clippedByMotion, setClippedByMotion] = createSignal(false);
  const updateMotionClip = (rect: DOMRect): void => {
    const clip = slotRef?.closest(`[${MOTION_CLIP_ATTR}]`);
    if (!clip) {
      setClippedByMotion(false);
      return;
    }
    const box = clip.getBoundingClientRect();
    setClippedByMotion(
      rect.left < box.left - 1 ||
        rect.right > box.right + 1 ||
        rect.top < box.top - 1 ||
        rect.bottom > box.bottom + 1,
    );
  };

  const flushBounds = (): void => {
    if (!slotRef) return;
    clearTimeout(parkedTimer);
    setParked(false);
    const rect = slotRef.getBoundingClientRect();
    updateMotionClip(rect);
    const scale = osScale ?? fallbackDeviceScale();
    const physical = boundsTracker.compute(rect, scale);
    if (!physical) {
      return;
    }
    // 1/64 px (one layout step) further in: ending just past a whole pixel would paint the next one too.
    setEdgeInset(rect.right - (physical.x + physical.width) / physical.scale + 1 / 64);
    const fullWidth = Math.round(rect.width);
    const fullHeight = Math.round(rect.height);
    if (fullWidth <= 0 || fullHeight <= 0) {
      return;
    }
    const pane = { width: fullWidth, height: fullHeight };
    setPaneSize((previous) =>
      previous?.width === pane.width && previous.height === pane.height ? previous : pane,
    );
    const outer = resolvePaneCornerRadii(slotRef, rect);
    setFrameRadii((previous) =>
      previous.bl === outer.bl && previous.br === outer.br ? previous : outer,
    );
    const inset = props.chrome ? WEBVIEW2_SURFACE_FRAME_PX : 0;
    const radii = { bl: Math.max(0, outer.bl - inset), br: Math.max(0, outer.br - inset) };
    const keyStr = `${physicalBoundsKey(physical)}:${radii.bl}:${radii.br}:${props.chrome ? 'tabs' : 'single'}`;
    if (keyStr === lastSentBoundsKey) {
      return;
    }
    if (lastSentBoundsKey) refreshUnderlay();
    lastSentBoundsKey = keyStr;
    const layoutBounds = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: fullWidth,
      height: fullHeight,
      physicalX: physical.x,
      physicalY: physical.y,
      physicalWidth: physical.width,
      physicalHeight: physical.height,
      bottomLeftRadius: radii.bl,
      bottomRightRadius: radii.br,
    };
    // End any popover glide first: its path was checked against the old native box, not this one.
    notifyNativeSurfaceMoved();
    if (props.chrome) props.chrome.session.setBounds(layoutBounds);
    else props.session.setBounds(layoutBounds);
  };

  const scheduleSyncBounds = (): void => {
    if (layoutMotionCount() > 0 || props.hidden?.()) {
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      flushBounds();
      return;
    }
    if (scheduledBoundsRaf !== undefined) {
      return;
    }
    scheduledBoundsRaf = requestAnimationFrame(() => {
      scheduledBoundsRaf = undefined;
      if (layoutMotionCount() === 0 && !props.hidden?.()) {
        flushBounds();
      }
    });
  };

  // While the pane slides in or out inside a clipping box it can't: native views can't be clipped, so the page
  // picture slides instead. That stays set while the pane is closed, so opening it doesn't show the native view
  // at its final place before the frame gets there; the sync at the end of the slide clears it.
  const slidesInClip = (): boolean => {
    if (!slotRef?.closest(`[${MOTION_CLIP_ATTR}]`)) return false;
    setClippedByMotion(true);
    return true;
  };
  // While the split expands, restores or changes its shares, Chromium would lay the page out again for every
  // frame and always be late. Instead the native view goes off-screen at its final size right away, the page
  // picture moves with the frame, and a second picture, taken at the final size, replaces the first one.
  // `flushBounds` brings the view back once the animation ends.
  const glideWithPicture = async (): Promise<void> => {
    motionGeneration += 1;
    const generation = motionGeneration;
    const session = props.chrome?.session;
    if (!session || !slotRef || isNativeHidden() || surfaceSwapped()) return;
    const isCurrent = (): boolean =>
      generation === motionGeneration && layoutMotionCount() > 0 && !isNativeHidden();
    const target = measureSettledRect(slotRef);
    const now = slotRef.getBoundingClientRect();
    if (
      !target ||
      (Math.abs(target.left - now.left) < 1 && Math.abs(target.width - now.width) < 1)
    ) {
      return;
    }
    if (!parked()) {
      if (!isPictureFresh() && !(await takePicture())) return;
      const url = session.snapshotUrl();
      if (!url || !(await decodedWidth(url)) || !isCurrent()) return;
    }
    const physical = boundsTracker.compute(target, osScale ?? fallbackDeviceScale());
    if (!physical) return;
    setParked(true);
    clearTimeout(parkedTimer);
    parkedTimer = setTimeout(flushBounds, MAX_PARKED_MS);
    // The picture has to be on screen before the native view leaves it.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (!isCurrent()) return;
    lastSentBoundsKey = 'parked';
    session.setBounds({
      x: Math.round(target.left),
      y: Math.round(target.top),
      width: Math.round(target.width),
      height: Math.round(target.height),
      physicalX: PARKED_X,
      physicalY: physical.y,
      physicalWidth: physical.width,
      physicalHeight: physical.height,
      bottomLeftRadius: Math.max(0, frameRadii().bl - WEBVIEW2_SURFACE_FRAME_PX),
      bottomRightRadius: Math.max(0, frameRadii().br - WEBVIEW2_SURFACE_FRAME_PX),
    });
    for (let attempt = 0; attempt < 4 && isCurrent(); attempt += 1) {
      const url = await takePicture();
      if (session.device() || !url) return;
      if (Math.abs((await decodedWidth(url)) - physical.width) <= 2) return;
    }
  };
  const followLayoutMotion = (): void => {
    slidesInClip();
    // The event comes with the first of several animations; the rest start in the same task.
    queueMicrotask(() => void glideWithPicture());
    if (followRaf !== undefined || typeof requestAnimationFrame !== 'function') return;
    const step = (): void => {
      followRaf = undefined;
      if (layoutMotionCount() === 0 || isViewportFrozen()) return;
      if (!slidesInClip() && !props.hidden?.() && !parked()) flushBounds();
      followRaf = requestAnimationFrame(step);
    };
    followRaf = requestAnimationFrame(step);
  };
  // A press on a control may start a drag or an animation, so have a current picture ready for it.
  const onPress = (event: Event): void => {
    const control = event.target instanceof Element && event.target.closest('button, hr');
    if (control && props.chrome && !isNativeHidden() && !isPictureFresh()) void takePicture();
  };

  onCleanup(() => {
    // Disposal: cover the native view without forcing a flush mid-teardown (see withoutSyncFlush).
    withoutSyncFlush(() => {
      if (props.chrome) props.chrome.session.setCovered(true);
      else props.session.setCoveredByOverlay(true);
    });
  });

  createEffect(
    () => undefined,
    () => {
      flushBounds();
      const unsubscribeScale = subscribeOsScaleFactor((nextScale) => {
        osScale = nextScale;
        boundsTracker.reset();
        scheduleSyncBounds();
      });
      const canvasEl =
        slotRef?.closest('[data-workspace-canvas]') ?? slotRef?.closest('[data-workspace-shell]');
      const groupEl = slotRef?.closest('[data-right-pane-group="true"]');
      const stageEl = slotRef?.closest('[data-resizable-stage]');
      const observer =
        typeof ResizeObserver !== 'undefined' && slotRef
          ? new ResizeObserver(() => scheduleSyncBounds())
          : null;
      if (observer && slotRef) {
        observer.observe(slotRef);
        if (canvasEl instanceof Element) {
          observer.observe(canvasEl);
        }
        if (groupEl instanceof Element) {
          observer.observe(groupEl);
        }
        // The view can move inside its stage without changing size.
        if (stageEl) observer.observe(stageEl);
      }
      const onResize = (): void => {
        boundsTracker.reset();
        scheduleSyncBounds();
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onResize, { passive: true });
      }
      if (typeof document !== 'undefined') {
        // Translate-only CSS transitions never fire ResizeObserver; resync once when one settles.
        document.addEventListener('transitionend', scheduleSyncBounds);
        document.addEventListener('transitioncancel', scheduleSyncBounds);
        // primitives/motion springs (WAAPI) don't fire transition events; sync once on layout motion end.
        document.addEventListener(LAYOUT_MOTION_END_EVENT, scheduleSyncBounds);
        document.addEventListener(LAYOUT_MOTION_START_EVENT, followLayoutMotion);
        document.addEventListener('pointerdown', onPress, { capture: true, passive: true });
      }
      return () => {
        if (scheduledBoundsRaf !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(scheduledBoundsRaf);
          scheduledBoundsRaf = undefined;
        }
        if (followRaf !== undefined) cancelAnimationFrame(followRaf);
        clearTimeout(resizeEndTimer);
        clearTimeout(parkedTimer);
        motionGeneration += 1;
        followRaf = undefined;
        unsubscribeScale();
        observer?.disconnect();
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', onResize);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('transitionend', scheduleSyncBounds);
          document.removeEventListener('transitioncancel', scheduleSyncBounds);
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, scheduleSyncBounds);
          document.removeEventListener(LAYOUT_MOTION_START_EVENT, followLayoutMotion);
          document.removeEventListener('pointerdown', onPress, { capture: true });
        }
      };
    },
  );

  const isBlocked = () => props.session.status().isolationVerdict === 'blocked';
  const hasChrome = () => Boolean(props.chrome);
  const hasContextualNotices = () =>
    isBlocked() || props.session.status().kind === 'pinned_chromium_independent';
  const bridgeHandlesOverlay = () =>
    (surfaceIntersecting() || surfaceSwapped()) && bridgeSupported();
  const isCovered = () =>
    Boolean(props.hidden?.()) ||
    (Boolean(props.coveredBySheet) && !(isModalOverlayActive() && bridgeHandlesOverlay())) ||
    clippedByMotion() ||
    (hasUntrackedPopoverOverlay() && !bridgeHandlesOverlay()) ||
    inspectorOpen();
  const isTabCovered = () => isCovered() || isBlocked();
  const isNativeHidden = () =>
    props.chrome
      ? isTabCovered() || !props.chrome.session.activeTabId()
      : isCovered() || !props.session.nativeVisible();

  createEffect(
    () => [props.layoutSyncKey, isTabCovered()],
    () => {
      scheduleSyncBounds();
    },
  );

  createEffect(
    () => (props.chrome ? isTabCovered() : isCovered()),
    (covered) => {
      // The native view is about to show again: end any popover glide before it can sit on the card's path.
      if (!covered) notifyNativeSurfaceMoved();
      if (props.chrome) props.chrome.session.setCovered(covered);
      else props.session.setCoveredByOverlay(covered);
    },
  );
  const [pictureShown, setPictureShown] = createSignal(true);
  createEffect(
    () => isNativeHidden() || parked(),
    (away) => {
      if (away) {
        setPictureShown(true);
        return;
      }
      const timer = setTimeout(() => setPictureShown(false), PICTURE_LINGER_MS);
      return () => clearTimeout(timer);
    },
  );
  const pictureUrl = () =>
    isNativeHidden() || parked() || pictureShown()
      ? props.chrome?.session.snapshotUrl()
      : undefined;
  const errorText = () => {
    const code = props.session.errorCode();
    return code ? t(previewErrorKey(code)) : undefined;
  };
  const announcementText = () => {
    const annKey = props.session.statusAnnouncement();
    return annKey ? t(key(annKey)) : '';
  };

  return (
    <section
      aria-label={t(key('preview.title'))}
      class={cn('h-full flex flex-col bg-bg-surface font-ui text-fg-primary overflow-hidden', {
        'gap-0 p-0': hasChrome(),
        'gap-3 p-3': !hasChrome(),
      })}
    >
      <Show when={!hasChrome()}>
        <header class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="m-0 font-heading font-heading-accent text-heading text-fg-primary">
            {t(key('preview.title'))}
          </h2>
          <div class="flex flex-wrap items-center gap-2">
            <Badge tone={isBlocked() ? 'error' : 'success'} locale={props.locale}>
              {t(key(isBlocked() ? 'preview.status.blocked' : 'preview.status.isolated'))}
            </Badge>
            <Show when={props.session.status().kind === 'pinned_chromium_independent'}>
              <Badge tone="warning" locale={props.locale}>
                {t(key('preview.status.independentChromium'))}
              </Badge>
            </Show>
            <Show when={props.session.device().certificationNotice === 'emulated_not_real_device'}>
              <Badge tone="info" locale={props.locale}>
                {t(key('preview.status.emulatedNotRealDevice'))}
              </Badge>
            </Show>
            <Show when={props.session.mixedDpi().mixed}>
              <Badge tone="neutral" locale={props.locale}>
                {t(key('preview.status.mixedDpi'), {
                  host: props.session.mixedDpi().hostDpiScale,
                  emulated: props.session.mixedDpi().emulatedScale,
                })}
              </Badge>
            </Show>
          </div>
        </header>
      </Show>

      <Show when={props.chrome}>
        {(chrome) => (
          <div ref={chromeRef} data-browser-chrome="true" class="shrink-0 flex flex-col">
            <Show when={!chrome().hideTabStrip}>
              <BrowserTabStrip
                session={chrome().session}
                labels={tabStripLabels()}
                hideNewTabButton={chrome().hideNewTabButton}
              />
            </Show>
            <BrowserToolbar
              session={chrome().session}
              history={chrome().history}
              labels={toolbarLabels()}
              trailing={
                <div class="flex items-center gap-1 shrink-0">
                  <Show when={controlStatus()}>
                    {(status) => (
                      <BrowserControlPill
                        status={status()}
                        labels={controlLabels()}
                        ownerLabel={controlLease()?.ownerLabel}
                        compact={narrow()}
                        onTakeOver={() => controlAct('take_over')}
                        onHandBack={() => controlAct('hand_back')}
                        onStop={() => controlAct('stop')}
                      />
                    )}
                  </Show>
                  <button
                    type="button"
                    aria-label={t('preview.device.label')}
                    title={t('preview.device.label')}
                    aria-controls={emulationOpen() ? emulationId : undefined}
                    aria-pressed={emulationOpen() ? 'true' : 'false'}
                    disabled={isBlocked()}
                    onClick={toggleEmulation}
                    class={`${CHROME_ICON_BUTTON} ura-emulation-toggle`}
                  >
                    <Smartphone aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
                  </button>
                  <Show when={chrome().annotator}>
                    {(annotator) => (
                      <button
                        type="button"
                        aria-label={t('preview.annotate.toggle')}
                        title={t('preview.annotate.toggle')}
                        aria-pressed={annotating() ? 'true' : 'false'}
                        disabled={
                          isBlocked() ||
                          !chrome().session.activeTabId() ||
                          controlStatus() === 'agent' ||
                          controlStatus() === 'credential'
                        }
                        onClick={() => annotator().toggle(chrome().session.activeTabId())}
                        onKeyDown={(event) => {
                          // Focus stays on the button after arming, so Escape works here as on the page.
                          if (event.key !== 'Escape' || !annotating()) return;
                          event.preventDefault();
                          annotator().toggle(chrome().session.activeTabId());
                        }}
                        class={CHROME_ICON_BUTTON}
                      >
                        <PenTool aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
                      </button>
                    )}
                  </Show>
                  <BrowserOverflowMenu
                    session={chrome().session}
                    labels={overflowLabels()}
                    narrow={narrow()}
                    surfaceId={surfaceId}
                    overlayIpc={chrome().overlayIpc}
                    onBeforeOpen={() => {
                      if (annotating()) chrome().annotator?.toggle(chrome().session.activeTabId());
                    }}
                    onOpenFind={() => chrome().onOpenFind()}
                  />
                </div>
              }
            />
            <Show when={emulationOpen()}>
              <DeviceEmulationBar
                id={emulationId}
                control={tabControl}
                locale={props.locale}
                paneSize={paneSize()}
                fitScale={fitScale()}
                disabled={isBlocked()}
                scheme={chrome().session.theme()}
                schemeDisabled={!chrome().session.activeTabId()}
                onSchemeChange={(scheme) => void chrome().session.setTheme(scheme)}
              />
            </Show>
            <Show when={chrome().session.deviceError()}>
              <p role="status" class="m-0 px-2 py-1 text-caption text-safety-error-fg">
                {t('preview.device.applyFailed')}
              </p>
            </Show>
            <Show when={annotationNotice() === 'unavailable'}>
              <p role="status" class="m-0 px-2 py-1 text-caption text-safety-error-fg">
                {t('preview.annotate.unavailable')}
              </p>
            </Show>
            <Show when={chrome().session.errorCode()}>
              {(code) => (
                <p
                  role="status"
                  data-preview-tab-error={code()}
                  class="m-0 px-2 py-1 text-caption text-safety-error-fg"
                >
                  {t(previewErrorKey(code()))}
                </p>
              )}
            </Show>
            <FindBar
              session={chrome().session}
              labels={findLabels()}
              open={chrome().findOpen}
              onClose={() => chrome().onCloseFind()}
            />
          </div>
        )}
      </Show>

      <Show when={!hasChrome()}>
        <div class="flex flex-wrap items-end gap-3">
          <Input
            label={t(key('preview.url.label'))}
            value={props.session.urlInput()}
            placeholder={t(key('preview.url.placeholder'))}
            type="url"
            disabled={isBlocked()}
            error={errorText()}
            locale={props.locale}
            onInput={(val) => props.session.setUrlInput(val)}
          />
          <Button
            ref={(el) => {
              toolbarFocusRef = el;
            }}
            variant="secondary"
            disabled={isBlocked()}
            locale={props.locale}
            onClick={() => void props.session.navigateTo()}
          >
            {t(key('preview.url.open'))}
          </Button>
          <Select
            label={t(key('preview.device.label'))}
            value={props.session.device().presetId}
            options={UI_DEVICE_PRESETS.map((preset) => ({
              value: preset.presetId,
              label: t(key(preset.labelKey)),
            }))}
            disabled={isBlocked()}
            locale={props.locale}
            onChange={(nextId) => props.session.selectDevice(nextId)}
          />
          <Button
            variant="ghost"
            disabled={isBlocked() || isResponsive()}
            locale={props.locale}
            onClick={() => props.session.rotateDevice()}
          >
            {t(key('preview.device.rotate'))}
          </Button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button variant="ghost" locale={props.locale} onClick={() => setInspectorOpen(true)}>
            {t(key('preview.inspector.open'))}
          </Button>
          <Button
            variant="ghost"
            disabled={isBlocked()}
            locale={props.locale}
            onClick={() => void props.session.focusPreview()}
          >
            {t(key('preview.focus.enterPreview'))}
          </Button>
          <Button
            variant="ghost"
            locale={props.locale}
            onClick={() => (props.chrome ? focusAddress() : toolbarFocusRef?.focus())}
          >
            {t(key('preview.focus.returnToShell'))}
          </Button>
        </div>
      </Show>

      <div class="relative flex-1 min-h-0 flex flex-col overflow-hidden">
        <ResizableStage
          size={stageSize()}
          resizable={hasChrome() && emulationOpen() && !isBlocked()}
          frame={hasChrome() ? WEBVIEW2_SURFACE_FRAME_PX : 0}
          min={PREVIEW_SIZE_MIN}
          max={PREVIEW_SIZE_MAX}
          widthLabel={t('preview.device.dragWidth')}
          heightLabel={t('preview.device.dragHeight')}
          onResize={({ width, height }) => tabControl.setDeviceSize(width, height)}
          onReset={() => tabControl.selectDevice(RESPONSIVE_PREVIEW_ID)}
        >
          <WebView2Surface
            surfaceId={surfaceId}
            targetLabel={props.chrome?.session.activeTabId() ?? null}
            active={hasChrome() && !isBlocked() && !clippedByMotion() && !inspectorOpen()}
            hiddenNative={isNativeHidden()}
            dataNativePreviewSlot
            frameTone={
              hasChrome()
                ? controlStatus() === 'agent' || controlStatus() === 'credential'
                  ? 'active'
                  : 'idle'
                : undefined
            }
            frameRadii={frameRadii()}
            refSlot={(el) => {
              slotRef = el;
            }}
            onSwapActiveChange={setSurfaceSwapped}
            onIntersectionChange={(state) => setSurfaceIntersecting(state.active)}
            refreshedFrame={parkedOverlayFrame()}
            class={cn(
              'flex-1 min-h-0 bg-bg-canvas',
              hasChrome() ? 'p-0' : 'p-3 rounded-panel border border-solid border-edge-container',
            )}
          >
            <Show when={props.chrome?.session.snapshotUrl()}>
              {(underlayUrl) => (
                <div
                  aria-hidden="true"
                  data-preview-resize-underlay="true"
                  style={layerStyle()}
                  class={cn(
                    'absolute inset-0 overflow-hidden pointer-events-none',
                    (surfaceSwapped() || props.chrome?.session.device()) && 'invisible',
                  )}
                >
                  <img
                    src={underlayUrl()}
                    alt=""
                    class="hidden"
                    onLoad={(event) => drawUnderlay(event.currentTarget)}
                  />
                  <canvas
                    ref={(el) => {
                      underlayCanvas = el;
                    }}
                    width="1"
                    class="block w-full h-full"
                  />
                </div>
              )}
            </Show>
            <Show
              when={pictureUrl()}
              fallback={
                <Show
                  when={hasChrome()}
                  fallback={
                    <p class="m-0 font-code text-code text-fg-secondary">
                      {props.session.status().url}
                    </p>
                  }
                >
                  <Show when={isNativeHidden()}>
                    <div class="flex-1 min-h-0 flex items-center justify-center p-4">
                      <span class="font-code text-caption text-fg-muted truncate">
                        {props.session.status().url}
                      </span>
                    </div>
                  </Show>
                </Show>
              }
            >
              {(snapshotUrl) => (
                <div
                  aria-hidden="true"
                  data-preview-snapshot="true"
                  style={layerStyle()}
                  class="absolute inset-0 overflow-hidden select-none pointer-events-none"
                >
                  {/* The density descriptor draws the picture at the page's own size, however wide the slot is. */}
                  <img
                    src={snapshotUrl()}
                    srcset={`${snapshotUrl()} ${osScale ?? fallbackDeviceScale()}x`}
                    alt=""
                    class="block w-auto h-auto max-w-none"
                  />
                </div>
              )}
            </Show>
          </WebView2Surface>
        </ResizableStage>
        <Show when={hasChrome() && hasContextualNotices()}>
          <div
            data-preview-floating-notices="true"
            class="shrink-0 flex flex-col gap-1 px-2 py-1 ura-divider-t bg-bg-surface"
          >
            <Show when={isBlocked()}>
              <div
                role="alert"
                class="w-full flex items-center gap-2 px-3 py-1 rounded-control border-glass-hairline border-solid border-safety-error-border bg-safety-error-bg text-caption font-label text-safety-error-fg"
              >
                <ShieldAlert aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
                <span class="flex-1 min-w-0">{t(key('preview.status.blocked'))}</span>
              </div>
            </Show>
            <Show when={props.session.status().kind === 'pinned_chromium_independent'}>
              <div class="w-full flex items-center gap-2 px-3 py-1 rounded-control border-glass-hairline border-solid border-safety-warning-border bg-safety-warning-bg text-caption font-label text-safety-warning-fg">
                <span class="flex-1 min-w-0">{t(key('preview.status.independentChromium'))}</span>
              </div>
            </Show>
          </div>
        </Show>
      </div>

      <Show when={props.streamingOutput !== undefined}>
        <section
          aria-label={t(key('preview.streaming.label'))}
          aria-live="off"
          data-streaming-output="true"
          class="p-2 rounded-control bg-bg-elevated border border-solid border-edge-container font-code text-code text-fg-secondary"
        >
          {props.streamingOutput}
        </section>
      </Show>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        class={hasChrome() ? 'sr-only' : 'text-caption text-fg-muted'}
      >
        {annotationNotice() === 'added' ? t('preview.annotate.added') : announcementText()}
      </div>

      <Sheet
        open={inspectorOpen()}
        title={t(key('preview.inspector.title'))}
        description={t(key('preview.inspector.description'))}
        locale={props.locale}
        onClose={() => setInspectorOpen(false)}
      >
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <Badge tone={isBlocked() ? 'error' : 'success'} locale={props.locale}>
              {t(key(isBlocked() ? 'preview.status.blocked' : 'preview.status.isolated'))}
            </Badge>
          </div>
          <div class="flex flex-col gap-2 font-code text-code text-fg-secondary">
            <p class="m-0">{props.session.status().targetId}</p>
            <p class="m-0">{props.session.status().certificationKind}</p>
            <p class="m-0">{props.session.device().userAgent}</p>
          </div>
        </div>
      </Sheet>
    </section>
  );
}
