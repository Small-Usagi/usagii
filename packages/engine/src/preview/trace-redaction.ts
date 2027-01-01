import type { TraceRetentionPolicy } from '@usagii/shared';

export type RedactionErrorCode = 'unredacted_export_forbidden';

export class RedactionError extends Error {
  readonly code: RedactionErrorCode;

  constructor(code: RedactionErrorCode, message: string) {
    super(message);
    this.name = 'RedactionError';
    this.code = code;
  }
}

/** Half-open `[start, end)` range of text that one `[REDACTED]` replaces. */
type Span = readonly [start: number, end: number];

/**
 * Credential patterns, each with the capture group holding the secret to remove (the surrounding
 * label, such as `password=` or `Bearer `, stays). The `d` flag exposes every group's indices so the
 * spans are read from the ORIGINAL text.
 */
const CREDENTIAL_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly secretGroup: number;
}> = [
  { pattern: /(Bearer\s+)([A-Za-z0-9._~+/-]+=*)/dgi, secretGroup: 2 },
  { pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/dgi, secretGroup: 0 },
  {
    pattern:
      /((?:password|passwd|secret|api[_-]?key|token|session|cookie)\s*[=:]\s*)([^\s&;,"']+)/dgi,
    secretGroup: 2,
  },
  { pattern: /(https?:\/\/[^:/\s]+:)([^@/\s]+)(@)/dgi, secretGroup: 2 },
  { pattern: /([?&](?:token|key|secret|auth|session|cookie)=)([^&\s"',}\\]+)/dgi, secretGroup: 2 },
];

/**
 * @primitive redactSensitiveText
 * @invariants Canaries and credential secrets are matched on the ORIGINAL text (every occurrence
 * of every canary, overlapping ones included), all their spans are merged, and each merged span is
 * replaced by one `[REDACTED]`. So no canary (contained in, or partially overlapping, another) can
 * split another and leave a fragment, and a canary that overlaps a credential can never remove its
 * label before the secret has been identified: when a canary reaches into a credential match, the
 * whole match is redacted. Each canary is found in O(text + canary) (KMP), canary spans are merged
 * once and overlap is queried by binary search, so the cost never becomes canaries x credentials or
 * text x canary length.
 * @consumers `TraceRecorder` (keystrokes, input values, console text, and a final pass over the
 * serialized trace), `redactRecord`, `exportRedactedTrace`, `AutoVerifyRunner` (failed-check
 * diagnostics and self-heal prompts)
 */
export function redactSensitiveText(text: string, extraCanaries: readonly string[] = []): string {
  const spans = sensitiveSpans(text, extraCanaries);
  let out = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    out += `${text.slice(cursor, start)}[REDACTED]`;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/**
 * Spans covering every occurrence of every canary, overlapping occurrences included. Each canary
 * is matched with Knuth-Morris-Pratt (O(text + canary), whatever the overlap: a repeated-character
 * canary inside a run of that character no longer re-searches at every position), and its
 * ascending, overlapping or touching occurrences are coalesced as they are found.
 */
function canarySpans(text: string, canaries: readonly string[]): Span[] {
  const spans: Span[] = [];
  for (const canary of canaries) {
    const m = canary.length;
    if (m === 0 || m > text.length) continue;
    const failure = new Int32Array(m);
    for (let i = 1, k = 0; i < m; i += 1) {
      while (k > 0 && canary[i] !== canary[k]) k = failure[k - 1] as number;
      if (canary[i] === canary[k]) k += 1;
      failure[i] = k;
    }
    let runStart = -1;
    let runEnd = -1;
    for (let i = 0, k = 0; i < text.length; i += 1) {
      while (k > 0 && text[i] !== canary[k]) k = failure[k - 1] as number;
      if (text[i] === canary[k]) k += 1;
      if (k === m) {
        const start = i - m + 1;
        if (runStart !== -1 && start <= runEnd) {
          runEnd = i + 1;
        } else {
          if (runStart !== -1) spans.push([runStart, runEnd]);
          runStart = start;
          runEnd = i + 1;
        }
        k = failure[k - 1] as number;
      }
    }
    if (runStart !== -1) spans.push([runStart, runEnd]);
  }
  return spans;
}

function sensitiveSpans(text: string, canaries: readonly string[]): Span[] {
  const canariesFound = mergeSpans(canarySpans(text, canaries));
  const spans: Span[] = [...canariesFound];
  for (const { pattern, secretGroup } of CREDENTIAL_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const secret = match.indices?.[secretGroup];
      if (!secret) continue;
      const full: Span = [match.index, match.index + match[0].length];
      spans.push(overlapsAny(canariesFound, full) ? full : secret);
    }
  }
  return mergeSpans(spans);
}

/** True when the span overlaps one of `sorted` (merged, disjoint, ascending). Binary search. */
function overlapsAny(sorted: readonly Span[], [start, end]: Span): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  let atOrBefore = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] as Span)[0] <= start) {
      atOrBefore = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (atOrBefore >= 0 && (sorted[atOrBefore] as Span)[1] > start) return true;
  const next = sorted[atOrBefore + 1];
  return next !== undefined && next[0] < end;
}

function mergeSpans(spans: readonly Span[]): Span[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  let [start, end] = sorted[0] as Span;
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) {
      end = Math.max(end, nextEnd);
      continue;
    }
    merged.push([start, end]);
    start = nextStart;
    end = nextEnd;
  }
  merged.push([start, end]);
  return merged;
}

