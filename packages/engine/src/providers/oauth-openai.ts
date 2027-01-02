import type { OAuthModel } from '@usagii/shared';
import type { JwkKey } from './oauth-jwt';

/**
 * @primitive oauth-openai
 * @invariants
 * - Pins official OpenAI Sign in with ChatGPT issuer, dynamic client registration id, scopes, and resource URL.
 * - Rejects non-HTTPS discovery/JWKS URLs and redirects; filters models to `visibility === 'list'`; retries revocation up to 3 times.
 * @consumers `ProviderOAuthService`
 */
export const OPENAI_PROVIDER_ID = 'chatgpt-subscription';
export const OPENAI_ISSUER = 'https://auth.openai.com';
export const OPENAI_DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration';
export const OPENAI_AUTHORIZE_DEFAULT = 'https://auth.openai.com/api/accounts/authorize';
export const OPENAI_TOKEN_DEFAULT = 'https://auth.openai.com/api/accounts/oauth/token';
export const OPENAI_RESOURCE = 'https://api.openai.com/v1';
export const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
export const OPENAI_CALLBACK_PATH = '/auth/callback';
export const OPENAI_DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
export const OPENAI_SCOPES =
  'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const OPENAI_REQUIRED_SCOPE = 'chatgpt.tokens.use.direct';

const REVOKE_ATTEMPTS = 3;

export interface OidcDiscovery {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly revocationEndpoint?: string;
}

export function isAllowedOpenAiUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname === 'auth.openai.com';
  } catch {
    return false;
  }
}

export function parseOpenAiModelsPayload(raw: unknown): OAuthModel[] {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : [];
  const out: OAuthModel[] = [];
  for (const item of list) {
    if (out.length >= 256 || typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (rec.visibility !== 'list') continue;
    const slug =
      typeof rec.slug === 'string' && rec.slug
        ? rec.slug
        : typeof rec.id === 'string' && rec.id
          ? rec.id
          : '';
    if (!slug || slug.length > 128) continue;
    const displayName =
      typeof rec.display_name === 'string' && rec.display_name.trim()
        ? rec.display_name.trim().slice(0, 128)
        : slug;
    out.push({ modelId: slug, displayName });
  }
  return out;
}

export async function loadOpenAiDiscovery(fetchFn: typeof fetch): Promise<OidcDiscovery> {
  const res = await fetchFn(OPENAI_DISCOVERY_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error('discovery_failed');
  const json = (await res.json()) as Record<string, unknown>;
  if (json.issuer !== OPENAI_ISSUER) throw new Error('invalid_issuer');
  if (!isAllowedOpenAiUrl(json.jwks_uri)) throw new Error('invalid_jwks_uri');
  const authorizationEndpoint = isAllowedOpenAiUrl(json.authorization_endpoint)
    ? json.authorization_endpoint
    : OPENAI_AUTHORIZE_DEFAULT;
  const tokenEndpoint = isAllowedOpenAiUrl(json.token_endpoint)
    ? json.token_endpoint
    : OPENAI_TOKEN_DEFAULT;
  const revocationEndpoint = isAllowedOpenAiUrl(json.revocation_endpoint)
    ? json.revocation_endpoint
    : undefined;
  return {
    issuer: OPENAI_ISSUER,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri: json.jwks_uri,
    ...(revocationEndpoint ? { revocationEndpoint } : {}),
  };
}

export async function loadOpenAiJwks(fetchFn: typeof fetch, jwksUri: string): Promise<JwkKey[]> {
  const res = await fetchFn(jwksUri, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error('jwks_fetch_failed');
  const body = (await res.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) throw new Error('invalid_jwks');
  return body.keys as JwkKey[];
}

export async function revokeOpenAiRefreshToken(
  fetchFn: typeof fetch,
  endpoint: string | undefined,
  clientId: string,
  refreshToken: string,
): Promise<boolean> {
  if (!endpoint) return false;
  const body = new URLSearchParams({
    token: refreshToken,
    token_type_hint: 'refresh_token',
    client_id: clientId,
  }).toString();
  for (let attempt = 0; attempt < REVOKE_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return true;
      if (res.status < 500) return false;
    } catch {
      // Transient network error; retry below.
    }
    if (attempt + 1 < REVOKE_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  return false;
}
