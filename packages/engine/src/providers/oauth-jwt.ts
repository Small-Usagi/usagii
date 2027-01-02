/**
 * @primitive oauth-jwt (`verifyIdToken`)
 * @invariants
 * - Verifies RS256/ES256 ID tokens strictly with WebCrypto against fetched JWKS (allowlisted algorithms only; no `none` or HMAC).
 * - Enforces `iss`, `aud`, `exp` (with bounded clock skew), `nonce`, and `sub` on re-authentication.
 * @consumers `ProviderOAuthService`
 */
export interface JwkKey extends JsonWebKey {
  readonly kid?: string;
  readonly kty?: string;
  readonly alg?: string;
  readonly use?: string;
}

export interface VerifiedIdTokenClaims {
  readonly sub: string;
  readonly email?: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly nonce?: string;
}

const CLOCK_SKEW_SECONDS = 60;

function decodeSegmentJson(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === 'string') return aud === expected;
  if (Array.isArray(aud)) return aud.includes(expected);
  return false;
}

function algorithmFor(alg: string | undefined): {
  readonly importAlg: RsaHashedImportParams | EcKeyImportParams;
  readonly verifyAlg: AlgorithmIdentifier | EcdsaParams;
} | null {
  if (alg === 'RS256') {
    return {
      importAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      verifyAlg: 'RSASSA-PKCS1-v1_5',
    };
  }
  if (alg === 'ES256') {
    return {
      importAlg: { name: 'ECDSA', namedCurve: 'P-256' },
      verifyAlg: { name: 'ECDSA', hash: 'SHA-256' },
    };
  }
  return null;
}

/**
 * Verifies a JWT ID token signature against a JWKS document and validates standard OIDC claims.
 * Rejects unsigned/unknown algorithms, mismatched issuer/audience/nonce, or expired tokens.
 */
export async function verifyIdToken(options: {
  readonly idToken: string;
  readonly jwks: readonly JwkKey[];
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly expectedNonce: string;
  readonly nowSec?: number;
}): Promise<VerifiedIdTokenClaims> {
  const parts = options.idToken.split('.');
  if (parts.length !== 3) throw new Error('invalid_id_token_format');
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) throw new Error('invalid_id_token_format');

  const header = decodeSegmentJson(headerSeg);
  const alg = typeof header.alg === 'string' ? header.alg : undefined;
  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const params = algorithmFor(alg);
  if (!params) throw new Error('unsupported_id_token_alg');

  const jwk = options.jwks.find((candidate) => {
    if (candidate.use && candidate.use !== 'sig') return false;
    if (kid && candidate.kid !== kid) return false;
    return alg === 'RS256' ? candidate.kty === 'RSA' : candidate.kty === 'EC';
  });
  if (!jwk) throw new Error('id_token_key_not_found');

  const key = await crypto.subtle.importKey('jwk', jwk, params.importAlg, false, ['verify']);
  const signedBytes = Buffer.from(`${headerSeg}.${payloadSeg}`, 'utf8');
  const signatureBytes = Buffer.from(sigSeg, 'base64url');
  const valid = await crypto.subtle.verify(params.verifyAlg, key, signatureBytes, signedBytes);
  if (!valid) throw new Error('invalid_id_token_signature');

  const payload = decodeSegmentJson(payloadSeg);
  if (payload.iss !== options.expectedIssuer) throw new Error('invalid_id_token_issuer');
  if (!audienceMatches(payload.aud, options.expectedAudience)) {
    throw new Error('invalid_id_token_audience');
  }
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS <= nowSec) {
    throw new Error('id_token_expired');
  }
  if (payload.nonce !== options.expectedNonce) throw new Error('invalid_id_token_nonce');
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('invalid_id_token_subject');
  }
  const email =
    typeof payload.email === 'string' && payload.email.length > 0 ? payload.email : undefined;
  return {
    sub: payload.sub,
    ...(email ? { email } : {}),
    iss: payload.iss,
    aud: payload.aud as string | readonly string[],
    exp: payload.exp,
    nonce: payload.nonce,
  };
}
