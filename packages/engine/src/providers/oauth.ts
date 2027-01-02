import { randomUUID } from 'node:crypto';
import {
  DIRECT_OAUTH_PROVIDER_IDS,
  type DirectOAuthRoute,
  type OAuthAccountStatus,
  type OAuthModel,
} from '@usagii/shared';
import { z } from 'zod';
import { type JwkKey, verifyIdToken } from './oauth-jwt';
import {
  createPkcePair,
  createRandomToken,
  type LoopbackListener,
  startLoopbackCallbackListener,
} from './oauth-loopback';
import {
  loadOpenAiDiscovery,
  loadOpenAiJwks,
  type OidcDiscovery,
  OPENAI_CALLBACK_PATH,
  OPENAI_DYNAMIC_CLIENT_ID,
  OPENAI_ISSUER,
  OPENAI_MODELS_URL,
  OPENAI_PROVIDER_ID,
  OPENAI_REQUIRED_SCOPE,
  OPENAI_RESOURCE,
  OPENAI_SCOPES,
  parseOpenAiModelsPayload,
  revokeOpenAiRefreshToken,
} from './oauth-openai';

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const REFRESH_SKEW_MS = 60_000;

const storedRecordSchema = z.strictObject({
  extAgentHostId: z.string().min(1).max(128),
  clientId: z.string().min(1).max(128).optional(),
  sub: z.string().min(1).max(256).optional(),
  email: z.string().max(256).optional(),
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  idToken: z.string().min(1).optional(),
  expiresAt: z.number().int().nonnegative().optional(),
  scopes: z.array(z.string().max(128)).max(32).optional(),
});
type StoredOAuthRecord = z.infer<typeof storedRecordSchema>;

export interface SecretKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface ProviderOAuthOptions {
  readonly secrets: SecretKv;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly onChange?: (account: OAuthAccountStatus) => void;
  readonly timeoutMs?: number;
}

const secretKey = (providerId: string) => `provider-oauth:${providerId}`;

/**
 * @primitive ProviderOAuthService
 * @invariants
 * - Implements only vendor-approved open-source dynamic-registration OAuth (OpenAI Sign in with ChatGPT).
 * - Persists all tokens, client registrations, and `ext_agent_host_id` strictly inside `EngineSecretStore`.
 * - Never sends tokens, client IDs, or authorization hints (`id_token_hint`) to the renderer or logs.
 * - Serializes rotating refresh-token exchanges per provider and verifies ID token JWTs against JWKS.
 * @consumers `registerProvidersFeature`, `ProviderRegistryService`
 */
export class ProviderOAuthService {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly inFlightSignIns = new Map<string, LoopbackListener>();
  private readonly refreshInFlight = new Map<string, Promise<StoredOAuthRecord | null>>();
  private readonly cachedModels = new Map<string, OAuthModel[]>();
  private readonly statuses = new Map<string, OAuthAccountStatus>();
  private discoveryCache: OidcDiscovery | null = null;
  private jwksCache: JwkKey[] | null = null;
  private disposed = false;

  constructor(private readonly options: ProviderOAuthOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  }

  /** Returns the opaque `DirectOAuthRoute` handle for a signed-in direct OAuth provider. */
  routeFor(providerId: string): DirectOAuthRoute | null {
    if (providerId !== OPENAI_PROVIDER_ID) return null;
    if (this.statuses.get(providerId)?.status !== 'signed_in') return null;
    return {
      kind: 'direct_oauth',
      providerId,
      credentialHandleId: secretKey(providerId),
      issuer: OPENAI_ISSUER,
      resource: OPENAI_RESOURCE,
    };
  }

  async listStatuses(): Promise<OAuthAccountStatus[]> {
    const out: OAuthAccountStatus[] = [];
    for (const providerId of DIRECT_OAUTH_PROVIDER_IDS) out.push(await this.getStatus(providerId));
    return out;
  }

