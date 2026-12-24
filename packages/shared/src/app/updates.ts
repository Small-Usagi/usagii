import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const UPDATE_CHANNELS = ['stable', 'beta'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** In-app update preferences: look for a new version every day or only when asked, and which channel to follow. */
export const updateSettingsSchema = z.strictObject({
  automatic: z.boolean().default(false),
  channel: z.enum(UPDATE_CHANNELS).default('stable'),
});
export type UpdateSettings = z.output<typeof updateSettingsSchema>;

export const UPDATE_SETTINGS_DEFAULTS: UpdateSettings = updateSettingsSchema.parse({});

export const updateReleaseSchema = z.strictObject({
  version: z.string().min(1).max(32),
  date: z.string().min(1).max(64),
  added: z.array(z.string().min(1).max(280)).max(32).optional(),
  improved: z.array(z.string().min(1).max(280)).max(32).optional(),
  fixed: z.array(z.string().min(1).max(280)).max(32).optional(),
});
export type UpdateRelease = z.infer<typeof updateReleaseSchema>;

export const updatesCheckStatusSchema = z.enum(['current', 'available', 'offline']);
export type UpdatesCheckStatus = z.infer<typeof updatesCheckStatusSchema>;

/** What the newest check found. */
export const updateCheckSchema = z.strictObject({
  status: updatesCheckStatusSchema,
  version: z.string().min(1).max(32).optional(),
  url: z.string().min(1).max(512).optional(),
  checkedAt: z.int().nonnegative(),
});
export type UpdateCheck = z.infer<typeof updateCheckSchema>;

/** In-app updates: methods, events and settings on the app channel. */
export const UPDATES_METHODS = {
  /** Installed version, the published release notes (newest first) and what the newest check found. */
  'updates.info': appMethod(
    z.strictObject({}),
    z.strictObject({
      version: z.string().min(1).max(32),
      releases: z.array(updateReleaseSchema).max(64),
      last: updateCheckSchema.optional(),
    }),
  ),
  /** Starts a check; answers at once and reports through `updates.checked`. */
  'updates.check': appMethod(
    z.strictObject({}),
    z.strictObject({ checkId: z.string().min(1).max(64) }),
  ),
  /** Opens a release's download page in the browser. */
  'updates.open': appMethod(
    z.strictObject({ url: z.string().min(1).max(512) }),
    z.strictObject({}),
  ),
} as const satisfies AppMethodMap;

export const UPDATES_EVENTS = {
  'updates.checked': updateCheckSchema.extend({ checkId: z.string().min(1).max(64) }),
} as const satisfies AppEventMap;

export const UPDATES_SETTINGS = {
  updates: appSetting(updateSettingsSchema, UPDATE_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
