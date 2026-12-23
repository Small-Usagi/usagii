import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Settings of one project: methods, events and settings on the app channel. */
export const PROJECT_METHODS = {} as const satisfies AppMethodMap;

export const PROJECT_EVENTS = {} as const satisfies AppEventMap;

export const PROJECT_SETTINGS = {} as const satisfies AppSettingMap;
