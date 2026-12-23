import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const COMPUTER_APP_POLICIES = ['allow', 'ask', 'deny'] as const;
export type ComputerAppPolicy = (typeof COMPUTER_APP_POLICIES)[number];

export const computerAppRuleSchema = z.strictObject({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(160),
  policy: z.enum(COMPUTER_APP_POLICIES),
});
export type ComputerAppRule = z.infer<typeof computerAppRuleSchema>;

/** Computer use: off until switched on; which open apps may be seen or controlled, and what stops them. */
export const computerSettingsSchema = z.strictObject({
  enabled: z.boolean().default(false),
  /** `true`: click, type and scroll in a window. `false`: only look at it. */
  control: z.boolean().default(true),
  /** What happens for an app without a rule of its own. */
  rest: z.enum(['ask', 'deny']).default('ask'),
  /** Moving the mouse or typing pauses the agent until the user lets it go on. */
  pause: z.boolean().default(true),
  apps: z.array(computerAppRuleSchema).max(128).default([]),
});
export type ComputerSettings = z.output<typeof computerSettingsSchema>;

export const COMPUTER_SETTINGS_DEFAULTS: ComputerSettings = computerSettingsSchema.parse({});

/** Computer use: methods, events and settings on the app channel. */
export const COMPUTER_METHODS = {
  /** Visible programs with an open window on this computer. */
  'computer.openApps': appMethod(
    z.strictObject({}),
    z.strictObject({
      apps: z
        .array(z.strictObject({ id: z.string().min(1).max(160), name: z.string().min(1).max(160) }))
        .max(128),
    }),
  ),
} as const satisfies AppMethodMap;

export const COMPUTER_EVENTS = {} as const satisfies AppEventMap;

export const COMPUTER_SETTINGS = {
  computer: appSetting(computerSettingsSchema, COMPUTER_SETTINGS_DEFAULTS, [
    'enabled',
    'control',
    'rest',
    'pause',
    'apps',
  ]),
} as const satisfies AppSettingMap;
