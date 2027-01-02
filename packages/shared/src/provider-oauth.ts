import { z } from 'zod';

/** Providers that support official, vendor-approved direct open-source OAuth (no CLI binary required). */
export const DIRECT_OAUTH_PROVIDER_IDS: ReadonlySet<string> = new Set(['chatgpt-subscription']);

/** True when a provider has an official vendor-approved direct OAuth integration in Usagii. */
export function supportsDirectOAuth(providerId: string): boolean {
  return DIRECT_OAUTH_PROVIDER_IDS.has(providerId);
}

/** One authentication method advertised by an ACP agent during `initialize`. */
export const acpAuthMethodSchema = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  description: z.string().max(256).optional(),
});
export type AcpAuthMethod = z.infer<typeof acpAuthMethodSchema>;

export const customHarnessLoginCommandSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((c) => !/[\0\r\n;&|`$<>]/.test(c), {
    message: 'custom login command cannot contain shell metacharacters',
  });

export const customHarnessStatusArgsSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(256)
      .refine((a) => !/[\0\r\n]/.test(a), {
        message: 'custom status arg cannot contain control characters',
      }),
  )
  .min(1)
  .max(8);

export const savedLoginMethodIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i);

export const oauthModelSchema = z.strictObject({
  modelId: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128),
});
export type OAuthModel = z.infer<typeof oauthModelSchema>;

export const oauthSignInStateSchema = z.enum(['signed_out', 'signing_in', 'signed_in', 'error']);
export type OAuthSignInState = z.infer<typeof oauthSignInStateSchema>;

/**
 * @primitive oauthAccountStatusSchema
 * @invariants
 * - Renderer-safe status of a vendor-approved direct OAuth integration.
 * - Never carries access tokens, refresh tokens, ID tokens, client secrets, or raw authorization URLs.
 * @consumers `ProviderOAuthService`, `PROVIDERS_METHODS`, `PROVIDERS_EVENTS`, `ProviderDetail`
 */
export const oauthAccountStatusSchema = z.strictObject({
  providerId: z.string().min(1).max(64),
  status: oauthSignInStateSchema,
  /** Optional display email from the validated ID token. */
  email: z.string().max(256).optional(),
  /** Stable non-secret display label for the registration (never a token). */
  accountLabel: z.string().max(128).optional(),
  /** Unix epoch ms when the current access token expires. */
  expiresAt: z.number().int().nonnegative().optional(),
  /** Set on sign-out: false when remote revocation failed and the user should check vendor settings. */
  remoteRevocationConfirmed: z.boolean().optional(),
  /** Bounded code-only diagnostic when `status === 'error'`. */
  errorCode: z.string().max(64).optional(),
  /** Eligible models returned by the provider's model listing endpoint while signed in. */
  models: z.array(oauthModelSchema).max(256),
});
export type OAuthAccountStatus = z.infer<typeof oauthAccountStatusSchema>;
