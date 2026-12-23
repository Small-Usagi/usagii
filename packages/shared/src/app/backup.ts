import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Backups, problem reports and Reset all settings: methods, events and settings on the app channel. */
export const BACKUP_METHODS = {} as const satisfies AppMethodMap;

export const BACKUP_EVENTS = {} as const satisfies AppEventMap;

export const BACKUP_SETTINGS = {} as const satisfies AppSettingMap;
