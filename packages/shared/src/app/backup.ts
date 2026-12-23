import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const BACKUP_REASONS = [
  'manual',
  'automatic',
  'before_update',
  'before_restore',
  'before_reset',
] as const;
export type BackupReason = (typeof BACKUP_REASONS)[number];

export const backupScheduleSchema = z.enum(['off', 'daily', 'weekly']);
export type BackupSchedule = z.infer<typeof backupScheduleSchema>;

/** Backup preferences: when automatic backups run, how many to keep, and where they go (empty = Documents). */
export const backupSettingsSchema = z.strictObject({
  every: backupScheduleSchema.default('daily'),
  keep: z.int().min(1).max(30).default(7),
  folder: z.string().max(1024).default(''),
});
export type BackupSettings = z.output<typeof backupSettingsSchema>;

export const BACKUP_SETTINGS_DEFAULTS: BackupSettings = backupSettingsSchema.parse({});

export const backupEntrySchema = z.strictObject({
  id: z.string().min(1).max(128),
  createdAt: z.int().nonnegative(),
  reason: z.enum(BACKUP_REASONS),
  byteLength: z.int().nonnegative(),
});
export type BackupEntry = z.infer<typeof backupEntrySchema>;

export const problemReportResultSchema = z.strictObject({
  saved: z.boolean(),
  fileName: z.string().min(1).max(160).optional(),
});

export const speedTestResultSchema = z.strictObject({
  ms: z.number().nonnegative(),
  ok: z.boolean(),
});

/** Backups, problem reports and Reset all settings: methods, events and settings on the app channel. */
export const BACKUP_METHODS = {
  'backups.list': appMethod(
    z.strictObject({}),
    z.strictObject({
      folder: z.string().min(1).max(1024),
      backups: z.array(backupEntrySchema).max(128),
      /** Chats with an agent at work, which a restore would stop. */
      working: z.int().nonnegative(),
      /** The engine started from a restored backup and the user hasn't closed the message yet. */
      restored: z.boolean(),
    }),
  ),
  /** Saves a backup now; returns the new entry. */
  'backups.create': appMethod(z.strictObject({}), z.strictObject({ backup: backupEntrySchema })),
  'backups.delete': appMethod(
    z.strictObject({ id: z.string().min(1).max(128) }),
    z.strictObject({}),
  ),
  /** Backs up the current state, then asks the desktop host to restart and restore the chosen backup. */
  'backups.restore': appMethod(
    z.strictObject({ id: z.string().min(1).max(128) }),
    z.strictObject({ restarting: z.boolean() }),
  ),
  /** Like `backups.restore`, from a backup file the user picked. */
  'backups.restoreFile': appMethod(
    z.strictObject({ path: z.string().min(1).max(1024) }),
    z.strictObject({ restarting: z.boolean() }),
  ),
  /** Closes the "Backup restored" message. */
  'backups.dismissRestored': appMethod(z.strictObject({}), z.strictObject({})),
  'backups.openLogs': appMethod(z.strictObject({}), z.strictObject({})),
  'backups.openFolder': appMethod(z.strictObject({}), z.strictObject({})),
  /** Makes a backup, then resets every app setting to its default. */
  'backups.resetSettings': appMethod(
    z.strictObject({}),
    z.strictObject({ backupId: z.string().min(1).max(128) }),
  ),
  /** Writes a report without chats or keys to the Downloads folder. */
  'backups.saveReport': appMethod(z.strictObject({}), problemReportResultSchema),
  /** Measures how fast the local database answers a small read. */
  'backups.speedTest': appMethod(z.strictObject({}), speedTestResultSchema),
} as const satisfies AppMethodMap;

export const BACKUP_EVENTS = {
  /** A backup was created or deleted: read the list again. */
  'backups.changed': z.strictObject({}),
} as const satisfies AppEventMap;

export const BACKUP_SETTINGS = {
  backup: appSetting(backupSettingsSchema, BACKUP_SETTINGS_DEFAULTS),
} as const satisfies AppSettingMap;
