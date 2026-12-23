import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Agents and their per-project choices: methods, events and settings on the app channel. */
export const AGENTS_METHODS = {} as const satisfies AppMethodMap;

export const AGENTS_EVENTS = {} as const satisfies AppEventMap;

export const AGENTS_SETTINGS = {} as const satisfies AppSettingMap;
