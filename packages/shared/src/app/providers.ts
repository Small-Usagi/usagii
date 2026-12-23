import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Model providers and harnesses: methods, events and settings on the app channel. */
export const PROVIDERS_METHODS = {} as const satisfies AppMethodMap;

export const PROVIDERS_EVENTS = {} as const satisfies AppEventMap;

export const PROVIDERS_SETTINGS = {} as const satisfies AppSettingMap;
