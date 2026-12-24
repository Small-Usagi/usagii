import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Services connected with one sign-in: methods, events and settings on the app channel. */
export const INTEGRATIONS_METHODS = {} as const satisfies AppMethodMap;

export const INTEGRATIONS_EVENTS = {} as const satisfies AppEventMap;

export const INTEGRATIONS_SETTINGS = {} as const satisfies AppSettingMap;
