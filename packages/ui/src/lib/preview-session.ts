import {
  BROWSER_DEVICE_PRESET_GROUPS,
  CUSTOM_DEVICE_ID,
  CUSTOM_DEVICE_LABEL_KEY,
  DEVICE_SIDE_MAX,
  DEVICE_SIDE_MIN,
  type DeviceDescriptor,
  RESPONSIVE_DEVICE,
  RESPONSIVE_DEVICE_ID,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import {
  createLatestSender,
  noteNativeSurfaceShown,
  trackNativeSurfaceHide,
  trackNativeSurfaceMove,
} from '../primitives/overlay/OverlayBoundsRegistry';
import {
  type PreviewBrokerStatusSnapshot,
  PreviewIpcError,
  type PreviewIpcPort,
  type PreviewViewportBounds,
} from './preview-ipc';
import { createSyncedSignal } from './sync-signal';

/** The overlay registry's key for the isolated preview window's native view. */
const PREVIEW_WINDOW_VIEW_KEY = 'preview-window';

export interface MixedDpiSummary {
  readonly mixed: boolean;
  readonly hostDpiScale: number;
  readonly emulatedScale: number;
  readonly backingWidthPx: number;
  readonly backingHeightPx: number;
}

export interface PreviewSessionOptions {
  readonly ipc: PreviewIpcPort;
  readonly hostDpiScale?: number;
  readonly onNativeVisibilityChange?: (visible: boolean) => void;
}

/** The device a toolbar shows, and the edits it offers. */
export interface DeviceControl {
  device: Accessor<DeviceDescriptor>;
  selectDevice(presetId: string): void;
  setDeviceSize(width: number, height: number): boolean;
  rotateDevice(): void;
  toggleTouch(): void;
}

export interface PreviewSession extends DeviceControl {
  status: Accessor<PreviewBrokerStatusSnapshot>;
  urlInput: Accessor<string>;
  mixedDpi: Accessor<MixedDpiSummary>;
  coveredByOverlay: Accessor<boolean>;
  nativeVisible: Accessor<boolean>;
  busy: Accessor<boolean>;
  errorCode: Accessor<string | null>;
  statusAnnouncement: Accessor<string>;
  loadStatus(): Promise<void>;
  setUrlInput(url: string): void;
  navigateTo(url?: string): Promise<boolean>;
  setCoveredByOverlay(covered: boolean): void;
  setBounds(bounds: PreviewViewportBounds): void;
  focusPreview(): Promise<void>;
}

export const RESPONSIVE_PREVIEW_ID = RESPONSIVE_DEVICE_ID;
export const PREVIEW_SIZE_MIN = DEVICE_SIDE_MIN;
// A square limit keeps every accepted size valid after rotation.
export const PREVIEW_SIZE_MAX = DEVICE_SIDE_MAX;

export const UI_DEVICE_PRESET_GROUPS = [
  {
    labelKey: 'preview.device.groupResponsive',
    presets: [RESPONSIVE_DEVICE],
  },
  ...BROWSER_DEVICE_PRESET_GROUPS,
] as const;

export const UI_DEVICE_PRESETS: readonly DeviceDescriptor[] = UI_DEVICE_PRESET_GROUPS.flatMap(
  ({ presets }): readonly DeviceDescriptor[] => presets,
);

export function isPreviewDimension(value: number): boolean {
  return Number.isInteger(value) && value >= PREVIEW_SIZE_MIN && value <= PREVIEW_SIZE_MAX;
}

export function computePreviewFitScale(
  device: DeviceDescriptor,
  pane: Pick<PreviewViewportBounds, 'width' | 'height'> | undefined,
): number {
  if (!pane || device.presetId === RESPONSIVE_PREVIEW_ID) return 1;
  return Math.min(1, pane.width / device.viewportWidth, pane.height / device.viewportHeight);
}

const INITIAL_STATUS: PreviewBrokerStatusSnapshot = {
  targetId: 'preview-1',
  kind: 'isolated_webview2',
  url: 'http://127.0.0.1:4173/',
  isolationVerdict: 'blocked',
  certificationKind: 'isolated_webview2_brokered',
  isWebView2Certification: false,
  isRealDeviceCertification: false,
  attachedBy: null,
  navigationGeneration: 0,
  blockedReasonCode: 'isolation_blocked',
};

const SECRET_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [
    /((?:password|passwd|secret|api[_-]?key|token|session|cookie)\s*[=:]\s*)([^\s&;,"']+)/gi,
    '$1[REDACTED]',
  ],
];

/** Scrubs common credentials/tokens from text kept in the browser history. */
export function redactPreviewNote(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Rotates device orientation cleanly while keeping DPR, UA, touch and mobile flags intact. */
export function rotatePreviewDevice(device: DeviceDescriptor): DeviceDescriptor {
  return {
    ...device,
    viewportWidth: device.viewportHeight,
    viewportHeight: device.viewportWidth,
    orientation: device.orientation === 'portrait' ? 'landscape' : 'portrait',
  };
}

/** Builds the toolbar's device edits on any owner of a device. */
export function createDeviceControl(
  device: Accessor<DeviceDescriptor>,
  apply: (next: DeviceDescriptor) => void,
): DeviceControl {
  return {
    device,
    selectDevice(presetId) {
      const found = UI_DEVICE_PRESETS.find((d) => d.presetId === presetId);
      // Re-selecting a preset also lets a live tab retry a failed native override.
      if (found) apply({ ...found });
    },
    rotateDevice() {
      if (device().presetId !== RESPONSIVE_PREVIEW_ID) apply(rotatePreviewDevice(device()));
    },
    toggleTouch() {
      apply({ ...device(), hasTouch: !device().hasTouch });
    },
    setDeviceSize(width, height) {
      if (!isPreviewDimension(width) || !isPreviewDimension(height)) return false;
      const current = device();
      const same = current.viewportWidth === width && current.viewportHeight === height;
      if (!same || current.presetId === RESPONSIVE_PREVIEW_ID) {
        apply({
          ...current,
          presetId: CUSTOM_DEVICE_ID,
          labelKey: CUSTOM_DEVICE_LABEL_KEY,
          viewportWidth: width,
          viewportHeight: height,
          orientation: width >= height ? 'landscape' : 'portrait',
        });
      }
      return true;
    },
  };
}

/** Computes host vs emulated mixed-DPI metrics without claiming physical device hardware fidelity. */
export function computeMixedDpiNotice(
  device: DeviceDescriptor,
  hostDpiScale: number,
): MixedDpiSummary {
  const safeHost = Number.isFinite(hostDpiScale) && hostDpiScale > 0 ? hostDpiScale : 1;
  return {
    mixed: Math.abs(safeHost - device.deviceScaleFactor) > 0.01,
    hostDpiScale: safeHost,
    emulatedScale: device.deviceScaleFactor,
    backingWidthPx: Math.round(device.viewportWidth * device.deviceScaleFactor),
    backingHeightPx: Math.round(device.viewportHeight * device.deviceScaleFactor),
  };
}

export function validateTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PreviewIpcError('invalid_url');
  }
  if (parsed.protocol === 'tauri:') {
    throw new PreviewIpcError('forbidden_target');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PreviewIpcError('invalid_url');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'tauri.localhost' || host.endsWith('.tauri.localhost')) {
    throw new PreviewIpcError('forbidden_target');
  }
  if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && parsed.port === '1420') {
    throw new PreviewIpcError('forbidden_target');
  }
  return parsed.toString();
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) {
      return raw;
    }
  }
  return 'operation_failed';
}

