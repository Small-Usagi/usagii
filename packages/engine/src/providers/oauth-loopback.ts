import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

/** Generates an RFC 7636 S256 PKCE verifier/challenge pair using OS CSPRNG bytes. */
export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** Generates an unguessable base64url token suitable for OAuth `state` or `nonce`. */
export function createRandomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

/** Constant-time string comparison for OAuth `state` validation. */
export function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Shared minimal HTML page returned to the user's browser after an OAuth loopback redirect. */
export function oauthCallbackPage(ok: boolean): Response {
  const message = ok
    ? 'Signed in. You can close this page.'
    : 'Not signed in. Go back to Usagii to try again.';
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Usagii</title><style>body{font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0;color-scheme:light dark}</style><p>${message}</p>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

export interface LoopbackCallbackResult {
  readonly code: string | null;
  readonly clientId: string | null;
  readonly error: string | null;
}

export interface LoopbackListener {
  readonly redirectUri: string;
  readonly result: Promise<LoopbackCallbackResult>;
  readonly cancel: () => void;
  readonly stop: () => void;
}

/**
 * @primitive startLoopbackCallbackListener
 * @invariants
 * - Binds strictly to `127.0.0.1` on ephemeral port `0` with a caller-specified fixed path (e.g. `/auth/callback`).
 * - Accepts only the single attempt matching `expectedState` (constant-time compared); other requests get 404.
 * - Never writes codes or tokens to logs. Stops cleanly after returning the completion HTML page.
 * @consumers `ProviderOAuthService`
 */
export function startLoopbackCallbackListener(options: {
  readonly path: string;
  readonly expectedState: string;
  readonly timeoutMs: number;
}): LoopbackListener {
  let settled = false;
  let resolveResult: (value: LoopbackCallbackResult) => void = () => undefined;
  const result = new Promise<LoopbackCallbackResult>((resolve) => {
    resolveResult = resolve;
  });
  const finish = (value: LoopbackCallbackResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveResult(value);
  };
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== options.path) {
        return new Response(null, { status: 404 });
      }
      const state = url.searchParams.get('state') ?? '';
      if (!safeEqualString(state, options.expectedState)) {
        return new Response(null, { status: 404 });
      }
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const clientId = url.searchParams.get('client_id');
      if (error || !code) {
        finish({ code: null, clientId, error: error ?? 'missing_code' });
        return oauthCallbackPage(false);
      }
      finish({ code, clientId, error: null });
      return oauthCallbackPage(true);
    },
  });
  const timer = setTimeout(
    () => finish({ code: null, clientId: null, error: 'timeout' }),
    options.timeoutMs,
  );
  const stop = () => {
    clearTimeout(timer);
    setTimeout(() => void listener.stop(true), 1_000);
  };
  return {
    redirectUri: `http://127.0.0.1:${listener.port}${options.path}`,
    result,
    cancel: () => finish({ code: null, clientId: null, error: 'cancelled' }),
    stop,
  };
}
