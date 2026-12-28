import { z } from 'zod';
import type { DeviceDescriptor } from './preview-protocol';

/** Preset id of an override that follows the pane size (toolbar "Responsive" with touch on). */
export const RESPONSIVE_DEVICE_ID = 'responsive';
export const CUSTOM_DEVICE_ID = 'custom';
export const CUSTOM_DEVICE_LABEL_KEY = 'preview.preset.custom';

/** Accepted viewport side for any device override, from the toolbar or an agent. */
export const DEVICE_SIDE_MIN = 160;
export const DEVICE_SIDE_MAX = 4320;
/** Bounds an agent's custom viewport is clamped to. */
export const AGENT_VIEWPORT_MIN = 240;
export const AGENT_VIEWPORT_MAX = 4096;
export const AGENT_DPR_MIN = 1;
export const AGENT_DPR_MAX = 4;

const tabId = z.string().regex(/^preview-\d{1,9}$/);
/** Printable ASCII only, because it becomes a request header. Empty means the browser's own. */
const userAgent = z
  .string()
  .max(512)
  .regex(/^[\x20-\x7e]*$/);
const side = z.int().min(DEVICE_SIDE_MIN).max(DEVICE_SIDE_MAX);

/**
 * @primitive Browser device state (`DeviceState`, `DeviceSnapshot`)
 * @invariants
 * - The Rust shell is the only writer of a tab's emulation. The toolbar (`tab_set_device`) and
 *   agents (`broker.device.set`) both send this shape; neither computes scale or position.
 * - `null` means no override. An empty `userAgent` keeps the browser's own.
 * - `revision` grows on every accepted write and is never reused, also across tabs.
 * @consumers `BrowserAgentService`, `BrokerClient`, `createPreviewTabSession`,
 * `src-tauri/src/preview_com.rs`, `src-tauri/src/preview_device.rs`
 */
export const deviceStateSchema = z.strictObject({
  presetId: z.string().min(1).max(64),
  labelKey: z.string().min(1).max(128),
  viewportWidth: side,
  viewportHeight: side,
  deviceScaleFactor: z.number().min(0.5).max(6),
  userAgent,
  orientation: z.enum(['portrait', 'landscape']),
  hasTouch: z.boolean(),
  isMobile: z.boolean(),
  certificationNotice: z.literal('emulated_not_real_device').optional(),
});
export type DeviceState = z.infer<typeof deviceStateSchema>;

const snapshotShape = {
  device: deviceStateSchema.nullable(),
  revision: z.int().nonnegative(),
  effectiveScale: z.number().positive().max(1),
};

/** A tab's live device state. `accepted` is false when a guarded write lost to a newer one. */
export const deviceSnapshotSchema = z.strictObject({ ...snapshotShape, accepted: z.boolean() });
export type DeviceSnapshot = z.infer<typeof deviceSnapshotSchema>;

/** Tauri event the shell sends when an agent changed or reset a tab's device. */
export const DEVICE_STATE_CHANGED_EVENT = 'preview://device-state-changed';
export const deviceStateChangedSchema = z.strictObject({ tabId, ...snapshotShape });
export type DeviceStateChanged = z.infer<typeof deviceStateChangedSchema>;

const clamped = (min: number, max: number) => (value: number) =>
  Math.min(max, Math.max(min, value));

const CUSTOM_ONLY = [
  'width',
  'height',
  'deviceScaleFactor',
  'isMobile',
  'hasTouch',
  'userAgent',
] as const;

/** Arguments of `browser_set_viewport`. Sizes and pixel ratio are clamped, not refused. */
export const browserSetViewportInputSchema = z
  .strictObject({
    tabId: tabId.optional(),
    mode: z.enum(['preset', 'custom', 'reset']),
    presetId: z.string().min(1).max(64).optional(),
    orientation: z.enum(['portrait', 'landscape']).optional(),
    width: z.int().transform(clamped(AGENT_VIEWPORT_MIN, AGENT_VIEWPORT_MAX)).optional(),
    height: z.int().transform(clamped(AGENT_VIEWPORT_MIN, AGENT_VIEWPORT_MAX)).optional(),
    deviceScaleFactor: z.number().transform(clamped(AGENT_DPR_MIN, AGENT_DPR_MAX)).optional(),
    isMobile: z.boolean().optional(),
    hasTouch: z.boolean().optional(),
    userAgent: userAgent.optional(),
    reload: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    const refuse = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (input.mode === 'preset' && input.presetId === undefined) {
      refuse('presetId', 'is required when mode is preset');
    }
    if (input.mode !== 'preset' && input.presetId !== undefined) {
      refuse('presetId', 'applies only when mode is preset');
    }
    if (input.mode === 'reset' && input.orientation !== undefined) {
      refuse('orientation', 'does not apply when mode is reset');
    }
    if (input.mode === 'custom') return;
    for (const name of CUSTOM_ONLY) {
      if (input[name] !== undefined) refuse(name, 'applies only when mode is custom');
    }
  });