/** Reactive SolidJS state machine for M5 preview isolation and devices. */
export function createPreviewSession(options: PreviewSessionOptions): PreviewSession {
  const hostDpi = options.hostDpiScale ?? 1;
  const [status, setStatus] = createSyncedSignal<PreviewBrokerStatusSnapshot>(INITIAL_STATUS);
  const [urlInput, setUrlInput] = createSyncedSignal(INITIAL_STATUS.url);
  const [device, setDevice] = createSyncedSignal<DeviceDescriptor>(RESPONSIVE_DEVICE);
  const [coveredByOverlay, setCoveredSignal] = createSyncedSignal(false);
  const [nativeVisible, setNativeVisible] = createSyncedSignal(true);
  const [busy, setBusy] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = createSyncedSignal('');
  // M5 fix: the isolated WebView2 child webview must be opened before the first navigate.
  // Recreated sessions start unopened; loadStatus adopts a backend-reported webview.
  let windowOpened = false;
  let latestBounds: PreviewViewportBounds | null = null;
  const sendLatestBounds = createLatestSender(async (bounds: PreviewViewportBounds) =>
    options.ipc.setBounds?.(bounds),
  );

  const mixedDpi = (): MixedDpiSummary => computeMixedDpiNotice(device(), hostDpi);

  function syncNativeVisibility(shouldShow: boolean): void {
    if (nativeVisible() === shouldShow) {
      return;
    }
    setNativeVisible(shouldShow);
    options.onNativeVisibilityChange?.(shouldShow);
    if (shouldShow && windowOpened && latestBounds !== null) {
      sendBounds(latestBounds);
    }
    const change = (async () => options.ipc.setVisibility(shouldShow))();
    // The preview stays drawn where it was until the host confirms the hide, and a failed hide leaves it there.
    if (shouldShow) noteNativeSurfaceShown(PREVIEW_WINDOW_VIEW_KEY);
    else trackNativeSurfaceHide(change, PREVIEW_WINDOW_VIEW_KEY);
    void change.catch(() => {
      // Native visibility best-effort sync; UI continues masking surface via aria-hidden.
    });
    if (!shouldShow) {
      setStatusAnnouncement('preview.announce.nativeHidden');
    }
  }

  function refreshVisibility(): void {
    syncNativeVisibility(!coveredByOverlay());
  }

  async function loadStatus(): Promise<void> {
    setBusy(true);
    try {
      const next = await options.ipc.getStatus();
      setStatus(next);
      // Adopt an already-open isolated window reported by the backend.
      windowOpened = next.targetId.length > 0 && next.attachedBy !== null;
      setUrlInput(next.url);
      setErrorCode(
        next.isolationVerdict === 'blocked'
          ? (next.blockedReasonCode ?? 'isolation_blocked')
          : null,
      );
    } catch (error) {
      setErrorCode(errorCodeOf(error));
    } finally {
      setBusy(false);
    }
  }

  async function navigateTo(rawUrl?: string): Promise<boolean> {
    if (status().isolationVerdict === 'blocked') {
      setErrorCode('isolation_blocked');
      return false;
    }
    let normalizedUrl: string;
    try {
      normalizedUrl = validateTargetUrl(rawUrl ?? urlInput());
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    }
    setBusy(true);
    try {
      // First navigation must call preview_open so the isolated WebView2 child webview
      // is created and the broker bound; later navigations use preview_navigate.
      const next = windowOpened
        ? await options.ipc.navigate(normalizedUrl, latestBounds ?? undefined)
        : await options.ipc.openPreview(normalizedUrl, latestBounds ?? undefined);
      if (!windowOpened) {
        windowOpened = true;
      }
      setStatus(next);
      setUrlInput(next.url);
      setErrorCode(null);
      setStatusAnnouncement('preview.announce.navigated');
      refreshVisibility();
      return true;
    } catch (error) {
      setErrorCode(errorCodeOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const { selectDevice, rotateDevice, toggleTouch, setDeviceSize } = createDeviceControl(
    device,
    setDevice,
  );

  function setCoveredByOverlay(covered: boolean): void {
    setCoveredSignal(covered);
    refreshVisibility();
  }

  /**
   * Sends the preview's native bounds. Bounds sync is best-effort: the tracker swallows errors, and popover glides
   * stay off until the host confirms the move, since the native view is still drawn at its old spot until then.
   * Updates go one at a time, newest first, so an older rectangle cannot land after a newer one.
   */
  function sendBounds(bounds: PreviewViewportBounds): void {
    if (!options.ipc.setBounds) return;
    trackNativeSurfaceMove(sendLatestBounds(bounds), PREVIEW_WINDOW_VIEW_KEY, nativeVisible);
  }

  function setBounds(bounds: PreviewViewportBounds): void {
    latestBounds = bounds;
    if (windowOpened && nativeVisible()) {
      sendBounds(bounds);
    }
  }

  async function focusPreview(): Promise<void> {
    try {
      await options.ipc.focusPreview();
      setErrorCode(null);
    } catch (error) {
      setErrorCode(errorCodeOf(error));
    }
  }

  return {
    status,
    urlInput,
    device,
    mixedDpi,
    coveredByOverlay,
    nativeVisible,
    busy,
    errorCode,
    statusAnnouncement,
    loadStatus,
    setUrlInput,
    navigateTo,
    selectDevice,
    setDeviceSize,
    rotateDevice,
    toggleTouch,
    setCoveredByOverlay,
    setBounds,
    focusPreview,
  };
}
