import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, createUniqueId, onCleanup, Show } from 'solid-js';
import { Badge, Button, Input, Select, Sheet } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import { BrowserOverflowMenu } from '../features/browser/BrowserOverflowMenu';
import { BrowserTabStrip } from '../features/browser/BrowserTabStrip';
import { BrowserToolbar } from '../features/browser/BrowserToolbar';
import { DeviceEmulationBar } from '../features/browser/DeviceEmulationBar';
import { FindBar } from '../features/browser/FindBar';
import { AnnotationOverlay } from '../features/preview/AnnotationOverlay';
import { AnnotationSendPreviewDialog } from '../features/preview/AnnotationSendPreviewDialog';
import { previewErrorKey } from '../i18n/preview-error';
import type { CatalogKey, SupportedLocale } from '../i18n/types';
import type { BrowserControl, BrowserControlAction } from '../lib/browser-control';
import { cn } from '../lib/cn';
import type { createPreviewHistory } from '../lib/preview-history';
import {
  computePreviewFitScale,
  type PreviewSession,
  RESPONSIVE_PREVIEW_ID,
  UI_DEVICE_PRESETS,
} from '../lib/preview-session';
import type { createPreviewTabSession } from '../lib/preview-tab-session';
import { withoutSyncFlush } from '../lib/sync-signal';
import { PenLine, ShieldAlert, Smartphone } from '../primitives/icon';
import {
  hasUntrackedPopoverOverlay,
  isModalOverlayActive,
} from '../primitives/modal/modal-overlay-bridge';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../primitives/motion/animate';
import { MOTION_CLIP_ATTR } from '../primitives/motion/presence';
import { notifyNativeSurfaceMoved } from '../primitives/overlay/OverlayBoundsRegistry';
import {
  BrowserControlPill,
  computeEdgeAlignedPhysicalBounds,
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

const CHROME_ICON_BUTTON =
  'ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:cursor-not-allowed disabled:text-fg-disabled transition-colors duration-fast';

/** Accessible isolated browser preview workspace with device emulation, freeze/annotate and explicit send. */
export function BrowserPreviewPanel(props: BrowserPreviewPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [inspectorOpen, setInspectorOpen] = createSignal(false);
  const [emulationOpen, setEmulationOpen] = createSignal(false);
  const emulationId = createUniqueId();
  const surfaceId = `browser-preview-${createUniqueId()}`;
  const [paneSize, setPaneSize] = createSignal<{ width: number; height: number }>();
  const fitScale = createMemo(() => computePreviewFitScale(props.session.device(), paneSize()));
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
  const overflowLabels = createMemo(() => ({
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
    device: t(key('preview.device.label')),
    deviceRotate: t(key('preview.device.rotate')),
    openExternal: b('openExternal'),
  }));
  const controlLabels = createMemo(() => ({
    group: b('control.group'),
    agent: b('control.agent'),
    human: b('control.human'),
    credential: b('control.credential'),
    takeOver: b('control.takeOver'),
    handBack: b('control.handBack'),
    stop: b('control.stop'),
  }));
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

  const resolveBottomRadii = (rect: DOMRect): { bl: number; br: number } => {
    const paneEl = slotRef?.closest('[data-right-pane-id]');
    const groupEl = slotRef?.closest('[data-right-pane-group="true"]');
    const candidates = [paneEl, groupEl].filter(
      (el): el is HTMLElement => el instanceof HTMLElement,
    );
    if (candidates.length === 0 || typeof getComputedStyle !== 'function') {
      return { bl: 0, br: 0 };
    }
    let bl = 0;
    let br = 0;
    for (const el of candidates) {
      const box = el.getBoundingClientRect();
      if (Math.abs(box.bottom - rect.bottom) > 6) {
        continue;
      }
      const cs = getComputedStyle(el);
      if (Math.abs(rect.left - box.left) <= 6) {
        bl = Math.max(
          bl,
          Math.max(0, Math.round((Number.parseFloat(cs.borderBottomLeftRadius) || 0) - 1)),
        );
      }
      if (Math.abs(box.right - rect.right) <= 6) {
        br = Math.max(
          br,
          Math.max(0, Math.round((Number.parseFloat(cs.borderBottomRightRadius) || 0) - 1)),
        );
      }
    }
    return { bl, br };
  };

  const flushBounds = (): void => {
    if (!slotRef) return;
    const rect = slotRef.getBoundingClientRect();
    updateMotionClip(rect);
    const scale = osScale ?? fallbackDeviceScale();
    const physical = computeEdgeAlignedPhysicalBounds(rect, scale);
    if (!physical) {
      return;
    }
    const fullWidth = Math.round(rect.width);
    const fullHeight = Math.round(rect.height);
    if (fullWidth <= 0 || fullHeight <= 0) {
      return;
    }
    const pane = { width: fullWidth, height: fullHeight };
    setPaneSize((previous) =>
      previous?.width === pane.width && previous.height === pane.height ? previous : pane,
    );
    const outer = resolveBottomRadii(rect);
    setFrameRadii((previous) =>
      previous.bl === outer.bl && previous.br === outer.br ? previous : outer,
    );
    const inset = props.chrome ? WEBVIEW2_SURFACE_FRAME_PX : 0;
    const radii = { bl: Math.max(0, outer.bl - inset), br: Math.max(0, outer.br - inset) };
    const keyStr = `${physicalBoundsKey(physical)}:${radii.bl}:${radii.br}:${props.chrome ? 'tabs' : 'single'}`;
    if (keyStr === lastSentBoundsKey) {
      return;
    }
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
        scheduleSyncBounds();
      });
      const canvasEl =
        slotRef?.closest('[data-workspace-canvas]') ?? slotRef?.closest('[data-workspace-shell]');
      const groupEl = slotRef?.closest('[data-right-pane-group="true"]');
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
      }
      const onResize = (): void => scheduleSyncBounds();
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onResize, { passive: true });
      }
      if (typeof document !== 'undefined') {
        // Translate-only CSS transitions never fire ResizeObserver; resync once when one settles.
        document.addEventListener('transitionend', scheduleSyncBounds);
        document.addEventListener('transitioncancel', scheduleSyncBounds);
        // primitives/motion springs (WAAPI) don't fire transition events; sync once on layout motion end.
        document.addEventListener(LAYOUT_MOTION_END_EVENT, scheduleSyncBounds);
      }
      return () => {
        if (scheduledBoundsRaf !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(scheduledBoundsRaf);
          scheduledBoundsRaf = undefined;
        }
        unsubscribeScale();
        observer?.disconnect();
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', onResize);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('transitionend', scheduleSyncBounds);
          document.removeEventListener('transitioncancel', scheduleSyncBounds);
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, scheduleSyncBounds);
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
  const isTabCovered = () =>
    isCovered() || isBlocked() || props.session.sendOpen() || Boolean(props.session.frozenFrame());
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
    () => {
      const tabs = props.chrome?.session;
      const tabId = tabs?.activeTabId();
      if (!tabs || !tabId || isBlocked()) return null;
      const device = props.session.device();
      const scale = fitScale();
      const pane = paneSize();
      const metrics =
        emulationOpen() && !isResponsive()
          ? (() => {
              const paneWidth = pane && pane.width > 0 ? pane.width : device.viewportWidth;
              const paneHeight = pane && pane.height > 0 ? pane.height : device.viewportHeight;
              const scaledW = Math.round(device.viewportWidth * scale);
              const scaledH = Math.round(device.viewportHeight * scale);
              const positionX = Math.max(0, Math.round((paneWidth - scaledW) / 2));
              const positionY = Math.max(0, Math.round((paneHeight - scaledH) / 2));
              return {
                width: device.viewportWidth,
                height: device.viewportHeight,
                scale,
                deviceScaleFactor: device.deviceScaleFactor,
                mobile: device.isMobile,
                touch: device.hasTouch,
                landscape: device.orientation === 'landscape',
                screenWidth: device.viewportWidth,
                screenHeight: device.viewportHeight,
                positionX,
                positionY,
              };
            })()
          : emulationOpen() && device.hasTouch && pane && pane.width > 0 && pane.height > 0
            ? {
                width: pane.width,
                height: pane.height,
                scale: 1,
                deviceScaleFactor: 1,
                mobile: false,
                touch: true,
                landscape: pane.width >= pane.height,
                screenWidth: Math.round(pane.width),
                screenHeight: Math.round(pane.height),
                positionX: 0,
                positionY: 0,
              }
            : null;
      return { tabs, tabId, metrics };
    },
    (next) => {
      if (next) next.tabs.setDeviceMetrics(next.tabId, next.metrics);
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
                    onClick={() => setEmulationOpen((open) => !open)}
                    class={`${CHROME_ICON_BUTTON} ura-emulation-toggle`}
                  >
                    <Smartphone aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
                  </button>
                  <button
                    type="button"
                    aria-label={t(
                      key(
                        props.session.frozenFrame()
                          ? 'preview.freeze.resume'
                          : 'preview.freeze.start',
                      ),
                    )}
                    title={t(
                      key(
                        props.session.frozenFrame()
                          ? 'preview.freeze.resume'
                          : 'preview.freeze.start',
                      ),
                    )}
                    aria-pressed={props.session.frozenFrame() ? 'true' : 'false'}
                    disabled={isBlocked()}
                    onClick={() => void props.session.toggleFreeze()}
                    class={cn(CHROME_ICON_BUTTON, {
                      'bg-accent-subtle text-accent-fg': Boolean(props.session.frozenFrame()),
                    })}
                  >
                    <PenLine aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
                  </button>
                  <BrowserOverflowMenu
                    session={chrome().session}
                    labels={overflowLabels()}
                    narrow={narrow()}
                    onOpenFind={() => chrome().onOpenFind()}
                  />
                </div>
              }
            />
            <Show when={emulationOpen()}>
              <DeviceEmulationBar
                id={emulationId}
                session={props.session}
                locale={props.locale}
                paneSize={paneSize()}
                fitScale={fitScale()}
                disabled={isBlocked()}
                scheme={chrome().session.theme()}
                schemeDisabled={!chrome().session.activeTabId()}
                onSchemeChange={(scheme) => void chrome().session.setTheme(scheme)}
              />
            </Show>
            <Show when={chrome().session.activeTabId() && chrome().session.deviceMetricsError()}>
              <p role="status" class="m-0 px-2 py-1 text-caption text-safety-error-fg">
                {t('preview.device.applyFailed')}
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
          <Button
            variant="primary"
            disabled={isBlocked()}
            locale={props.locale}
            onClick={() => void props.session.toggleFreeze()}
          >
            {t(key(props.session.frozenFrame() ? 'preview.freeze.resume' : 'preview.freeze.start'))}
          </Button>
          <Button
            variant="secondary"
            disabled={
              isBlocked() || !props.session.frozenFrame() || props.session.shapes().length === 0
            }
            locale={props.locale}
            onClick={() => void props.session.openSendPreview()}
          >
            {t(key('preview.send.review'))}
          </Button>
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
        <WebView2Surface
          surfaceId={surfaceId}
          targetLabel={props.chrome?.session.activeTabId() ?? null}
          active={
            hasChrome() &&
            !isBlocked() &&
            !clippedByMotion() &&
            !inspectorOpen() &&
            !props.session.sendOpen() &&
            !props.session.frozenFrame()
          }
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
          class="flex-1 min-h-0 bg-bg-canvas"
          classList={{
            'p-0': hasChrome(),
            'p-3 rounded-panel border border-solid border-border-subtle': !hasChrome(),
          }}
        >
          <Show
            when={props.session.frozenFrame()}
            fallback={
              <Show
                when={isNativeHidden() ? props.chrome?.session.snapshotUrl() : undefined}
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
                      <div class="flex-1 flex items-center justify-center p-4">
                        <span class="font-code text-caption text-fg-muted truncate">
                          {props.session.status().url}
                        </span>
                      </div>
                    </Show>
                  </Show>
                }
              >
                {(snapshotUrl) => (
                  <img
                    src={snapshotUrl()}
                    alt=""
                    aria-hidden="true"
                    data-preview-snapshot="true"
                    class="w-full h-full object-cover object-top select-none pointer-events-none"
                  />
                )}
              </Show>
            }
          >
            <div
              class={
                hasChrome() ? 'flex-1 min-h-0 p-3 flex flex-col' : 'flex-1 min-h-0 flex flex-col'
              }
            >
              <AnnotationOverlay
                session={props.session}
                locale={props.locale}
                disabled={isBlocked()}
              />
            </div>
          </Show>
        </WebView2Surface>
        <Show
          when={hasChrome() && (Boolean(props.session.frozenFrame()) || hasContextualNotices())}
        >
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
            <Show when={props.session.frozenFrame()}>
              <div class="w-full flex flex-wrap items-center justify-between gap-2 px-2 py-1">
                <Button
                  variant="secondary"
                  disabled={isBlocked()}
                  locale={props.locale}
                  onClick={() => void props.session.toggleFreeze()}
                >
                  {t(key('preview.freeze.resume'))}
                </Button>
                <Button
                  variant="primary"
                  disabled={isBlocked() || props.session.shapes().length === 0}
                  locale={props.locale}
                  onClick={() => void props.session.openSendPreview()}
                >
                  {t(key('preview.send.review'))}
                </Button>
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
          class="p-2 rounded-control bg-bg-elevated border border-solid border-border-subtle font-code text-code text-fg-secondary"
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
        {announcementText()}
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

      <AnnotationSendPreviewDialog
        open={props.session.sendOpen()}
        preview={props.session.sendPreview()}
        busy={props.session.busy()}
        locale={props.locale}
        onCancel={() => props.session.closeSendPreview()}
        onConfirm={() => void props.session.confirmSend()}
      />
    </section>
  );
}
