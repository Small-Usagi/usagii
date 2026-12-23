import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** The user's own slash commands: methods, events and settings on the app channel. */
export const COMMANDS_METHODS = {} as const satisfies AppMethodMap;

export const COMMANDS_EVENTS = {} as const satisfies AppEventMap;

export const COMMANDS_SETTINGS = {} as const satisfies AppSettingMap;
