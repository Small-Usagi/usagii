import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** Who writes a chat summary: methods, events and settings on the app channel. */
export const COMPACTION_METHODS = {} as const satisfies AppMethodMap;

export const COMPACTION_EVENTS = {} as const satisfies AppEventMap;

export const COMPACTION_SETTINGS = {} as const satisfies AppSettingMap;
