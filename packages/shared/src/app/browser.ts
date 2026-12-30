import { z } from 'zod';
import { DEFAULT_BAR_DEVICES, RESPONSIVE_DEVICE_ID } from '../browser-device';
import { browserSettingsSchema } from '../browser-settings';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appSetting } from './contract';

/** Browser settings: what new tabs start with and what agents may do in the browser pane. */
export const BROWSER_METHODS = {} as const satisfies AppMethodMap;

export const BROWSER_EVENTS = {} as const satisfies AppEventMap;

export const BROWSER_SETTINGS = {
  browser: appSetting(
    z.strictObject({
      /** `null` until the user picks one. */
      homepage: browserSettingsSchema.shape.homepage.unwrap().nullable().default(null),
      playwrightEnabled: z.boolean().default(false),
      /** Preset a new browser tab starts with; `responsive` fits the pane. */
      screenSize: z.string().min(1).max(64).default(RESPONSIVE_DEVICE_ID),
      /** Presets starred for the device bar; the full list always has all of them. */
      barDevices: z
        .array(z.string().min(1).max(64))
        .max(64)
        .default([...DEFAULT_BAR_DEVICES]),
      /** Agents may open pages, click and type in tabs. */
      agentControl: z.boolean().default(true),
      /** Agents may ask for a password to be filled in. */
      agentPasswords: z.boolean().default(true),
      /** Agents may switch a tab's screen size. */
      agentResize: z.boolean().default(true),
    }),
    {
      homepage: null,
      playwrightEnabled: false,
      screenSize: RESPONSIVE_DEVICE_ID,
      barDevices: [...DEFAULT_BAR_DEVICES],
      agentControl: true,
      agentPasswords: true,
      agentResize: true,
    },
    ['agentControl', 'agentPasswords', 'agentResize'],
  ),
} as const satisfies AppSettingMap;
