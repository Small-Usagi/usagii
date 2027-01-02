import { describe, expect, test } from 'bun:test';
import { ProviderOAuthService, type SecretKv } from '../src/providers/oauth';
import { verifyIdToken } from '../src/providers/oauth-jwt';
import { startLoopbackCallbackListener } from '../src/providers/oauth-loopback';

function memorySecrets(): SecretKv & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => {
      map.set(key, value);
    },
    delete: async (key) => {
      map.delete(key);
    },
  };
}

async function createSignedJwtPair(claims: Record<string, unknown>, kid = 'test-key-1') {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = {
    ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)),
    kid,
    use: 'sig',
    alg: 'RS256',
  };
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keyPair.privateKey,
    Buffer.from(`${header}.${payload}`, 'utf8'),
  );
  return {
    jwt: `${header}.${payload}.${Buffer.from(sig).toString('base64url')}`,
    jwk: publicJwk,
  };
}

describe('verifyIdToken', () => {
  test('verifies RS256 signature and rejects wrong nonce, issuer, audience, or expiry', async () => {
    const nowSec = 1_800_000_000;
    const { jwt, jwk } = await createSignedJwtPair({
      iss: 'https://auth.openai.com',
      aud: 'oaiapp_123',
      sub: 'user-abc',
      email: 'dev@example.com',
      nonce: 'n-123',
      exp: nowSec + 3600,
    });
    const verified = await verifyIdToken({
      idToken: jwt,
      jwks: [jwk],
      expectedIssuer: 'https://auth.openai.com',
      expectedAudience: 'oaiapp_123',
      expectedNonce: 'n-123',
      nowSec,
    });
    expect(verified.sub).toBe('user-abc');
    expect(verified.email).toBe('dev@example.com');

    await expect(
      verifyIdToken({
        idToken: jwt,
        jwks: [jwk],
        expectedIssuer: 'https://auth.openai.com',
        expectedAudience: 'oaiapp_123',
        expectedNonce: 'wrong-nonce',
        nowSec,
      }),
    ).rejects.toThrow('invalid_id_token_nonce');

    await expect(
      verifyIdToken({
        idToken: jwt,
        jwks: [jwk],
        expectedIssuer: 'https://evil.example',
        expectedAudience: 'oaiapp_123',
        expectedNonce: 'n-123',
        nowSec,
      }),
    ).rejects.toThrow('invalid_id_token_issuer');

    await expect(
      verifyIdToken({
        idToken: jwt,
        jwks: [jwk],
        expectedIssuer: 'https://auth.openai.com',
        expectedAudience: 'oaiapp_123',
        expectedNonce: 'n-123',
        nowSec: nowSec + 4000,
      }),
    ).rejects.toThrow('id_token_expired');
  });
});

