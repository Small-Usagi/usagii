import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Appearance extras (code theme, device fonts): methods, events and settings on the app channel. */
export const APPEARANCE_METHODS = {} as const satisfies AppMethodMap;

export const APPEARANCE_EVENTS = {} as const satisfies AppEventMap;

export const APPEARANCE_SETTINGS = {} as const satisfies AppSettingMap;
