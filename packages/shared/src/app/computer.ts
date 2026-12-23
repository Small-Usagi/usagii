import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Computer use: methods, events and settings on the app channel. */
export const COMPUTER_METHODS = {} as const satisfies AppMethodMap;

export const COMPUTER_EVENTS = {} as const satisfies AppEventMap;

export const COMPUTER_SETTINGS = {} as const satisfies AppSettingMap;
