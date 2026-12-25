import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** The five composer trigger characters (mirrors the shared grammar; kept local: registries are domain-free). */
export type MentionPrefix = '@' | '/' | '$' | '#' | '!';

/** All five prefixes in display order (trigger popovers). */
export const MENTION_PREFIXES: readonly MentionPrefix[] = ['@', '/', '$', '#', '!'];

/**
 * How a provider is addressed after its prefix:
 * - `named`: the query is the item name (`@explore`, `$tdd`, `#parser-refactor`).
 * - `scoped`: two-step colon picker (`!file:<path>`, `#docs:<name>`, `!commit:<sha>`).
 * - `single`: one fixed item (`!diff`, `!staged`, `!errors`, `!terminal`).
 */
export type MentionProviderMode = 'named' | 'scoped' | 'single';

/** Candidate row surfaced in a trigger popover. */
export interface MentionCandidate {
  readonly id: string;
  readonly prefix: MentionPrefix;
  readonly kind: string;
  /** Canonical token inserted on pick (`!file:src/a.ts`); ends with `:` for a scope row. */
  readonly ref: string;
  readonly label: string;
  /** Another way to type it, matched like the label: `auth-refactor` for "Auth refactor". */
  readonly keyword?: string;
  readonly detail?: string;
  readonly estimatedTokens?: number;
  /** Scope row: picking it opens the second step instead of inserting a pill. */
  readonly scope?: boolean;
  /** Listed as a hint but not pickable (no provider bound yet). */
  readonly disabled?: boolean;
}

/** Resolved context for a picked candidate (token-counted and secret-masked by the engine). */
export interface MentionResolvedContext {
  readonly id: string;
  readonly ref: string;
  readonly label: string;
  readonly content?: string;
  readonly tokenCount: number;
  /** Count of masked secrets (`{{API_KEY_<hash>}}`) in `content`. */
  readonly secretWarnings?: number;
  /** Start of the masked text, only to show; `content` is what gets sent. */
  readonly preview?: { readonly text: string; readonly truncated: boolean };
}

/** Registration descriptor for one `(prefix, kind)` context provider. */
export interface MentionProviderRegistration {
  readonly prefix: MentionPrefix;
  readonly kind: string;
  readonly mode: MentionProviderMode;
  readonly label: string;
  readonly description?: string;
  readonly search: (
    query: string,
  ) => Promise<readonly MentionCandidate[]> | readonly MentionCandidate[];
  /** Resolves a picked ref; omit for providers whose pills the engine expands on send. */
  readonly resolve?: (ref: string) => Promise<MentionResolvedContext | null>;
}

/** Reactive registry API for composer trigger context providers. */
export interface MentionProviderRegistry {
  register(entry: MentionProviderRegistration): () => void;
  unregister(prefix: MentionPrefix, kind: string): void;
  get(prefix: MentionPrefix, kind: string): MentionProviderRegistration | undefined;
  has(prefix: MentionPrefix, kind: string): boolean;
  list(prefix?: MentionPrefix): readonly MentionProviderRegistration[];
  /**
   * Rows for `prefix` + typed `query`: kind rows for scoped/single providers (`!fi` → `!file:`),
   * named items ranked by the query, and the second step of a scoped picker (`file:src/`).
   */
  search(
    prefix: MentionPrefix,
    query: string,
    limit?: number,
  ): Promise<readonly MentionCandidate[]>;
  /** Resolves a full ref through the provider that owns it, or `null`. */
  resolve(ref: string): Promise<MentionResolvedContext | null>;
  clear(): void;
}

const keyOf = (prefix: MentionPrefix, kind: string): string => `${prefix}${kind}`;

function score(label: string, query: string): number {
  if (!query) return 1;
  const l = label.toLowerCase();
  const q = query.toLowerCase();
  if (l === q) return 4;
  if (l.startsWith(q)) return 3;
  if (l.includes(q)) return 2;
  let i = 0;
  for (const ch of l) if (ch === q[i]) i += 1;
  return i === q.length ? 1 : 0;
}

