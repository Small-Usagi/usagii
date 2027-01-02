import { randomUUID } from 'node:crypto';
import {
  DIRECT_OAUTH_PROVIDER_IDS,
  type DirectOAuthRoute,
  type OAuthAccountStatus,
  type OAuthModel,
} from '@usagii/shared';
import type { JwkKey } from './oauth-jwt';
import {
  createPkcePair,
  createRandomToken,
  type LoopbackListener,
  startLoopbackCallbackListener,
} from './oauth-loopback';
import {
  loadOpenAiDiscovery,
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
import {
  buildAuthorizeUrl,
  buildSignedInStatus,
  buildSignedOutStatus,
  oauthSecretKey,
  postOAuthTokenForm,
  readOAuthRecord,
  type SecretKv,
  type StoredOAuthRecord,
  sanitizeOAuthErrorCode,
  stripTokensForSignOut,
  verifyIdTokenWithJwksCache,
  writeOAuthRecord,
} from './oauth-record';

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const REFRESH_SKEW_MS = 60_000;

export type { SecretKv };

export interface ProviderOAuthOptions {
  readonly secrets: SecretKv;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly onChange?: (account: OAuthAccountStatus) => void;
  readonly timeoutMs?: number;
}

/**
 * @primitive ProviderOAuthService
 * @invariants
 * - Implements only vendor-approved open-source dynamic-registration OAuth (OpenAI Sign in with ChatGPT).
 * - Persists all tokens, client registrations, and `ext_agent_host_id` strictly inside `EngineSecretStore`.
 * - Never sends tokens or client IDs in status events or logs; only the transient authorization URL returned by
 *   `providers.oauth.start` may include `id_token_hint` on reauth for the system browser (see `SECURITY.md`).
 * - Serializes rotating refresh-token exchanges and guards writes/events with per-provider generation checks.
 * @consumers `registerProvidersFeature`, `ProviderRegistryService`
 */
export class ProviderOAuthService {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly inFlightSignIns = new Map<string, LoopbackListener>();
  private readonly refreshInFlight = new Map<string, Promise<StoredOAuthRecord | null>>();
  private readonly generations = new Map<string, number>();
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
      credentialHandleId: oauthSecretKey(providerId),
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
    const stored = await readOAuthRecord(this.options.secrets, providerId);
    if (!stored?.accessToken || !stored.clientId || stored.lastErrorCode) {
      const status = buildSignedOutStatus(providerId, stored, this.statuses.get(providerId));
      this.statuses.set(providerId, status);
      return status;
    }
    const status = buildSignedInStatus(
      providerId,
      stored.email,
      stored.expiresAt,
      this.cachedModels.get(providerId) ?? [],
    );
    this.statuses.set(providerId, status);
    return status;
  }

  async startSignIn(
    providerId: string,
    mode: 'new' | 'reauth' = 'new',
  ): Promise<{ readonly url: string; readonly account: OAuthAccountStatus }> {
    if (providerId !== OPENAI_PROVIDER_ID) throw new Error('unsupported_oauth_provider');
    this.stopActiveListener(providerId);
    const generation = this.bumpGeneration(providerId);
    const discovery = await this.getDiscovery();
    if (this.disposed || this.generationOf(providerId) !== generation) {
      throw new Error('oauth_cancelled');
    }
    const existing = await readOAuthRecord(this.options.secrets, providerId);
    if (this.disposed || this.generationOf(providerId) !== generation) {
      throw new Error('oauth_cancelled');
    }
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

    const authUrl = buildAuthorizeUrl({
      authorizationEndpoint: discovery.authorizationEndpoint,
      clientId: isReauth && existing?.clientId ? existing.clientId : OPENAI_DYNAMIC_CLIENT_ID,
      redirectUri: listener.redirectUri,
      scopes: OPENAI_SCOPES,
      resource: OPENAI_RESOURCE,
      state,
      nonce,
      codeChallenge: pkce.challenge,
      extAgentHostId,
      isReauth,
      idToken: existing?.idToken,
      email: existing?.email,
    });
    const pendingStatus: OAuthAccountStatus = {
      providerId,
      status: 'signing_in',
      ...(existing?.email ? { email: existing.email } : {}),
      models: this.cachedModels.get(providerId) ?? [],
    };
    this.emit(pendingStatus);
    void this.finishSignIn({
      providerId,
      generation,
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

  async cancelSignIn(providerId: string): Promise<OAuthAccountStatus> {
    this.bumpGeneration(providerId);
    this.stopActiveListener(providerId);
    const status = await this.getStatus(providerId);
    if (!this.disposed) this.emit(status);
    return status;
  }

  async signOut(providerId: string): Promise<OAuthAccountStatus> {
    const generation = this.bumpGeneration(providerId);
    this.stopActiveListener(providerId);
    await this.refreshInFlight.get(providerId)?.catch(() => null);
    const stored = await readOAuthRecord(this.options.secrets, providerId);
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
    if (this.generationOf(providerId) !== generation) return this.getStatus(providerId);
    this.cachedModels.delete(providerId);
    if (stored) {
      await writeOAuthRecord(this.options.secrets, providerId, stripTokensForSignOut(stored));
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
    const stored = await readOAuthRecord(this.options.secrets, providerId);
    if (!stored?.accessToken || !stored.clientId || stored.lastErrorCode) return null;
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
    try {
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
      if (!this.disposed) await this.emitCurrent(providerId);
      return models;
    } catch {
      return [];
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const providerId of [...this.inFlightSignIns.keys()]) {
      this.bumpGeneration(providerId);
      this.stopActiveListener(providerId);
    }
  }

  private generationOf(id: string): number {
    return this.generations.get(id) ?? 0;
  }
  private bumpGeneration(id: string): number {
    const next = this.generationOf(id) + 1;
    this.generations.set(id, next);
    return next;
  }
  private stopActiveListener(providerId: string): void {
    const active = this.inFlightSignIns.get(providerId);
    if (!active) return;
    this.inFlightSignIns.delete(providerId);
    active.cancel();
    active.stop();
  }

  private isSignInCurrent(providerId: string, listener: LoopbackListener, gen: number): boolean {
    return (
      !this.disposed &&
      this.inFlightSignIns.get(providerId) === listener &&
      this.generationOf(providerId) === gen
    );
  }

  private async finishSignIn(ctx: {
    readonly providerId: string;
    readonly generation: number;
    readonly listener: LoopbackListener;
    readonly discovery: OidcDiscovery;
    readonly extAgentHostId: string;
    readonly expectedClientId?: string;
    readonly expectedSub?: string;
    readonly expectedNonce: string;
    readonly codeVerifier: string;
    readonly prior: StoredOAuthRecord | null;
  }): Promise<void> {
    const isCurrent = () => this.isSignInCurrent(ctx.providerId, ctx.listener, ctx.generation);
    try {
      const callback = await ctx.listener.result;
      if (!isCurrent()) return;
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

      const tokenRes = await postOAuthTokenForm(this.fetchFn, ctx.discovery.tokenEndpoint, {
        grant_type: 'authorization_code',
        client_id: issuedClientId,
        code: callback.code,
        redirect_uri: ctx.listener.redirectUri,
        code_verifier: ctx.codeVerifier,
      });
      if (!tokenRes.ok) throw new Error('token_exchange_failed');
      const tokenJson = (await tokenRes.json()) as Record<string, unknown>;
      const accessToken = typeof tokenJson.access_token === 'string' ? tokenJson.access_token : '';
      const idToken = typeof tokenJson.id_token === 'string' ? tokenJson.id_token : '';
      const refreshToken =
        typeof tokenJson.refresh_token === 'string'
          ? tokenJson.refresh_token
          : ctx.prior?.refreshToken;
      const scopes = (typeof tokenJson.scope === 'string' ? tokenJson.scope : '')
        .split(/\s+/)
        .filter(Boolean);
      const expiresIn = typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600;
      if (!accessToken || !idToken) throw new Error('invalid_token_response');
      if (!scopes.includes(OPENAI_REQUIRED_SCOPE)) throw new Error('missing_required_scope');

      const claims = await verifyIdTokenWithJwksCache({
        fetchFn: this.fetchFn,
        discovery: ctx.discovery,
        idToken,
        expectedAudience: issuedClientId,
        expectedNonce: ctx.expectedNonce,
        nowSec: Math.floor(this.now() / 1000),
        getCache: () => this.jwksCache,
        setCache: (keys) => {
          this.jwksCache = keys;
        },
      });
      if (ctx.expectedSub && claims.sub !== ctx.expectedSub) throw new Error('subject_mismatch');
      if (!isCurrent()) return;
      const expiresAt = this.now() + expiresIn * 1000;
      await writeOAuthRecord(this.options.secrets, ctx.providerId, {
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
      if (!isCurrent()) return;
      this.inFlightSignIns.delete(ctx.providerId);
      const status = buildSignedInStatus(
        ctx.providerId,
        claims.email,
        expiresAt,
        this.cachedModels.get(ctx.providerId) ?? [],
      );
      this.emit(status);
      const models = await this.fetchModels(ctx.providerId);
      if (this.disposed || this.generationOf(ctx.providerId) !== ctx.generation) return;
      this.emit({ ...status, models });
    } catch (error) {
      const stillCurrent = isCurrent();
      if (this.inFlightSignIns.get(ctx.providerId) === ctx.listener) {
        this.inFlightSignIns.delete(ctx.providerId);
      }
      if (!stillCurrent) return;
      this.emit({
        providerId: ctx.providerId,
        status: 'error',
        ...(ctx.prior?.email ? { email: ctx.prior.email } : {}),
        errorCode: sanitizeOAuthErrorCode(error instanceof Error ? error.message : 'oauth_failed'),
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

  private async failRefresh(
    providerId: string,
    stored: StoredOAuthRecord,
    generation: number,
    errorCode: string,
    clearTokens: boolean,
  ): Promise<null> {
    if (this.disposed || this.generationOf(providerId) !== generation) return null;
    const next = clearTokens
      ? stripTokensForSignOut(stored, errorCode)
      : { ...stored, lastErrorCode: errorCode };
    await writeOAuthRecord(this.options.secrets, providerId, next);
    if (this.disposed || this.generationOf(providerId) !== generation) return null;
    this.emit({
      providerId,
      status: 'error',
      ...(stored.email ? { email: stored.email } : {}),
      errorCode,
      models: [],
    });
    return null;
  }

  private async runRefresh(providerId: string): Promise<StoredOAuthRecord | null> {
    const generation = this.generationOf(providerId);
    const stored = await readOAuthRecord(this.options.secrets, providerId);
    if (!stored?.refreshToken || !stored.clientId) return null;
    try {
      const discovery = await this.getDiscovery();
      const res = await postOAuthTokenForm(this.fetchFn, discovery.tokenEndpoint, {
        grant_type: 'refresh_token',
        client_id: stored.clientId,
        refresh_token: stored.refreshToken,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const invalidGrant = body?.error === 'invalid_grant';
        return this.failRefresh(
          providerId,
          stored,
          generation,
          invalidGrant ? 'invalid_grant' : 'refresh_failed',
          invalidGrant,
        );
      }
      const json = (await res.json()) as Record<string, unknown>;
      const accessToken = typeof json.access_token === 'string' ? json.access_token : '';
      if (!accessToken) {
        return this.failRefresh(providerId, stored, generation, 'refresh_failed', false);
      }
      if (this.disposed || this.generationOf(providerId) !== generation) return null;
      const { lastErrorCode: _cleared, ...base } = stored;
      const next: StoredOAuthRecord = {
        ...base,
        accessToken,
        refreshToken:
          typeof json.refresh_token === 'string' ? json.refresh_token : stored.refreshToken,
        expiresAt:
          this.now() + (typeof json.expires_in === 'number' ? json.expires_in : 3600) * 1000,
      };
      await writeOAuthRecord(this.options.secrets, providerId, next);
      if (this.disposed || this.generationOf(providerId) !== generation) return null;
      await this.emitCurrent(providerId);
      return next;
    } catch {
      return this.failRefresh(providerId, stored, generation, 'refresh_failed', false);
    }
  }

  private async getDiscovery(): Promise<OidcDiscovery> {
    if (!this.discoveryCache) this.discoveryCache = await loadOpenAiDiscovery(this.fetchFn);
    return this.discoveryCache;
  }

  private async emitCurrent(providerId: string): Promise<void> {
    this.emit(await this.getStatus(providerId));
  }

  private emit(status: OAuthAccountStatus): void {
    this.statuses.set(status.providerId, status);
    this.options.onChange?.(status);
  }
}
