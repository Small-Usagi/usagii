import {
  BROWSER_DEVICE_PRESETS,
  type BrowserSetViewportInput,
  CUSTOM_DEVICE_ID,
  CUSTOM_DEVICE_LABEL_KEY,
  type DeviceDescriptor,
  type DeviceState,
  RESPONSIVE_DEVICE_ID,
} from '@usagii/shared';
import { BrowserControlError } from './control-lease';

export type DevicePreset = DeviceDescriptor;

/** Built-in presets of isolated E2E runs (browser tabs use `BROWSER_DEVICE_PRESETS`); mobile/tablet presets explicitly warn they are not real-device certification. */
export const DEVICE_PRESETS: readonly DevicePreset[] = [
  {
    presetId: 'desktop-1280',
    labelKey: 'preview.device.desktop1280',
    viewportWidth: 1280,
    viewportHeight: 800,
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    orientation: 'landscape',
    hasTouch: false,
    isMobile: false,
  },
  {
    presetId: 'desktop-1440-hidpi',
    labelKey: 'preview.device.desktop1440Hidpi',
    viewportWidth: 1440,
    viewportHeight: 900,
    deviceScaleFactor: 2,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    orientation: 'landscape',
    hasTouch: false,
    isMobile: false,
  },
  {
    presetId: 'tablet-portrait',
    labelKey: 'preview.device.tabletPortrait',
    viewportWidth: 768,
    viewportHeight: 1024,
    deviceScaleFactor: 2,
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    orientation: 'portrait',
    hasTouch: true,
    isMobile: true,
    certificationNotice: 'emulated_not_real_device',
  },
  {
    presetId: 'tablet-landscape',
    labelKey: 'preview.device.tabletLandscape',
    viewportWidth: 1024,
    viewportHeight: 768,
    deviceScaleFactor: 2,
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    orientation: 'landscape',
    hasTouch: true,
    isMobile: true,
    certificationNotice: 'emulated_not_real_device',
  },
  {
    presetId: 'android-pixel-emulated',
    labelKey: 'preview.device.androidPixel',
    viewportWidth: 412,
    viewportHeight: 915,
    deviceScaleFactor: 2.625,
    userAgent:
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    orientation: 'portrait',
    hasTouch: true,
    isMobile: true,
    certificationNotice: 'emulated_not_real_device',
  },
  {
    presetId: 'ios-iphone-emulated',
    labelKey: 'preview.device.iosIphone',
    viewportWidth: 393,
    viewportHeight: 852,
    deviceScaleFactor: 3,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    orientation: 'portrait',
    hasTouch: true,
    isMobile: true,
    certificationNotice: 'emulated_not_real_device',
  },
];

/** Resolves a built-in device preset by ID; throws if unknown. */
export function getDevicePreset(presetId: string): DevicePreset {
  const found = DEVICE_PRESETS.find((preset) => preset.presetId === presetId);
  if (!found) {
    throw new Error(`unknown device preset: ${presetId}`);
  }
  return { ...found };
}

/** Swaps viewport width/height and toggles orientation without changing DPR, UA or touch flags. */
export function rotateDeviceDescriptor(descriptor: DeviceDescriptor): DeviceDescriptor {
  return {
    ...descriptor,
    viewportWidth: descriptor.viewportHeight,
    viewportHeight: descriptor.viewportWidth,
    orientation: descriptor.orientation === 'portrait' ? 'landscape' : 'portrait',
  };
}

/** Returns true when switching from `previous` to `next` requires recreating the browser context. */
export function requiresContextRecreation(
  previous: DeviceDescriptor | null,
  next: DeviceDescriptor,
): boolean {
  if (previous === null) {
    return true;
  }
  return (
    previous.isMobile !== next.isMobile ||
    previous.hasTouch !== next.hasTouch ||
    previous.userAgent !== next.userAgent ||
    previous.deviceScaleFactor !== next.deviceScaleFactor
  );
}

/** What a tab without any override behaves like, for comparing capabilities. */
const NO_OVERRIDE: DeviceState = {
  presetId: CUSTOM_DEVICE_ID,
  labelKey: CUSTOM_DEVICE_LABEL_KEY,
  viewportWidth: 1280,
  viewportHeight: 720,
  deviceScaleFactor: 1,
  userAgent: '',
  orientation: 'landscape',
  hasTouch: false,
  isMobile: false,
};

/**
 * True when a page has to reload to notice the change: mobile mode, touch or user agent differ.
 * Size, rotation and pixel ratio apply live, so the pixel ratio is left out of the comparison.
 */
export function deviceChangeRequiresReload(
  previous: DeviceState | null,
  next: DeviceState | null,
): boolean {
  const from = previous ?? NO_OVERRIDE;
  const to = next ?? NO_OVERRIDE;
  return requiresContextRecreation(from, { ...to, deviceScaleFactor: from.deviceScaleFactor });
}