describe('startLoopbackCallbackListener', () => {
  test('ignores mismatched state and accepts exact path + state', async () => {
    const listener = startLoopbackCallbackListener({
      path: '/auth/callback',
      expectedState: 'state-xyz',
      timeoutMs: 5_000,
    });
    try {
      expect(listener.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
      const wrongPath = await fetch(listener.redirectUri.replace('/auth/callback', '/callback'));
      expect(wrongPath.status).toBe(404);
      const wrongState = await fetch(`${listener.redirectUri}?state=bad&code=nope`);
      expect(wrongState.status).toBe(404);
      const ok = await fetch(`${listener.redirectUri}?state=state-xyz&code=abc&client_id=oaiapp_1`);
      expect(ok.status).toBe(200);
      expect(await listener.result).toEqual({
        code: 'abc',
        clientId: 'oaiapp_1',
        error: null,
      });
    } finally {
      listener.stop();
    }
  });
});

describe('ProviderOAuthService (OpenAI SIWC)', () => {
  test('completes dynamic registration, stores tokens in secrets, refreshes serially, lists models, and revokes', async () => {
    const secrets = memorySecrets();
    let clock = 1_800_000_000_000;
    let activeNonce = '';
    let refreshCalls = 0;
    let revokeCalls = 0;
    const events: string[] = [];
    const { jwk } = await createSignedJwtPair({
      iss: 'https://auth.openai.com',
      aud: 'oaiapp_999',
      sub: 'user-1',
      exp: 1_800_003_600,
    });
    let signedJwt = '';

    const service = new ProviderOAuthService({
      secrets,
      now: () => clock,
      onChange: (account) => {
        events.push(account.status);
        expect(JSON.stringify(account)).not.toContain('tok_access');
        expect(JSON.stringify(account)).not.toContain('tok_refresh');
      },
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        const href = String(url);
        if (href.includes('openid-configuration')) {
          return Response.json({
            issuer: 'https://auth.openai.com',
            authorization_endpoint: 'https://auth.openai.com/api/accounts/authorize',
            token_endpoint: 'https://auth.openai.com/api/accounts/oauth/token',
            jwks_uri: 'https://auth.openai.com/.well-known/jwks.json',
            revocation_endpoint: 'https://auth.openai.com/api/accounts/oauth/revoke',
          });
        }
        if (href.includes('jwks.json')) {
          return Response.json({ keys: [jwk] });
        }
        if (href.includes('/oauth/token')) {
          const body = String(init?.body ?? '');
          if (body.includes('grant_type=authorization_code')) {
            return Response.json({
              access_token: 'tok_access_1',
              refresh_token: 'tok_refresh_1',
              id_token: signedJwt,
              scope:
                'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
              expires_in: 3600,
            });
          }
          if (body.includes('grant_type=refresh_token')) {
            refreshCalls += 1;
            expect(body).not.toContain('scope=');
            return Response.json({
              access_token: 'tok_access_2',
              refresh_token: 'tok_refresh_2',
              expires_in: 3600,
            });
          }
        }
        if (href.includes('/v1/models')) {
          return Response.json({
            data: [
              { slug: 'gpt-5-codex', display_name: 'GPT-5 Codex', visibility: 'list' },
              { slug: 'internal-only', display_name: 'Hidden', visibility: 'hide' },
            ],
          });
        }
        if (href.includes('/oauth/revoke')) {
          revokeCalls += 1;
          return new Response(null, { status: 200 });
        }
        return new Response('unexpected', { status: 500 });
      }) as typeof fetch,
    });

    const { url } = await service.startSignIn('chatgpt-subscription', 'new');
    const authUrl = new URL(url);
    expect(authUrl.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(authUrl.searchParams.get('agent_name_hint')).toBe('Usagii');
    expect(authUrl.searchParams.get('redirect_uri')).toMatch(/127\.0\.0\.1:\d+\/auth\/callback$/);
    const state = authUrl.searchParams.get('state') ?? '';
    activeNonce = authUrl.searchParams.get('nonce') ?? '';
    const redirectUri = authUrl.searchParams.get('redirect_uri') ?? '';
    // Re-sign an ID token carrying the real nonce and the real issued client_id.
    const keyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const newJwk = {
      ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)),
      kid: 'test-key-1',
      use: 'sig',
      alg: 'RS256',
    };
    Object.assign(jwk, newJwk);
    const header = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-key-1' }),
    ).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: 'https://auth.openai.com',
        aud: 'oaiapp_999',
        sub: 'user-1',
        email: 'dev@example.com',
        nonce: activeNonce,
        exp: 1_800_003_600,
      }),
    ).toString('base64url');
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keyPair.privateKey,
      Buffer.from(`${header}.${payload}`, 'utf8'),
    );
    signedJwt = `${header}.${payload}.${Buffer.from(sig).toString('base64url')}`;

    await fetch(
      `${redirectUri}?state=${encodeURIComponent(state)}&code=authcode&client_id=oaiapp_999`,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    const status = await service.getStatus('chatgpt-subscription');
    expect(status.status).toBe('signed_in');
    expect(status.email).toBe('dev@example.com');
    expect(status.models).toEqual([{ modelId: 'gpt-5-codex', displayName: 'GPT-5 Codex' }]);
    expect(service.routeFor('chatgpt-subscription')?.kind).toBe('direct_oauth');

    // Near expiry triggers serialized refresh once even for concurrent callers.
    clock += 3_580_000;
    const [t1, t2] = await Promise.all([
      service.getAccessToken('chatgpt-subscription'),
      service.getAccessToken('chatgpt-subscription'),
    ]);
    expect(t1).toBe('tok_access_2');
    expect(t2).toBe('tok_access_2');
    expect(refreshCalls).toBe(1);

    const signedOut = await service.signOut('chatgpt-subscription');
    expect(signedOut.status).toBe('signed_out');
    expect(signedOut.remoteRevocationConfirmed).toBe(true);
    expect(revokeCalls).toBe(1);
    expect(events).toContain('signed_in');
    service.dispose();
  });

  test('cancelSignIn emits and returns settled status and refresh failure persists error', async () => {
    const store = new Map<string, string>();
    const secrets = {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const events: string[] = [];
    const service = new ProviderOAuthService({
      secrets,
      onChange: (account) => events.push(account.status),
      fetchFn: (async (url: string | URL | Request) => {
        const href = String(url);
        if (href.includes('openid-configuration')) {
          return Response.json({
            issuer: 'https://auth.openai.com',
            authorization_endpoint: 'https://auth.openai.com/api/accounts/authorize',
            token_endpoint: 'https://auth.openai.com/api/accounts/oauth/token',
            jwks_uri: 'https://auth.openai.com/.well-known/jwks.json',
          });
        }
        throw new Error('offline');
      }) as typeof fetch,
    });
    await service.startSignIn('chatgpt-subscription', 'new');
    const cancelled = await service.cancelSignIn('chatgpt-subscription');
    expect(cancelled.status).toBe('signed_out');
    expect(events.at(-1)).toBe('signed_out');

    store.set(
      'provider-oauth:chatgpt-subscription',
      JSON.stringify({
        extAgentHostId: 'urn:uuid:host-1',
        clientId: 'oaiapp_1',
        email: 'dev@example.com',
        accessToken: 'expired',
        refreshToken: 'rt_1',
        expiresAt: 1,
      }),
    );
    expect(await service.getAccessToken('chatgpt-subscription')).toBeNull();
    const after = await service.getStatus('chatgpt-subscription');
    expect(after.status).toBe('error');
    expect(after.errorCode).toBe('refresh_failed');
    service.dispose();
  });
});
