import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** Appearance extras (device fonts): methods, events and settings on the app channel. */
export const APPEARANCE_METHODS = {
  /** Names of the text fonts installed on this computer, sorted. Empty without the desktop host. */
  'appearance.deviceFonts': appMethod(
    z.strictObject({}),
    z.strictObject({ fonts: z.array(z.string().min(1).max(64)).max(4096) }),
  ),
} as const satisfies AppMethodMap;

export const APPEARANCE_EVENTS = {} as const satisfies AppEventMap;

export const APPEARANCE_SETTINGS = {} as const satisfies AppSettingMap;
