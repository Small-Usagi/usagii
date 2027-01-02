import { z } from 'zod';
import { harnessManifestSchema } from './acp-manifest';
import { acpAuthMethodSchema } from './provider-oauth';

const safeStr = (max: number) => z.string().min(1).max(max);

/**
 * @primitive harnessRosterEntrySchema
 * @invariants Carries manifest, runtime mode, OS support, optional probed auth state, ACP auth methods, and custom login command without credentials.
 * @consumers `ProviderRegistryService`, `ProviderSession`, `HarnessesPage`, `HarnessSetupGuide`
 */
export const harnessRosterEntrySchema = z.strictObject({
  manifest: harnessManifestSchema,
  adapterMode: z.enum(['acp', 'structured_cli', 'rpc', 'pty']),
  osSupport: z
    .array(z.enum(['win32', 'wsl']))
    .min(1)
    .max(2),
  binaryPath: safeStr(512).nullable(),
  subscriptionLabel: safeStr(80),
  authState: z.enum(['authenticated', 'auth_required', 'unknown']).optional(),
  authMethods: z.array(acpAuthMethodSchema).max(16).optional(),
  loginCommand: safeStr(256).optional(),
});
export type HarnessRosterEntry = z.infer<typeof harnessRosterEntrySchema>;
