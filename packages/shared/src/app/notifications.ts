import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Notifications, sounds and taskbar alerts: methods, events and settings on the app channel. */
export const NOTIFICATIONS_METHODS = {} as const satisfies AppMethodMap;

export const NOTIFICATIONS_EVENTS = {} as const satisfies AppEventMap;

export const NOTIFICATIONS_SETTINGS = {} as const satisfies AppSettingMap;
