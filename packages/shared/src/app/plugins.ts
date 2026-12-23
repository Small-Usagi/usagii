import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Plugins: methods, events and settings on the app channel. */
export const PLUGINS_METHODS = {} as const satisfies AppMethodMap;

export const PLUGINS_EVENTS = {} as const satisfies AppEventMap;

export const PLUGINS_SETTINGS = {} as const satisfies AppSettingMap;