  async getStatus(providerId: string): Promise<OAuthAccountStatus> {
    if (!DIRECT_OAUTH_PROVIDER_IDS.has(providerId)) {
      return { providerId, status: 'signed_out', models: [] };
    }
    if (this.inFlightSignIns.has(providerId)) {
      return { providerId, status: 'signing_in', models: this.cachedModels.get(providerId) ?? [] };
    }
    const stored = await this.readRecord(providerId);
    if (!stored?.accessToken || !stored.clientId) {
      const prior = this.statuses.get(providerId);
      const status: OAuthAccountStatus = {
        providerId,
        status: prior?.status === 'error' ? 'error' : 'signed_out',
        ...(stored?.email ? { email: stored.email } : {}),
        ...(prior?.errorCode ? { errorCode: prior.errorCode } : {}),
        ...(prior?.remoteRevocationConfirmed !== undefined
          ? { remoteRevocationConfirmed: prior.remoteRevocationConfirmed }
          : {}),
        models: [],
      };
      this.statuses.set(providerId, status);
      return status;
    }
    const status: OAuthAccountStatus = {
      providerId,
      status: 'signed_in',
      ...(stored.email ? { email: stored.email, accountLabel: stored.email } : {}),
      ...(stored.expiresAt !== undefined ? { expiresAt: stored.expiresAt } : {}),
      models: this.cachedModels.get(providerId) ?? [],
    };
    this.statuses.set(providerId, status);
    return status;
  }

