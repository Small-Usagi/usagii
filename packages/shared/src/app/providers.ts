import { z } from 'zod';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

const harnessId = z.string().min(1).max(64);

export const harnessInstallErrorSchema = z.enum([
  /** Neither the vendor's download nor npm could be reached. */
  'offline',
  /** The file or its checksum is wrong, or a package failed to install. */
  'download_failed',
  /** It installed, but never answered over the Agent Client Protocol, so it was removed. */
  'not_working',
]);
export type HarnessInstallError = z.infer<typeof harnessInstallErrorSchema>;

/** One harness Usagii can install into its own folder, and where that stands. */
export const harnessInstallSchema = z.strictObject({
  harnessId,
  /** Roughly what an install takes on disk. */
  approxBytes: z.int().positive(),
  /** Usagii's own copy; `null` when there is none (the user may still have one). */
  installed: z
    .strictObject({ version: z.string().min(1).max(64), bytes: z.int().nonnegative() })
    .nullable(),
  /** A newer version than the installed copy. */
  update: z.string().min(1).max(64).nullable(),
  job: z
    .strictObject({
      phase: z.enum(['preparing', 'downloading', 'checking']),
      received: z.int().nonnegative(),
      /** Unknown for npm packages. */
      total: z.int().positive().nullable(),
    })
    .nullable(),
  error: harnessInstallErrorSchema.nullable(),
});
export type HarnessInstall = z.infer<typeof harnessInstallSchema>;

/** Model providers and harnesses: methods, events and settings on the app channel. */
export const PROVIDERS_METHODS = {
  'harnesses.installs': appMethod(
    z.strictObject({}),
    z.strictObject({ installs: z.array(harnessInstallSchema).max(64) }),
  ),
  /** Installs a harness, or updates Usagii's copy. Answers at once; progress comes as events. */
  'harnesses.install': appMethod(z.strictObject({ harnessId }), z.strictObject({})),
  'harnesses.cancelInstall': appMethod(z.strictObject({ harnessId }), z.strictObject({})),
  /** Deletes Usagii's copy; a copy the user installed stays. */
  'harnesses.uninstall': appMethod(z.strictObject({ harnessId }), z.strictObject({})),
} as const satisfies AppMethodMap;

export const PROVIDERS_EVENTS = {
  'harnesses.installChanged': harnessInstallSchema,
  /** The harness reported other models than before; read the harnesses again. */
  'harnesses.modelsChanged': z.strictObject({ harnessId }),
  /** A provider lists other models than before; read the providers again. */
  'providers.modelsChanged': z.strictObject({}),
  /** The harnesses inside a WSL distro were checked; read the harnesses again. */
  'harnesses.wslChanged': z.strictObject({}),
} as const satisfies AppEventMap;

export const PROVIDERS_SETTINGS = {} as const satisfies AppSettingMap;
