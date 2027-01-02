import { z } from 'zod';
import { harnessManifestSchema } from './acp-manifest';
import { acpAuthMethodSchema } from './provider-oauth';

const safeStr = (max: number) => z.string().min(1).max(max);

export const harnessRosterEntrySchema = z.strictObject({
  manifest: harnessManifestSchema,
  adapterMode: z.enum(['acp', 'structured_cli', 'rpc', 'pty']),
  osSupport: z
    .array(z.enum(['win32', 'wsl']))
    .min(1)
    .max(2),
  binaryPath: safeStr(512).nullable(),
  subscriptionLabel: safeStr(80),
  authMethods: z.array(acpAuthMethodSchema).max(16).optional(),
  loginCommand: safeStr(256).optional(),
});
export type HarnessRosterEntry = z.infer<typeof harnessRosterEntrySchema>;
