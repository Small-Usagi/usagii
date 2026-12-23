import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Skills: methods, events and settings on the app channel. */
export const SKILLS_METHODS = {} as const satisfies AppMethodMap;

export const SKILLS_EVENTS = {} as const satisfies AppEventMap;

export const SKILLS_SETTINGS = {} as const satisfies AppSettingMap;
