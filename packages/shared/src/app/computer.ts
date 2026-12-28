import { z } from 'zod';
import { hotkeyChordStringSchema } from '../hotkeys';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';

export const COMPUTER_APP_POLICIES = ['allow', 'ask', 'deny'] as const;
export type ComputerAppPolicy = (typeof COMPUTER_APP_POLICIES)[number];

const programPathSchema = z.string().min(1).max(1_024);

export const computerAppRuleSchema = z.strictObject({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(160),
  policy: z.enum(COMPUTER_APP_POLICIES),
  /**
   * Which program of that name the rule is about, as the desktop host spells it. "Always allow" counts only for that
   * one. A rule without it, from before Usagii kept it, gets the path of the program it is used for next.
   */
  path: programPathSchema.optional(),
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
        .array(
          z.strictObject({
            id: z.string().min(1).max(160),
            name: z.string().min(1).max(160),
            path: programPathSchema.optional(),
          }),
        )
        .max(128),
    }),
  ),
  /** Stops every running agent, like the stop shortcut, which only works while one controls the computer. */
  'computer.stopEverything': appMethod(z.strictObject({}), z.strictObject({})),
  /** Whether Windows would give Usagii these keys as the stop shortcut. Only tried, not kept. */
  'computer.abortKeys.check': appMethod(
    z.strictObject({ keys: hotkeyChordStringSchema }),
    z.strictObject({
      problem: z.enum(['too_simple', 'reserved', 'unsupported', 'taken']).nullable(),
    }),
  ),
  /**
   * Settings is recording keys, so the stop shortcut stops nothing for the next seconds. Settings says so again
   * while it lasts, and `on: false` as soon as it is over.
   */
  'computer.abortKeys.recording': appMethod(
    z.strictObject({ on: z.boolean() }),
    z.strictObject({}),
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
