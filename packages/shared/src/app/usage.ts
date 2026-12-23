import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Usage of accounts that report it: methods, events and settings on the app channel. */
export const USAGE_METHODS = {} as const satisfies AppMethodMap;

export const USAGE_EVENTS = {} as const satisfies AppEventMap;

export const USAGE_SETTINGS = {} as const satisfies AppSettingMap;
