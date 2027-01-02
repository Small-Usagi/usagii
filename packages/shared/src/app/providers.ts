import { z } from 'zod';
import { oauthAccountStatusSchema, oauthModelSchema } from '../provider-oauth';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

const harnessId = z.string().min(1).max(64);
const providerId = z.string().min(1).max(64);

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
  /** Runs ACP `authenticate` for an advertised auth method on an installed harness. */
  'harnesses.authenticate': appMethod(
    z.strictObject({ harnessId, methodId: z.string().min(1).max(128) }),
    z.strictObject({ ok: z.boolean() }),
  ),
  /** Lists safe status metadata for vendor-approved direct OAuth provider accounts. */
  'providers.oauth.status': appMethod(
    z.strictObject({}),
    z.strictObject({ accounts: z.array(oauthAccountStatusSchema).max(16) }),
  ),
  /** Starts a browser PKCE direct OAuth flow and returns the vendor authorization URL. */
  'providers.oauth.start': appMethod(
    z.strictObject({ providerId, mode: z.enum(['new', 'reauth']).optional() }),
    z.strictObject({ url: z.string().url().max(4096), account: oauthAccountStatusSchema }),
  ),
  /** Cancels an in-flight direct OAuth browser flow and returns the settled account status. */
  'providers.oauth.cancel': appMethod(
    z.strictObject({ providerId }),
    z.strictObject({ account: oauthAccountStatusSchema }),
  ),
  /** Revokes and clears a direct OAuth session from `EngineSecretStore`. */
  'providers.oauth.signOut': appMethod(
    z.strictObject({ providerId }),
    z.strictObject({ account: oauthAccountStatusSchema }),
  ),
  /** Refreshes the eligible model list for a signed-in direct OAuth provider. */
  'providers.oauth.models': appMethod(
    z.strictObject({ providerId }),
    z.strictObject({ models: z.array(oauthModelSchema).max(256) }),
  ),
} as const satisfies AppMethodMap;

export const PROVIDERS_EVENTS = {
  'harnesses.installChanged': harnessInstallSchema,
  /** The harness reported other models than before; read the harnesses again. */
  'harnesses.modelsChanged': z.strictObject({ harnessId }),
  /** A provider lists other models than before; read the providers again. */
  'providers.modelsChanged': z.strictObject({}),
  /** The harnesses inside a WSL distro were checked; read the harnesses again. */
  'harnesses.wslChanged': z.strictObject({}),
  /** A direct OAuth account transitioned state (signing_in, signed_in, signed_out, error). */
  'providers.oauth.changed': z.strictObject({ account: oauthAccountStatusSchema }),
} as const satisfies AppEventMap;

export const PROVIDERS_SETTINGS = {} as const satisfies AppSettingMap;
