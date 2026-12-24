import {
  auth,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { z } from 'zod';
import { McpError } from './connection';

/** How long the browser page may stay open. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const storedSignInSchema = z.object({
  redirectUrl: z.string(),
  client: z.record(z.string(), z.unknown()),
  tokens: z.record(z.string(), z.unknown()),
});

/** Where one account's sign-in is kept. */
export interface SignInStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

/**
 * Uses a saved sign-in and renews it. It never registers with a service or opens a page by itself: when the sign-in
 * no longer works, connecting fails with `signed_out`.
 */
export async function savedSignIn(store: SignInStore): Promise<OAuthClientProvider | undefined> {
  const raw = await store.read();
  if (!raw) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = storedSignInSchema.safeParse(data);
  if (!parsed.success) return undefined;
  const { redirectUrl, client } = parsed.data;
  let tokens: OAuthTokens | undefined = parsed.data.tokens as unknown as OAuthTokens;
  return {
    redirectUrl,
    clientMetadata: clientMetadata(redirectUrl),
    clientInformation: () => client as unknown as OAuthClientInformationMixed,
    tokens: () => tokens,
    async saveTokens(next) {
      tokens = next;
      await store.write(JSON.stringify({ redirectUrl, client, tokens }));
    },
    redirectToAuthorization() {
      throw new McpError('signed_out');
    },
    saveCodeVerifier: () => undefined,
    codeVerifier() {
      throw new McpError('signed_out');
    },
    invalidateCredentials() {
      tokens = undefined;
    },
  };
}

function clientMetadata(redirectUrl: string): OAuthClientMetadata {
  return {
    client_name: 'Usagii',
    redirect_uris: [redirectUrl],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export interface SignInAttempt {
  /** The service's page the user signs in on. */
  readonly url: string;
  /** Resolves once the sign-in is saved. Rejects when the user declined, gave up or took too long. */
  readonly finished: Promise<void>;
  readonly cancel: () => void;
}

const page = (ok: boolean): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>Usagii</title><style>body{font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0;color-scheme:light dark}</style><p>${
      ok ? 'Signed in. You can close this page.' : 'Not signed in. Go back to Usagii to try again.'
    }</p>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );

/**
 * @primitive startSignIn
 * @invariants
 * - OAuth with PKCE in the user's own browser. The answer comes back to a listener on 127.0.0.1 that exists only for
 *   this attempt and accepts only this attempt's random `state`.
 * - Usagii never sees a password; what is kept (client registration and tokens) goes to `store`, nowhere else.
 * @consumers `McpService.signIn`, `packages/engine/test/mcp-service.test.ts`
 */
export async function startSignIn(
  serverUrl: string,
  store: SignInStore,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
): Promise<SignInAttempt> {
  const state = crypto.randomUUID();
  let answer: (code: string | null) => void = () => undefined;
  const answered = new Promise<string | null>((resolve) => {
    answer = resolve;
  });
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
        return new Response(null, { status: 404 });
      }
      const code = url.searchParams.get('code');
      answer(code);
      return page(code !== null);
    },
  });
  const redirectUrl = `http://127.0.0.1:${listener.port}/callback`;
  let client: OAuthClientInformationMixed | undefined;
  let verifier = '';
  let pageUrl = '';
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: clientMetadata(redirectUrl),
    state: () => state,
    clientInformation: () => client,
    saveClientInformation(info) {
      client = info;
    },
    tokens: () => undefined,
    saveTokens: (tokens) => store.write(JSON.stringify({ redirectUrl, client, tokens })),
    redirectToAuthorization(url) {
      pageUrl = url.toString();
    },
    saveCodeVerifier(value) {
      verifier = value;
    },
    codeVerifier: () => verifier,
  };
  const timer = setTimeout(() => answer(null), timeoutMs);
  const stop = () => {
    clearTimeout(timer);
    // Lets the "you can close this page" answer out first.
    setTimeout(() => void listener.stop(true), 1000);
  };
  try {
    const hints = await signInHints(serverUrl);
    await auth(provider, { serverUrl, ...hints });
    if (!/^https?:\/\//.test(pageUrl)) throw new McpError('failed', 'no sign-in page');
    return {
      url: pageUrl,
      finished: (async () => {
        try {
          const code = await answered;
          if (!code) throw new McpError('signed_out');
          await auth(provider, { serverUrl, ...hints, authorizationCode: code });
        } finally {
          stop();
        }
      })(),
      cancel: () => answer(null),
    };
  } catch (error) {
    stop();
    throw error instanceof McpError
      ? error
      : new McpError('failed', error instanceof Error ? error.message.slice(0, 300) : '');
  }
}

/** Where the server says its sign-in is described. Servers that don't say are looked up the standard way. */
async function signInHints(
  serverUrl: string,
): Promise<{ readonly resourceMetadataUrl?: URL; readonly scope?: string }> {
  try {
    const response = await fetch(serverUrl, {
      headers: { accept: 'text/event-stream' },
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
    return {
      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
      ...(scope ? { scope } : {}),
    };
  } catch {
    return {};
  }
}
