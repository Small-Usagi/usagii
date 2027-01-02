import type { OAuthAccountStatus, OAuthModel } from '@usagii/shared';
import { z } from 'zod';
import { type JwkKey, verifyIdToken } from './oauth-jwt';
import { loadOpenAiJwks, type OidcDiscovery, OPENAI_ISSUER, OPENAI_RESOURCE } from './oauth-openai';

/** Stored record for a direct OAuth provider; lives strictly inside `EngineSecretStore`. */
export const storedOAuthRecordSchema = z.strictObject({
  extAgentHostId: z.string().min(1).max(128),
  clientId: z.string().min(1).max(128).optional(),
  sub: z.string().min(1).max(256).optional(),
  email: z.string().max(256).optional(),
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  idToken: z.string().min(1).optional(),
  expiresAt: z.number().int().nonnegative().optional(),
  scopes: z.array(z.string().max(128)).max(32).optional(),
  /** Set when the last refresh failed so `getStatus` stays in `'error'` instead of `'signed_in'`. */
  lastErrorCode: z.string().max(64).optional(),
});
export type StoredOAuthRecord = z.infer<typeof storedOAuthRecordSchema>;

export interface SecretKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete?(key: string): Promise<void>;
}

export const oauthSecretKey = (providerId: string): string => `provider-oauth:${providerId}`;

export function sanitizeOAuthErrorCode(raw: string, fallback = 'oauth_failed'): string {
  const trimmed = raw.slice(0, 64);
  return /^[a-z0-9_:-]+$/i.test(trimmed) ? trimmed : fallback;
}

export function buildSignedOutStatus(
  providerId: string,
  stored: StoredOAuthRecord | null,
  prior?: OAuthAccountStatus,
): OAuthAccountStatus {
  const errorCode = stored?.lastErrorCode ?? prior?.errorCode;
  const isError = Boolean(stored?.lastErrorCode) || prior?.status === 'error';
  return {
    providerId,
    status: isError ? 'error' : 'signed_out',
    ...(stored?.email ? { email: stored.email } : {}),
    ...(isError && errorCode ? { errorCode } : {}),
    ...(prior?.remoteRevocationConfirmed !== undefined
      ? { remoteRevocationConfirmed: prior.remoteRevocationConfirmed }
      : {}),
    models: [],
  };
}

export function stripTokensForSignOut(
  stored: StoredOAuthRecord,
  lastErrorCode?: string,
): StoredOAuthRecord {
  return {
    extAgentHostId: stored.extAgentHostId,
    ...(stored.clientId ? { clientId: stored.clientId } : {}),
    ...(stored.sub ? { sub: stored.sub } : {}),
    ...(stored.email ? { email: stored.email } : {}),
    ...(lastErrorCode ? { lastErrorCode } : {}),
  };
}

export async function readOAuthRecord(
  secrets: SecretKv,
  providerId: string,
): Promise<StoredOAuthRecord | null> {
  const raw = await secrets.get(oauthSecretKey(providerId));
  if (!raw) return null;
  try {
    const parsed = storedOAuthRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeOAuthRecord(
  secrets: SecretKv,
  providerId: string,
  record: StoredOAuthRecord,
): Promise<void> {
  return secrets.set(oauthSecretKey(providerId), JSON.stringify(record));
}

export async function postOAuthTokenForm(
  fetchFn: typeof fetch,
  endpoint: string,
  fields: Record<string, string>,
): Promise<Response> {
  return fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({ ...fields, resource: OPENAI_RESOURCE }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
}

export async function verifyIdTokenWithJwksCache(params: {
  readonly fetchFn: typeof fetch;
  readonly discovery: OidcDiscovery;
  readonly idToken: string;
  readonly expectedAudience: string;
  readonly expectedNonce: string;
  readonly nowSec: number;
  readonly getCache: () => JwkKey[] | null;
  readonly setCache: (keys: JwkKey[]) => void;
}) {
  const load = async (force: boolean): Promise<JwkKey[]> => {
    const existing = params.getCache();
    if (!force && existing) return existing;
    const fetched = await loadOpenAiJwks(params.fetchFn, params.discovery.jwksUri);
    params.setCache(fetched);
    return fetched;
  };
  try {
    return await verifyIdToken({
      idToken: params.idToken,
      jwks: await load(false),
      expectedIssuer: OPENAI_ISSUER,
      expectedAudience: params.expectedAudience,
      expectedNonce: params.expectedNonce,
      nowSec: params.nowSec,
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'id_token_key_not_found') {
      return verifyIdToken({
        idToken: params.idToken,
        jwks: await load(true),
        expectedIssuer: OPENAI_ISSUER,
        expectedAudience: params.expectedAudience,
        expectedNonce: params.expectedNonce,
        nowSec: params.nowSec,
      });
    }
    throw error;
  }
}

export function buildSignedInStatus(
  providerId: string,
  email: string | undefined,
  expiresAt: number | undefined,
  models: OAuthModel[],
): OAuthAccountStatus {
  return {
    providerId,
    status: 'signed_in',
    ...(email ? { email, accountLabel: email } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    models,
  };
}

export function buildAuthorizeUrl(params: {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scopes: string;
  readonly resource: string;
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly extAgentHostId: string;
  readonly isReauth: boolean;
  readonly idToken?: string;
  readonly email?: string;
}): string {
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: params.scopes,
    resource: params.resource,
    state: params.state,
    nonce: params.nonce,
    code_challenge_method: 'S256',
    code_challenge: params.codeChallenge,
    ext_agent_host_id: params.extAgentHostId,
  });
  if (params.isReauth && params.idToken) qs.set('id_token_hint', params.idToken);
  if (params.isReauth && params.email) qs.set('login_hint', params.email);
  if (!params.isReauth) qs.set('agent_name_hint', 'Usagii');
  return `${params.authorizationEndpoint}?${qs.toString()}`;
}