/** Recursively redacts strings inside arrays and objects without mutating inputs. */
export function redactRecord<T>(value: T, extraCanaries: readonly string[] = []): T {
  if (typeof value === 'string') {
    return redactSensitiveText(value, extraCanaries) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRecord(item, extraCanaries)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(?:authorization|cookie|secret|password|passwd|api.?key|token)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactRecord(v, extraCanaries);
      }
    }
    return out as T;
  }
  return value;
}

export interface StoredTraceEntry {
  readonly traceId: string;
  readonly capturedAtMs: number;
  readonly byteLength: number;
  readonly redacted: boolean;
  readonly serializedJson: string;
}

interface TraceEvent {
  readonly kind: 'step' | 'keystroke' | 'input' | 'network' | 'console' | 'screenshot' | 'marker';
  readonly timestampMs: number;
  readonly data: Record<string, unknown>;
}

/**
 * Records redacted E2E trace events and suspends capture during credential entry windows.
 */
export class TraceRecorder {
  private readonly traceId: string;
  private readonly extraCanaries: readonly string[];
  private readonly now: () => number;
  private readonly events: TraceEvent[] = [];
  private credentialDepth = 0;

  constructor(options: {
    readonly traceId: string;
    readonly extraCanaries?: readonly string[];
    readonly now?: () => number;
  }) {
    this.traceId = options.traceId;
    this.extraCanaries = options.extraCanaries ?? [];
    this.now = options.now ?? Date.now;
  }

  enterCredentialEntry(): void {
    if (this.credentialDepth === 0) {
      this.events.push({
        kind: 'marker',
        timestampMs: this.now(),
        data: { event: 'credential_entry_paused' },
      });
    }
    this.credentialDepth += 1;
  }

  exitCredentialEntry(): void {
    if (this.credentialDepth > 0) {
      this.credentialDepth -= 1;
      if (this.credentialDepth === 0) {
        this.events.push({
          kind: 'marker',
          timestampMs: this.now(),
          data: { event: 'credential_entry_resumed' },
        });
      }
    }
  }

  isCredentialEntryActive(): boolean {
    return this.credentialDepth > 0;
  }

  recordStep(name: string, detail: Record<string, unknown> = {}): void {
    this.events.push({
      kind: 'step',
      timestampMs: this.now(),
      data: { name, detail: redactRecord(detail, this.extraCanaries) },
    });
  }