export type BrowserSetViewportInput = z.infer<typeof browserSetViewportInputSchema>;

/** Result of `browser_set_viewport`, returned to the agent as JSON. */
export const browserSetViewportResultSchema = z.strictObject({
  tabId,
  revision: z.int().nonnegative(),
  applied: deviceStateSchema.nullable(),
  effectiveScale: z.number().positive().max(1),
  requiresReload: z.boolean(),
  dirtySinceSnapshot: z.literal(true),
});
export type BrowserSetViewportResult = z.infer<typeof browserSetViewportResultSchema>;

const NATIVE_DESKTOP: DeviceDescriptor = {
  presetId: 'desktop-1280',
  labelKey: 'preview.preset.desktop1280',
  viewportWidth: 1280,
  viewportHeight: 720,
  deviceScaleFactor: 1,
  userAgent: '',
  orientation: 'landscape',
  hasTouch: false,
  isMobile: false,
};
const IPAD: DeviceDescriptor = {
  presetId: 'tablet-ipad',
  labelKey: 'preview.preset.tabletIpad',
  viewportWidth: 820,
  viewportHeight: 1180,
  deviceScaleFactor: 2,
  userAgent:
    'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};
const IPHONE: DeviceDescriptor = {
  presetId: 'mobile-iphone-emulated',
  labelKey: 'preview.preset.mobileIphone',
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 3,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};
const PIXEL: DeviceDescriptor = {
  presetId: 'android-pixel-emulated',
  labelKey: 'preview.preset.androidPixel',
  viewportWidth: 412,
  viewportHeight: 915,
  deviceScaleFactor: 2.625,
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  orientation: 'portrait',
  hasTouch: true,
  isMobile: true,
  certificationNotice: 'emulated_not_real_device',
};

function sizePreset(
  profile: DeviceDescriptor,
  presetId: string,
  labelKey: string,
  viewportWidth: number,
  viewportHeight: number,
  deviceScaleFactor = profile.deviceScaleFactor,
): DeviceDescriptor {
  return { ...profile, presetId, labelKey, viewportWidth, viewportHeight, deviceScaleFactor };
}

/** The toolbar's "no fixed size" entry. */
export const RESPONSIVE_DEVICE = sizePreset(
  NATIVE_DESKTOP,
  RESPONSIVE_DEVICE_ID,
  'preview.preset.responsive',
  1280,
  720,
);

/** Fixed-size browser tab presets, shared by the toolbar menu and `browser_set_viewport`. */
export const BROWSER_DEVICE_PRESET_GROUPS = [
  {
    labelKey: 'preview.device.groupPhones',
    presets: [
      sizePreset(IPHONE, 'iphone-duo', 'preview.preset.iphoneDuo', 466, 678),
      {
        ...sizePreset(IPHONE, 'iphone-duo-unfolded', 'preview.preset.iphoneDuoUnfolded', 951, 669),
        orientation: 'landscape',
      },
      sizePreset(IPHONE, 'iphone-se', 'preview.preset.iphoneSe', 375, 667, 2),
      IPHONE,
      sizePreset(IPHONE, 'iphone-14-pro-max', 'preview.preset.iphone14ProMax', 430, 932),
      PIXEL,
    ],
  },
  {
    labelKey: 'preview.device.groupTablets',
    presets: [
      sizePreset(IPAD, 'ipad-mini', 'preview.preset.ipadMini', 744, 1133),
      sizePreset(IPAD, 'ipad-pro', 'preview.preset.ipadPro', 1024, 1366),
      IPAD,
    ],
  },
  {
    labelKey: 'preview.device.groupDesktop',
    presets: [
      sizePreset(NATIVE_DESKTOP, 'laptop', 'preview.preset.laptop', 1440, 900),
      NATIVE_DESKTOP,
    ],
  },
] as const;

export const BROWSER_DEVICE_PRESETS: readonly DeviceDescriptor[] =
  BROWSER_DEVICE_PRESET_GROUPS.flatMap(({ presets }): readonly DeviceDescriptor[] => presets);

/** Foldable devices: the preset of the outer screen, then the one of the unfolded inner screen. */
export const FOLDABLE_DEVICES: readonly { readonly folded: string; readonly unfolded: string }[] = [
  { folded: 'iphone-duo', unfolded: 'iphone-duo-unfolded' },
];

/** Presets the device bar shows until the user picks their own. */
export const DEFAULT_BAR_DEVICES: readonly string[] = [
  'iphone-duo',
  'iphone-se',
  IPHONE.presetId,
  PIXEL.presetId,
  'ipad-mini',
  'ipad-pro',
  IPAD.presetId,
  'laptop',
  NATIVE_DESKTOP.presetId,
];