/**
 * @primitive MentionProviderRegistry
 * @invariants
 * - Domain-free: maps `(prefix, kind)` pairs across the five composer triggers (`@`, `/`, `$`,
 *   `#`, `!`) to provider descriptors; never imports features, adapters or shared schemas.
 * - Workspace and runtime context (`file`, `symbol`, `diff`, `terminal`, `errors`, …) registers
 *   exclusively under `!`; `@` is reserved for agents & execution targets (no `@file` aliases).
 * - Re-registering a `(prefix, kind)` replaces it in place; a superseded disposer is a no-op.
 * - `search` ranks prefix > substring > subsequence matches and caps results (default 50).
 * - Resolved payloads carry an explicit integer `tokenCount` for budget badges.
 * @consumers `createComposerTriggerController` (typed trigger popovers), `bindComposerMentionProviders`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function createMentionProviderRegistry(
  initialEntries: readonly MentionProviderRegistration[] = [],
): MentionProviderRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<string, MentionProviderRegistration>>(
    new Map(initialEntries.map((entry) => [keyOf(entry.prefix, entry.kind), entry])),
    EXTERNAL_STORE_SIGNAL,
  );
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  const ofPrefix = (prefix?: MentionPrefix): MentionProviderRegistration[] =>
    [...entries().values()].filter((e) => prefix === undefined || e.prefix === prefix);

  return {
    register(entry) {
      const key = keyOf(entry.prefix, entry.kind);
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(key, entry);
        return next;
      });
      return () => {
        setEntries((prev) => {
          if (prev.get(key) !== entry) return prev;
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      };
    },
    unregister(prefix, kind) {
      const key = keyOf(prefix, kind);
      setEntries((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    },
    get(prefix, kind) {
      return entries().get(keyOf(prefix, kind));
    },
    has(prefix, kind) {
      return entries().has(keyOf(prefix, kind));
    },
    list(prefix) {
      return ofPrefix(prefix);
    },
    async search(prefix, query, limit = 50) {
      const colon = query.indexOf(':');
      if (colon >= 0) {
        const provider = entries().get(keyOf(prefix, query.slice(0, colon)));
        if (!provider || provider.mode !== 'scoped') return [];
        return (await provider.search(query.slice(colon + 1))).slice(0, limit);
      }
      const rows: MentionCandidate[] = [];
      for (const provider of ofPrefix(prefix)) {
        if (provider.mode === 'named') continue;
        if (score(provider.kind, query) === 0) continue;
        if (provider.mode === 'single') {
          // The provider owns its one row (e.g. disabled outside a git repo).
          rows.push(...(await provider.search(query)).slice(0, 1));
          continue;
        }
        const scoped = provider.mode === 'scoped';
        rows.push({
          id: `${prefix}${provider.kind}${scoped ? ':' : ''}`,
          prefix,
          kind: provider.kind,
          ref: `${prefix}${provider.kind}${scoped ? ':' : ''}`,
          label: provider.kind,
          detail: provider.label,
          ...(scoped ? { scope: true } : {}),
        });
      }
      const named = await Promise.all(
        ofPrefix(prefix)
          .filter((p) => p.mode === 'named')
          .map(async (p) => p.search(query)),
      );
      rows.push(...named.flat());
      return rows
        .map((row) => ({
          row,
          s: Math.max(score(row.label, query), row.keyword ? score(row.keyword, query) : 0),
        }))
        .filter((e) => e.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, limit)
        .map((e) => e.row);
    },
    async resolve(ref) {
      const prefix = ref[0] as MentionPrefix;
      const body = ref.slice(1);
      const colon = body.indexOf(':');
      const kind = colon >= 0 ? body.slice(0, colon) : body;
      const direct = entries().get(keyOf(prefix, kind));
      if (direct && direct.mode !== 'named') return (await direct.resolve?.(ref)) ?? null;
      for (const provider of ofPrefix(prefix).filter((p) => p.mode === 'named')) {
        const resolved = await provider.resolve?.(ref);
        if (resolved) return resolved;
      }
      return null;
    },
    clear() {
      setEntries(new Map());
    },
  };
}

/**
 * @primitive mentionProviderRegistry
 * @invariants
 * - Default singleton registry for composer trigger context providers (all five prefixes).
 * @consumers `<Composer />` trigger popovers
 */
export const mentionProviderRegistry: MentionProviderRegistry = createMentionProviderRegistry();