/** Turns a `preset` or `custom` viewport request into the device to apply on top of `current`. */
export function resolveViewportDevice(
  input: BrowserSetViewportInput & { readonly mode: 'preset' | 'custom' },
  current: DeviceState | null,
): DeviceState {
  const { orientation } = input;
  if (input.mode === 'preset') {
    const preset = BROWSER_DEVICE_PRESETS.find(({ presetId }) => presetId === input.presetId);
    if (!preset) {
      throw new BrowserControlError(
        'INVALID_ARGUMENTS',
        `Unknown presetId. Use one of: ${BROWSER_DEVICE_PRESETS.map((p) => p.presetId).join(', ')}.`,
      );
    }
    return orientation === undefined || orientation === preset.orientation
      ? { ...preset }
      : rotateDeviceDescriptor(preset);
  }
  const sized = current !== null && current.presetId !== RESPONSIVE_DEVICE_ID;
  if (!sized && (input.width === undefined || input.height === undefined)) {
    throw new BrowserControlError(
      'INVALID_ARGUMENTS',
      'width and height are required, because the tab has no fixed device size now.',
    );
  }
  const base = current ?? NO_OVERRIDE;
  let width = input.width ?? base.viewportWidth;
  let height = input.height ?? base.viewportHeight;
  const natural = width > height ? 'landscape' : 'portrait';
  if (orientation !== undefined && orientation !== natural) [width, height] = [height, width];
  const isMobile = input.isMobile ?? base.isMobile;
  const hasTouch = input.hasTouch ?? base.hasTouch;
  return {
    presetId: CUSTOM_DEVICE_ID,
    labelKey: CUSTOM_DEVICE_LABEL_KEY,
    viewportWidth: width,
    viewportHeight: height,
    deviceScaleFactor: input.deviceScaleFactor ?? base.deviceScaleFactor,
    userAgent: input.userAgent ?? base.userAgent,
    orientation: orientation ?? natural,
    hasTouch,
    isMobile,
    ...(isMobile || hasTouch ? { certificationNotice: 'emulated_not_real_device' as const } : {}),
  };
}

export interface MixedDpiInput {
  readonly hostDpiScale: number;
  readonly targetDpr: number;
  readonly pageZoom: number;
  readonly viewportCss: { readonly width: number; readonly height: number };
}

export interface MixedDpiMetrics {
  readonly hostDpiScale: number;
  readonly targetDpr: number;
  readonly pageZoom: number;
  readonly viewportCss: { readonly width: number; readonly height: number };
  readonly backingPixelWidth: number;
  readonly backingPixelHeight: number;
  readonly effectiveScale: number;
  readonly hostToTargetRatio: number;
}

/** Computes exact physical pixel dimensions and mixed-DPI coordinate scaling ratios. */
export function computeMixedDpiMetrics(input: MixedDpiInput): MixedDpiMetrics {
  if (
    !Number.isFinite(input.hostDpiScale) ||
    input.hostDpiScale <= 0 ||
    !Number.isFinite(input.targetDpr) ||
    input.targetDpr <= 0 ||
    !Number.isFinite(input.pageZoom) ||
    input.pageZoom <= 0 ||
    input.viewportCss.width <= 0 ||
    input.viewportCss.height <= 0
  ) {
    throw new Error('invalid mixed-DPI input');
  }
  const effectiveScale = input.targetDpr * input.pageZoom;
  return {
    hostDpiScale: input.hostDpiScale,
    targetDpr: input.targetDpr,
    pageZoom: input.pageZoom,
    viewportCss: { ...input.viewportCss },
    backingPixelWidth: Math.round(input.viewportCss.width * effectiveScale),
    backingPixelHeight: Math.round(input.viewportCss.height * effectiveScale),
    effectiveScale,
    hostToTargetRatio: input.targetDpr / input.hostDpiScale,
  };
}

export interface EmulationContextPort {
  createContext(device: DeviceDescriptor): Promise<{ contextId: string }>;
  resizeViewport(contextId: string, width: number, height: number): Promise<void>;
  disposeContext(contextId: string): Promise<void>;
}

/** Applies a new device descriptor, recreating the context only when emulation capabilities require it. */
export async function applyDeviceWithContextPort(
  port: EmulationContextPort,
  previous: { descriptor: DeviceDescriptor; contextId: string } | null,
  next: DeviceDescriptor,
): Promise<{ recreated: boolean; descriptor: DeviceDescriptor; contextId: string }> {
  if (previous === null || requiresContextRecreation(previous.descriptor, next)) {
    if (previous !== null) {
      await port.disposeContext(previous.contextId);
    }
    const created = await port.createContext(next);
    return { recreated: true, descriptor: next, contextId: created.contextId };
  }
  await port.resizeViewport(previous.contextId, next.viewportWidth, next.viewportHeight);
  return { recreated: false, descriptor: next, contextId: previous.contextId };
}
