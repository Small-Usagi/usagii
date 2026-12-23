import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** In-app updates: methods, events and settings on the app channel. */
export const UPDATES_METHODS = {} as const satisfies AppMethodMap;

export const UPDATES_EVENTS = {} as const satisfies AppEventMap;

export const UPDATES_SETTINGS = {} as const satisfies AppSettingMap;
