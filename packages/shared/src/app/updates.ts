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

/** In-app update preferences: when to look for a new version, who installs it, and which channel to follow. */
export const updateSettingsSchema = z.strictObject({
  /** Looks after every start and once a day; nothing is downloaded without asking unless `install` is `auto`. */
  automatic: z.boolean().default(true),
  /** `auto` downloads by itself and installs the next time Usagii is opened. */
  install: z.enum(['ask', 'auto']).default('ask'),
  channel: z.enum(UPDATE_CHANNELS).default('stable'),
});
export type UpdateSettings = z.output<typeof updateSettingsSchema>;

export const UPDATE_SETTINGS_DEFAULTS: UpdateSettings = updateSettingsSchema.parse({});

const updateNoteSchema = z.strictObject({
  title: z.string().min(1).max(120).optional(),
  text: z.string().min(1).max(280),
});
export type UpdateNote = z.infer<typeof updateNoteSchema>;

export const updateReleaseSchema = z.strictObject({
  version: z.string().min(1).max(32),
  date: z.string().min(1).max(64),
  added: z.array(updateNoteSchema).max(32).optional(),
  improved: z.array(updateNoteSchema).max(32).optional(),
  fixed: z.array(updateNoteSchema).max(32).optional(),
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

/** Where the download and install of a found update stand. */
export const updateStateSchema = z.strictObject({
  /**
   * `waiting` restarts once no agent works; `refused` was damaged or not signed by Usagii; `failed` can be tried again.
   */
  phase: z.enum(['none', 'downloading', 'ready', 'waiting', 'installing', 'refused', 'failed']),
  version: z.string().min(1).max(32).optional(),
  received: z.int().nonnegative().optional(),
  total: z.int().nonnegative().optional(),
  /** Chats with an agent at work; restarting stops them. */
  working: z.int().nonnegative(),
});
export type UpdateState = z.infer<typeof updateStateSchema>;

/** In-app updates: methods, events and settings on the app channel. */
export const UPDATES_METHODS = {
  /** Installed version, the published release notes (newest first) and what the newest check found. */
  'updates.info': appMethod(
    z.strictObject({}),
    z.strictObject({
      version: z.string().min(1).max(32),
      releases: z.array(updateReleaseSchema).max(64),
      last: updateCheckSchema.optional(),
      /** Whether this copy can update itself. If not, `updates.open` leads to the download. */
      canInstall: z.boolean(),
      state: updateStateSchema,
      /** Set until Usagii closes when this is the first start after an update. */
      updatedFrom: z.string().min(1).max(32).optional(),
    }),
  ),
  /** Starts a check; answers at once and reports through `updates.checked`. */
  'updates.check': appMethod(
    z.strictObject({}),
    z.strictObject({ checkId: z.string().min(1).max(64) }),
  ),
  /** Downloads the version the newest check found; progress comes through `updates.state`. */
  'updates.download': appMethod(z.strictObject({}), z.strictObject({})),
  /** Stops a download, or the wait for working agents. */
  'updates.cancel': appMethod(z.strictObject({}), z.strictObject({})),
  /**
   * Backs up, installs and opens Usagii again. `now` fails with `agents_working` while agents work, unless
   * `stopAgents` is set; `idle` waits for them.
   */
  'updates.install': appMethod(
    z.strictObject({ when: z.enum(['now', 'idle']), stopAgents: z.boolean().default(false) }),
    z.strictObject({}),
  ),
  /** What this copy is and runs on, for the About page and problem reports. */
  'updates.about': appMethod(
    z.strictObject({}),
    z.strictObject({
      version: z.string().min(1).max(32),
      os: z.string().max(128),
      osBuild: z.string().max(64),
      webview: z.string().max(64).optional(),
      channel: z.enum(UPDATE_CHANNELS),
    }),
  ),
  /** Opens a release's download page in the browser. */
  'updates.open': appMethod(
    z.strictObject({ url: z.string().min(1).max(512) }),
    z.strictObject({}),
  ),
} as const satisfies AppMethodMap;

export const UPDATES_EVENTS = {
  'updates.checked': updateCheckSchema.extend({ checkId: z.string().min(1).max(64) }),
  'updates.state': updateStateSchema,
} as const satisfies AppEventMap;

export const UPDATES_SETTINGS = {
  updates: appSetting(updateSettingsSchema, UPDATE_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
