import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

/** Model providers and harnesses: methods, events and settings on the app channel. */
export const PROVIDERS_METHODS = {
  /**
   * The terminal command that installs npm packages for every project, with the first package manager that works
   * here: Bun, then pnpm, then npm. `null` when there is none.
   */
  'providers.installCommand': appMethod(
    z.strictObject({
      packages: z
        .array(
          z
            .string()
            .max(214)
            .regex(/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/),
        )
        .min(1)
        .max(8),
    }),
    z.strictObject({ command: z.string().min(1).max(4096).nullable() }),
  ),
} as const satisfies AppMethodMap;

export const PROVIDERS_EVENTS = {} as const satisfies AppEventMap;

export const PROVIDERS_SETTINGS = {} as const satisfies AppSettingMap;
