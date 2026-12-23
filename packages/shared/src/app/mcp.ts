import type { AppEventMap, AppMethodMap, AppSettingMap } from './contract';

/** The user's own MCP servers: methods, events and settings on the app channel. */
export const MCP_METHODS = {} as const satisfies AppMethodMap;

export const MCP_EVENTS = {} as const satisfies AppEventMap;

export const MCP_SETTINGS = {} as const satisfies AppSettingMap;