  async startSignIn(
    providerId: string,
    mode: 'new' | 'reauth' = 'new',
  ): Promise<{ readonly url: string; readonly account: OAuthAccountStatus }> {
    if (providerId !== OPENAI_PROVIDER_ID) throw new Error('unsupported_oauth_provider');
    this.cancelSignIn(providerId);
    const discovery = await this.getDiscovery();
    const existing = await this.readRecord(providerId);
    const isReauth = mode === 'reauth' && Boolean(existing?.clientId);
    const extAgentHostId = existing?.extAgentHostId ?? `urn:uuid:${randomUUID()}`;
    const pkce = createPkcePair();
    const state = createRandomToken();
    const nonce = createRandomToken();
    const listener = startLoopbackCallbackListener({
      path: OPENAI_CALLBACK_PATH,
      expectedState: state,
      timeoutMs: this.timeoutMs,
    });
    this.inFlightSignIns.set(providerId, listener);

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: isReauth && existing?.clientId ? existing.clientId : OPENAI_DYNAMIC_CLIENT_ID,
      redirect_uri: listener.redirectUri,
      scope: OPENAI_SCOPES,
      resource: OPENAI_RESOURCE,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: pkce.challenge,
      ext_agent_host_id: extAgentHostId,
    });
    if (isReauth && existing?.idToken) params.set('id_token_hint', existing.idToken);
    if (isReauth && existing?.email) params.set('login_hint', existing.email);
    if (!isReauth) params.set('agent_name_hint', 'Usagii');

    const authUrl = `${discovery.authorizationEndpoint}?${params.toString()}`;
    const pendingStatus: OAuthAccountStatus = {
      providerId,
      status: 'signing_in',
      ...(existing?.email ? { email: existing.email } : {}),
      models: this.cachedModels.get(providerId) ?? [],
    };
    this.emit(pendingStatus);
    void this.finishSignIn({
      providerId,
      listener,
      discovery,
      extAgentHostId,
      expectedClientId: isReauth ? existing?.clientId : undefined,
      expectedSub: isReauth ? existing?.sub : undefined,
      expectedNonce: nonce,
      codeVerifier: pkce.verifier,
      prior: existing,
    });
    return { url: authUrl, account: pendingStatus };
  }

  cancelSignIn(providerId: string): void {
    const active = this.inFlightSignIns.get(providerId);
    if (!active) return;
    active.cancel();
    active.stop();
    this.inFlightSignIns.delete(providerId);
  }

  async signOut(providerId: string): Promise<OAuthAccountStatus> {
    this.cancelSignIn(providerId);
    const stored = await this.readRecord(providerId);
    let remoteRevocationConfirmed = true;
    if (stored?.refreshToken && stored.clientId) {
      const endpoint = await this.getDiscovery()
        .then((d) => d.revocationEndpoint)
        .catch(() => undefined);
      remoteRevocationConfirmed = await revokeOpenAiRefreshToken(
        this.fetchFn,
        endpoint,
        stored.clientId,
        stored.refreshToken,
      );
    }
    this.cachedModels.delete(providerId);
    if (stored) {
      await this.writeRecord(providerId, {
        extAgentHostId: stored.extAgentHostId,
        ...(stored.clientId ? { clientId: stored.clientId } : {}),
        ...(stored.sub ? { sub: stored.sub } : {}),
        ...(stored.email ? { email: stored.email } : {}),
      });
    }
    const status: OAuthAccountStatus = {
      providerId,
      status: 'signed_out',
      ...(stored?.email ? { email: stored.email } : {}),
      remoteRevocationConfirmed,
      models: [],
    };
    this.emit(status);
    return status;
  }

  /** Returns a fresh access token, refreshing serially when near expiry; never logs the token. */
  async getAccessToken(providerId: string): Promise<string | null> {
    const stored = await this.readRecord(providerId);
    if (!stored?.accessToken || !stored.clientId) return null;
    if (stored.expiresAt === undefined || stored.expiresAt - REFRESH_SKEW_MS > this.now()) {
      return stored.accessToken;
    }
    return (await this.refresh(providerId))?.accessToken ?? null;
  }

  async fetchModels(providerId: string): Promise<OAuthModel[]> {
    const ask = (token: string) =>
      this.fetchFn(OPENAI_MODELS_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    const token = await this.getAccessToken(providerId);
    if (!token) return [];
    let res = await ask(token);
    if (res.status === 401) {
      const refreshed = await this.refresh(providerId);
      if (!refreshed?.accessToken) return [];
      res = await ask(refreshed.accessToken);
    }
    if (!res.ok) return [];
    const models = parseOpenAiModelsPayload(await res.json());
    this.cachedModels.set(providerId, models);
    await this.emitCurrent(providerId);
    return models;
  }

  dispose(): void {
    this.disposed = true;
    for (const providerId of [...this.inFlightSignIns.keys()]) this.cancelSignIn(providerId);
  }

  private async finishSignIn(ctx: {
    readonly providerId: string;
    readonly listener: LoopbackListener;
    readonly discovery: OidcDiscovery;
    readonly extAgentHostId: string;
    readonly expectedClientId?: string;
    readonly expectedSub?: string;
    readonly expectedNonce: string;
    readonly codeVerifier: string;
    readonly prior: StoredOAuthRecord | null;
  }): Promise<void> {
    try {
      const callback = await ctx.listener.result;
      if (this.inFlightSignIns.get(ctx.providerId) !== ctx.listener) return;
      if (!callback.code) {
        if (callback.error === 'cancelled') {
          this.inFlightSignIns.delete(ctx.providerId);
          await this.emitCurrent(ctx.providerId);
          return;
        }
        throw new Error(callback.error ?? 'oauth_callback_failed');
      }
      const issuedClientId = callback.clientId ?? ctx.expectedClientId;
      if (!issuedClientId) throw new Error('missing_client_id');

      const tokenRes = await this.fetchFn(ctx.discovery.tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: issuedClientId,
          code: callback.code,
          redirect_uri: ctx.listener.redirectUri,
          code_verifier: ctx.codeVerifier,
          resource: OPENAI_RESOURCE,
        }).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!tokenRes.ok) throw new Error('token_exchange_failed');
      const tokenJson = (await tokenRes.json()) as Record<string, unknown>;
      const accessToken = typeof tokenJson.access_token === 'string' ? tokenJson.access_token : '';
      const idToken = typeof tokenJson.id_token === 'string' ? tokenJson.id_token : '';
      const refreshToken =
        typeof tokenJson.refresh_token === 'string' ? tokenJson.refresh_token : undefined;
      const scopes = (typeof tokenJson.scope === 'string' ? tokenJson.scope : '')
        .split(/\s+/)
        .filter(Boolean);
      const expiresIn = typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600;
      if (!accessToken || !idToken) throw new Error('invalid_token_response');
      if (!scopes.includes(OPENAI_REQUIRED_SCOPE)) throw new Error('missing_required_scope');

      const claims = await this.verifyWithJwks(
        ctx.discovery,
        idToken,
        issuedClientId,
        ctx.expectedNonce,
      );
      if (ctx.expectedSub && claims.sub !== ctx.expectedSub) throw new Error('subject_mismatch');
      const expiresAt = this.now() + expiresIn * 1000;
      await this.writeRecord(ctx.providerId, {
        extAgentHostId: ctx.extAgentHostId,
        clientId: issuedClientId,
        sub: claims.sub,
        ...(claims.email ? { email: claims.email } : {}),
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
        idToken,
        expiresAt,
        scopes,
      });
      this.inFlightSignIns.delete(ctx.providerId);
      const models = await this.fetchModels(ctx.providerId).catch(() => []);
      if (this.disposed) return;
      this.emit({
        providerId: ctx.providerId,
        status: 'signed_in',
        ...(claims.email ? { email: claims.email, accountLabel: claims.email } : {}),
        expiresAt,
        models,
      });
    } catch (error) {
      if (this.inFlightSignIns.get(ctx.providerId) === ctx.listener) {
        this.inFlightSignIns.delete(ctx.providerId);
      }
      if (this.disposed) return;
      const code = error instanceof Error ? error.message.slice(0, 64) : 'oauth_failed';
      this.emit({
        providerId: ctx.providerId,
        status: 'error',
        ...(ctx.prior?.email ? { email: ctx.prior.email } : {}),
        errorCode: /^[a-z0-9_:-]+$/i.test(code) ? code : 'oauth_failed',
        models: [],
      });
    } finally {
      ctx.listener.stop();
    }
  }

  private refresh(providerId: string): Promise<StoredOAuthRecord | null> {
    const running = this.refreshInFlight.get(providerId);
    if (running) return running;
    const promise = this.runRefresh(providerId).finally(() =>
      this.refreshInFlight.delete(providerId),
    );
    this.refreshInFlight.set(providerId, promise);
    return promise;
  }

  private async runRefresh(providerId: string): Promise<StoredOAuthRecord | null> {
    const stored = await this.readRecord(providerId);
    if (!stored?.refreshToken || !stored.clientId) return null;
    const discovery = await this.getDiscovery();
    const res = await this.fetchFn(discovery.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: stored.clientId,
        refresh_token: stored.refreshToken,
        resource: OPENAI_RESOURCE,
      }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      this.emit({
        providerId,
        status: 'error',
        ...(stored.email ? { email: stored.email } : {}),
        errorCode: 'refresh_failed',
        models: [],
      });
      return null;
    }
    const json = (await res.json()) as Record<string, unknown>;
    const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
    if (!accessToken) return null;
    const next: StoredOAuthRecord = {
      ...stored,
      accessToken,
      refreshToken:
        typeof json.refresh_token === 'string' ? json.refresh_token : stored.refreshToken,
      expiresAt: this.now() + (typeof json.expires_in === 'number' ? json.expires_in : 3600) * 1000,
    };
    await this.writeRecord(providerId, next);
    await this.emitCurrent(providerId);
    return next;
  }

  private async getDiscovery(): Promise<OidcDiscovery> {
    if (!this.discoveryCache) this.discoveryCache = await loadOpenAiDiscovery(this.fetchFn);
    return this.discoveryCache;
  }

  private async verifyWithJwks(
    discovery: OidcDiscovery,
    idToken: string,
    expectedAudience: string,
    expectedNonce: string,
  ) {
    const load = async (force: boolean): Promise<JwkKey[]> => {
      if (!force && this.jwksCache) return this.jwksCache;
      this.jwksCache = await loadOpenAiJwks(this.fetchFn, discovery.jwksUri);
      return this.jwksCache;
    };
    try {
      return await verifyIdToken({
        idToken,
        jwks: await load(false),
        expectedIssuer: OPENAI_ISSUER,
        expectedAudience,
        expectedNonce,
        nowSec: Math.floor(this.now() / 1000),
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'id_token_key_not_found') {
        return verifyIdToken({
          idToken,
          jwks: await load(true),
          expectedIssuer: OPENAI_ISSUER,
          expectedAudience,
          expectedNonce,
          nowSec: Math.floor(this.now() / 1000),
        });
      }
      throw error;
    }
  }

  private async readRecord(providerId: string): Promise<StoredOAuthRecord | null> {
    const raw = await this.options.secrets.get(secretKey(providerId));
    if (!raw) return null;
    try {
      const parsed = storedRecordSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private writeRecord(providerId: string, record: StoredOAuthRecord): Promise<void> {
    return this.options.secrets.set(secretKey(providerId), JSON.stringify(record));
  }

  private async emitCurrent(providerId: string): Promise<void> {
    this.emit(await this.getStatus(providerId));
  }

  private emit(status: OAuthAccountStatus): void {
    this.statuses.set(status.providerId, status);
    this.options.onChange?.(status);
  }
}
