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

/** In-app update preferences: install automatically or ask, and which release channel to follow. */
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

/** The in-app release log, newest first. */
export const RELEASE_LOG: readonly UpdateRelease[] = [
  {
    version: '0.2.0',
    date: '22 December 2026',
    added: [
      'Notifications when an agent is done or needs you.',
      'Connect GitHub, Linear and other services with one sign-in.',
      'Automatic backups you can go back to.',
    ],
    improved: ['Settings are easier to find, with tabs on every page.'],
    fixed: ['Deleting a chat now closes its browser tab too.'],
  },
  {
    version: '0.1.0',
    date: '4 December 2026',
    added: ['Agents can use the browser pane, and you can take over at any time.'],
    improved: ['Long chats open faster.'],
    fixed: ['The dev server button shows up again after a restart.'],
  },
  {
    version: '0.0.9',
    date: '20 November 2026',
    added: ['Run shell commands with /sh.'],
    fixed: ['Copying from the terminal keeps its line breaks.'],
  },
  {
    version: '0.0.8',
    date: '6 November 2026',
    improved: ['Themes switch without a flash.'],
  },
  {
    version: '0.0.7',
    date: '23 October 2026',
    fixed: ['Closing a split pane no longer moves the chat.'],
  },
];

export const updatesCheckStatusSchema = z.enum(['current', 'available', 'offline']);
export type UpdatesCheckStatus = z.infer<typeof updatesCheckStatusSchema>;

/** In-app updates: methods, events and settings on the app channel. */
export const UPDATES_METHODS = {
  /** Installed version and the release log. */
  'updates.info': appMethod(
    z.strictObject({}),
    z.strictObject({
      version: z.string().min(1).max(32),
      releases: z.array(updateReleaseSchema).max(64),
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
  'updates.checked': z.strictObject({
    checkId: z.string().min(1).max(64),
    status: updatesCheckStatusSchema,
    version: z.string().min(1).max(32).optional(),
    url: z.string().min(1).max(512).optional(),
    checkedAt: z.int().nonnegative(),
  }),
} as const satisfies AppEventMap;

export const UPDATES_SETTINGS = {
  updates: appSetting(updateSettingsSchema, UPDATE_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
