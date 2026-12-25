import { maskSecretsWithPlaceholders } from './trace-redaction';

export const HIDDEN_SECRET = '[hidden secret]';

const PLACEHOLDER_RE = /\{\{API_KEY_[0-9a-f]{8}\}\}/;
/** Object keys whose string value is a credential, whatever it looks like. */
const SECRET_KEY_RE =
  /(?:password|passwd|passphrase|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|private[_-]?key|authorization|cookie)$/i;

/**
 * Chats about code are full of `token: string` and `password = getPassword()`. The label alone is no secret there, so
 * the value has to look like one.
 */
function looksSecret(ruleId: string, value: string, before: string): boolean {
  if (ruleId === 'bearer-token') return value.length >= 16 && /\d/.test(value);
  if (ruleId !== 'credential-assignment' && ruleId !== 'credential-query-param') return true;
  // A call, a type, a template or a reference to a variable.
  if (/[()[\]{}<>$`|]|^process\.|^(?:import|env)\./.test(value)) return false;
  if (/["']$/.test(before)) return value.length >= 6;
  // A line of a .env file.
  if (/(?:^|\n|\s)[A-Z0-9_]*[A-Z]=$/.test(before)) return value.length >= 6;
  return value.length >= 8 && /\d/.test(value);
}

/**
 * @primitive hideSecrets
 * @invariants
 * - Replaces the credentials `maskSecretsWithPlaceholders` knows, minus code that only talks about them.
 * - With `keepLength` the result has as many UTF-8 bytes as the input, for text whose parts are found by byte position.
 * - The result is made of the masked text and filler only, so a wrong guess about positions can never show a secret.
 * @consumers `createSharedSessions`, `packages/engine/test/hide-secrets.test.ts`
 */
export function hideSecrets(text: string, options: { readonly keepLength?: boolean } = {}): string {
  const masked = maskSecretsWithPlaceholders(text, looksSecret);
  if (masked.findings.length === 0) return text;
  const kept = masked.text.split(PLACEHOLDER_RE);
  if (!options.keepLength) return kept.join(HIDDEN_SECRET);
  let out = kept[0] ?? '';
  let at = out.length;
  for (const [index, part] of kept.slice(1).entries()) {
    const isLast = index === kept.length - 2;
    const found = isLast ? text.length - part.length : text.indexOf(part, at + 1);
    const next = Math.max(at, found);
    out += filler(Buffer.byteLength(text.slice(at, next)));
    out += part;
    at = next + part.length;
  }
  return out;
}

const filler = (bytes: number): string =>
  bytes >= HIDDEN_SECRET.length
    ? HIDDEN_SECRET + '*'.repeat(bytes - HIDDEN_SECRET.length)
    : '*'.repeat(bytes);

/** A harness's own name for its conversation, which means nothing to another account. */
const SESSION_ID_KEY_RE = /session_?ids?$/i;

/**
 * Hides secrets in every string of a JSON value, and the ids harnesses gave their sessions. `onString` may replace a
 * string first.
 */
export function hideSecretsIn(value: unknown, onString: (text: string) => string): unknown {
  if (typeof value === 'string') return hideSecrets(onString(value));
  if (Array.isArray(value)) return value.map((item) => hideSecretsIn(item, onString));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (SESSION_ID_KEY_RE.test(key)) return [key, typeof item === 'string' ? '' : null];
      const isSecret = typeof item === 'string' && item.length >= 6 && SECRET_KEY_RE.test(key);
      return [key, isSecret ? HIDDEN_SECRET : hideSecretsIn(item, onString)];
    }),
  );
}