  recordKeystroke(value: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'keystroke',
      timestampMs: this.now(),
      data: { value: redactSensitiveText(value, this.extraCanaries) },
    });
  }

  recordInputValue(selector: string, value: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'input',
      timestampMs: this.now(),
      data: { selector, value: redactSensitiveText(value, this.extraCanaries) },
    });
  }

  recordNetwork(entry: {
    url: string;
    method: string;
    status: number;
    headers?: Record<string, string>;
    body?: string;
  }): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'network',
      timestampMs: this.now(),
      data: redactRecord(entry, this.extraCanaries),
    });
  }

  recordConsole(level: 'log' | 'info' | 'warn' | 'error', text: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'console',
      timestampMs: this.now(),
      data: { level, text: redactSensitiveText(text, this.extraCanaries) },
    });
  }

  recordScreenshotRef(digest: string): void {
    if (this.credentialDepth > 0) return;
    this.events.push({
      kind: 'screenshot',
      timestampMs: this.now(),
      data: { digest },
    });
  }

  finalize(): StoredTraceEntry {
    const serializedJson = redactSensitiveText(
      JSON.stringify({ traceId: this.traceId, events: this.events }),
      this.extraCanaries,
    );
    return {
      traceId: this.traceId,
      capturedAtMs: this.now(),
      byteLength: new TextEncoder().encode(serializedJson).byteLength,
      redacted: true,
      serializedJson,
    };
  }
}

/** Enforces profile trace retention age, count, and total byte caps. */
export function enforceRetentionPolicy(
  entries: readonly StoredTraceEntry[],
  policy: TraceRetentionPolicy,
  nowMs: number,
): { kept: readonly StoredTraceEntry[]; evictedIds: readonly string[] } {
  const evictedIds: string[] = [];
  const fresh: StoredTraceEntry[] = [];

  for (const entry of entries) {
    if (nowMs - entry.capturedAtMs > policy.maxAgeMs) {
      evictedIds.push(entry.traceId);
    } else {
      fresh.push(entry);
    }
  }

  // Sort oldest-first for eviction while keeping chronological order in `kept`.
  const ordered = [...fresh].sort((a, b) => a.capturedAtMs - b.capturedAtMs);
  let totalBytes = ordered.reduce((sum, item) => sum + item.byteLength, 0);

  while (ordered.length > policy.maxTracesPerProfile || totalBytes > policy.maxTotalBytes) {
    const removed = ordered.shift();
    if (!removed) break;
    totalBytes -= removed.byteLength;
    evictedIds.push(removed.traceId);
  }

  return { kept: ordered, evictedIds };
}

/** Refuses unredacted trace export and applies final redaction pass before returning payload. */
export function exportRedactedTrace(
  entry: StoredTraceEntry,
  policy: TraceRetentionPolicy,
  extraCanaries: readonly string[] = [],
): string {
  if (policy.requireRedactedBeforeExport && !entry.redacted) {
    throw new RedactionError('unredacted_export_forbidden', 'cannot export an unredacted trace');
  }
  return redactSensitiveText(entry.serializedJson, extraCanaries);
}

/** One secret span replaced by {@link maskSecretsWithPlaceholders}. */
export interface SecretMaskFinding {
  readonly ruleId: string;
  readonly placeholder: string;
  readonly line: number;
}

interface PlaceholderRule {
  readonly id: string;
  readonly pattern: RegExp;
  /** Capture group holding the secret value (0 = whole match). */
  readonly group: number;
  /** The group is a `;`-separated `name=value` list: each value is masked on its own. */
  readonly pairs?: boolean;
}

/**
 * One `name=value` pair of a cookie header list. A placeholder value is matched whole (and kept); a
 * quoted value is matched through its closing quote, so a value with spaces is masked whole.
 */
