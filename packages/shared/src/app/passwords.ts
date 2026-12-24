import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Saved website passwords: methods, events and settings on the app channel. */
export const PASSWORDS_METHODS = {} as const satisfies AppMethodMap;

export const PASSWORDS_EVENTS = {} as const satisfies AppEventMap;

export const PASSWORDS_SETTINGS = {} as const satisfies AppSettingMap;