const COOKIE_PAIR_RE =
  /((?:^|;)[ \t]*[!#$%&'*+.^_`|~0-9A-Za-z-]+=)(\{\{API_KEY_[0-9a-f]{8}\}\}|"(?:[^"\\\n]|\\.)*"?|[^;\s]+)/g;

/**
 * Same credential shapes as `CREDENTIAL_PATTERNS`, plus well-known token formats, expressed with the
 * secret value in its own capture group so it can be hashed. Multi-line private keys run last so
 * line numbers of earlier findings stay exact.
 */
const PLACEHOLDER_RULES: readonly PlaceholderRule[] = [
  // Assignment, query and bearer values carry no minimum length: short credentials
  // (`password=abcde`, `Bearer abcdefg`, `?auth=abcde`) are masked like the `[REDACTED]` rules do.
  { id: 'bearer-token', pattern: /(Bearer\s+)([A-Za-z0-9._~+/-]+=*)/gi, group: 2 },
  { id: 'sk-api-key', pattern: /\b(sk-[A-Za-z0-9_-]{8,})\b/g, group: 1 },
  { id: 'github-token', pattern: /\b(gh[pousr]_[A-Za-z0-9]{30,})\b/g, group: 1 },
  { id: 'aws-access-key', pattern: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g, group: 1 },
  { id: 'slack-token', pattern: /\b(xox[abprs]-[A-Za-z0-9-]{10,})\b/g, group: 1 },
  { id: 'google-api-key', pattern: /\b(AIza[0-9A-Za-z_-]{35})\b/g, group: 1 },
  // Every `name=value` pair of a `Cookie:` / `Set-Cookie:` header line, not only the first one the
  // generic assignment rule below would catch: later pairs often carry app-specific names. The line
  // is matched once and its pairs are masked one by one (`pairs`), so names and `;` delimiters stay
  // and a long line is scanned in linear time. A pair already holding a placeholder is kept.
  { id: 'cookie-header', pattern: /(\bcookie[ \t]*:)([^\n]*)/gi, group: 2, pairs: true },
  // A quoted value is masked through its closing quote (escapes included), so a passphrase with
  // spaces never leaves its later words behind; an unclosed quote masks to the end of the line.
  {
    id: 'credential-assignment',
    pattern:
      /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|session|cookie)["']?\s*[=:]\s*")((?:[^"\\\n]|\\.)+)/gi,
    group: 2,
  },
  {
    id: 'credential-assignment',
    pattern:
      /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|session|cookie)["']?\s*[=:]\s*')((?:[^'\\\n]|\\.)+)/gi,
    group: 2,
  },
  // A complete `{{API_KEY_<hash>}}` placeholder is matched whole (and kept); any other value,
  // one that starts with a brace included, is masked.
  {
    id: 'credential-assignment',
    pattern:
      /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|session|cookie)["']?\s*[=:]\s*["']?)(\{\{API_KEY_[0-9a-f]{8}\}\}|[^\s&;,"']+)/gi,
    group: 2,
  },
  {
    id: 'credential-query-param',
    // A complete `{{API_KEY_<hash>}}` placeholder is matched as one value (and then kept), so a
    // second pass never captures a `}`-less prefix of it and re-masks it into `{{…}}}}`.
    pattern:
      /([?&](?:token|key|secret|auth|session|cookie)=)(\{\{API_KEY_[0-9a-f]{8}\}\}|[^&\s"',}\\]+)/gi,
    group: 2,
  },
  // Any scheme (`postgres://`, `redis://`…). The user name may hold an `@` (an email login) and
  // the password runs to the authority's last `@`, so one with a literal `@` is masked whole. Only
  // the scheme is length-bounded (that keeps a long run of ordinary text linear); the user name and
  // password stop at the authority's `/`, `?` or `#`, so a password of any length is masked.
  {
    id: 'basic-auth-url',
    pattern: /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^:/?#\s]+:)([^/?#\s]+)(@)/gi,
    group: 2,
  },
  // A block cut off by a bounded read (no END line) is masked through the end of the excerpt.
  {
    id: 'private-key',
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/g,
    group: 0,
  },
  // A block whose BEGIN line an excerpt cut off (a terminal tail or row window keeps the end): the
  // run of base64 body lines up to an orphaned END line. Runs once the complete blocks above are
  // masked, so only an END line without its BEGIN is left. Each run is tried from its first line
  // only (not preceded by another base64-shaped line), so a long run is scanned once.
  {
    id: 'private-key',
    pattern:
      /(?<=^|\n)(?<!(?:^|\n)[A-Za-z0-9+/=]+[ \t]*\r?\n)(?:[A-Za-z0-9+/=]+[ \t]*\r?\n)+-----END [A-Z ]*PRIVATE KEY-----/g,
    group: 0,
  },
];

const PLACEHOLDER_RE = /^\{\{API_KEY_[0-9a-f]{8}\}\}$/;
/**
 * A `name={{API_KEY_<hash>}}` pair the cookie-header rule already masked. The generic `cookie:`
 * assignment rule would otherwise take the whole pair as its value and mask the placeholder again.
 * Only exempt when that rule's label is a `cookie` one: any other credential value (`password=`)
 * shaped like a masked pair is still masked whole.
 */
const MASKED_PAIR_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+=\{\{API_KEY_[0-9a-f]{8}\}\}$/;

/** Offsets where each line of `text` starts (index once per rule pass, not per finding). */
function indexLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** 1-based line containing `offset` (binary search over {@link indexLineStarts}). */
function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function secretPlaceholder(value: string): string {
  const hash = new Bun.CryptoHasher('sha256').update(value).digest('hex').slice(0, 8);
  return `{{API_KEY_${hash}}}`;
}

/**
 * @primitive maskSecretsWithPlaceholders (deterministic outbound secret masker)
 * @invariants
 * - Zero dependencies (no secretlint): reuses the `redactSensitiveText` credential shapes plus
 *   well-known token formats, so `bun build --compile` stays lean.
 * - Deterministic: the same secret always masks to the same `{{API_KEY_<sha256[0..8]>}}`
 *   placeholder, so diffs and repeated attachments stay stable and the model can still tell two
 *   different secrets apart without ever seeing either.
 * - Idempotent: already-masked placeholders are never re-masked.
 * - Cookie headers mask every `name=value` pair, not only the first; a private-key body whose BEGIN
 *   line an excerpt cut off is still masked through its orphaned END line. Every rule stays linear
 *   in the input (no lookbehind that rescans a line per position).
 * - Also applied to `@thread:` slices by `HandoffCompiler.compileThreadSlice`.
 * - Findings carry rule id, placeholder and 1-based line only, never the secret value.
 * @consumers `ComposerMentionResolver` (`@file:`, `@terminal` attachment scanning),
 *   `HandoffCompiler.compileThreadSlice`, `hideSecrets`, `packages/engine/test/composer-grammar-queue.test.ts`
 */
export function maskSecretsWithPlaceholders(
  text: string,
  /** Refuses a finding: gets the rule, the value and what stands before it in the match. */
  isSecret: (ruleId: string, value: string, before: string) => boolean = () => true,
): {
  readonly text: string;
  readonly findings: readonly SecretMaskFinding[];
} {
  let out = text;
  const findings: SecretMaskFinding[] = [];
  for (const rule of PLACEHOLDER_RULES) {
    const lineStarts = indexLineStarts(out);
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      const match = args[0] as string;
      const offset = args.find((a, i) => i > 0 && typeof a === 'number') as number;
      const secret = rule.group === 0 ? match : ((args[rule.group] as string | undefined) ?? '');
      if (!secret || PLACEHOLDER_RE.test(secret)) return match;
      const groups = args.slice(
        1,
        args.findIndex((a, i) => i > 0 && typeof a === 'number'),
      );
      if (
        rule.id === 'credential-assignment' &&
        MASKED_PAIR_RE.test(secret) &&
        /cookie/i.test(String(groups[0] ?? ''))
      ) {
        return match;
      }
      const before = groups.slice(0, Math.max(0, rule.group - 1)).join('');
      if (!isSecret(rule.id, secret, before)) return match;
      // Every rule's groups run back to back from the match start, so the secret starts after the
      // groups before it: a bearer value on the line after `Bearer` is reported on its own line.
      const secretOffset =
        rule.group === 0
          ? offset
          : offset +
            groups
              .slice(0, rule.group - 1)
              .reduce<number>((n, g) => n + ((g as string | undefined) ?? '').length, 0);
      const line = lineAt(lineStarts, secretOffset);
      if (rule.pairs) {
        const masked = secret.replace(COOKIE_PAIR_RE, (pair, name: string, value: string) => {
          if (PLACEHOLDER_RE.test(value)) return pair;
          const valuePlaceholder = secretPlaceholder(value);
          findings.push({ ruleId: rule.id, placeholder: valuePlaceholder, line });
          return `${name}${valuePlaceholder}`;
        });
        return groups
          .map((g, i) => (i + 1 === rule.group ? masked : ((g as string | undefined) ?? '')))
          .join('');
      }
      const placeholder = secretPlaceholder(secret);
      findings.push({ ruleId: rule.id, placeholder, line });
      if (rule.group === 0) return placeholder;
      return groups
        .map((g, i) => (i + 1 === rule.group ? placeholder : ((g as string | undefined) ?? '')))
        .join('');
    });
  }
  return { text: out, findings };
}

/**
 * @primitive TabCanaryRegistry
 * @invariants
 * - Memory only, per tab: holds the secrets filled into that tab, raw and in both URL encodings, and
 *   replaces every exact echo of them with `[REDACTED_CREDENTIAL]`. Cleared on tab close and on
 *   engine shutdown, never written anywhere.
 * - Exact echoes only: a page that hashes, splits or re-encodes a secret is not detected.
 * @consumers `BrowserAgentService` (every tool result and error), `credential-fill.ts`,
 * `packages/engine/test/browser-credential-fill.test.ts`
 */
export class TabCanaryRegistry {
  private readonly canaries = new Map<string, Set<string>>();

  register(tabId: string, secret: string): void {
    if (secret.length === 0) return;
    const set = this.canaries.get(tabId) ?? new Set<string>();
    const encoded = encodeURIComponent(secret);
    set.add(secret);
    set.add(encoded);
    // Form encoding writes spaces as `+`.
    set.add(encoded.replaceAll('%20', '+'));
    // Snapshot rendering collapses whitespace and JSON-stringifies values/names.
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    if (jsonEscaped.length > 0) set.add(jsonEscaped);
    const collapsed = secret.replace(/\s+/g, ' ').trim();
    if (collapsed.length > 0) {
      set.add(collapsed);
      const collapsedJson = JSON.stringify(collapsed).slice(1, -1);
      if (collapsedJson.length > 0) set.add(collapsedJson);
    }
    this.canaries.set(tabId, set);
  }

  has(tabId: string): boolean {
    return this.canaries.has(tabId);
  }

  redact(tabId: string, text: string): string {
    const set = this.canaries.get(tabId);
    if (!set) return text;
    let out = '';
    let cursor = 0;
    for (const [start, end] of mergeSpans(canarySpans(text, [...set]))) {
      out += `${text.slice(cursor, start)}[REDACTED_CREDENTIAL]`;
      cursor = end;
    }
    return out + text.slice(cursor);
  }

  clear(tabId?: string): void {
    if (tabId === undefined) this.canaries.clear();
    else this.canaries.delete(tabId);
  }
}
