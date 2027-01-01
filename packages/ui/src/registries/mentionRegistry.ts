import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** The composer's trigger characters (mirrors the shared grammar; kept local: registries are domain-free). */
export type MentionPrefix = '@' | '/' | '$' | '#' | '!';

/** All prefixes in display order. `!` is a shell line and never lists anything. */
export const MENTION_PREFIXES: readonly MentionPrefix[] = ['@', '/', '$', '#', '!'];

/**
 * How a provider is addressed after its prefix:
 * - `named`: the query is the item name (`$tdd`, `#pr-review`).
 * - `scoped`: two-step colon picker (`@file:<path>`, `@agent:<id>`, `@commit:<sha>`).
 * - `single`: one fixed item (`@diff`, `@staged`, `@terminal`).
 */
export type MentionProviderMode = 'named' | 'scoped' | 'single';

/** Candidate row surfaced in a trigger popover. */
export interface MentionCandidate {
  readonly id: string;
  readonly prefix: MentionPrefix;
  readonly kind: string;
  /** Canonical token inserted on pick (`@file:src/a.ts`); ends with `:` for a scope row. */
  readonly ref: string;
  readonly label: string;
  /** Another way to type it, matched like the label: `auth-refactor` for "Auth refactor". */
  readonly keyword?: string;
  readonly detail?: string;
  readonly estimatedTokens?: number;
  /** Scope row: picking it opens the second step instead of inserting a pill. */
  readonly scope?: boolean;
  /** Just what was typed, offered as a name nobody looked up. */
  readonly literal?: boolean;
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
  /** For `scoped`: the word before the colon when it isn't the kind. Kinds can share one (`@agent:`). */
  readonly scope?: string;
  /**
   * For `scoped`: its items are also found without the scope. `always` lists them for a bare prefix too (`@`),
   * `typed` only once something is typed (`@expl`).
   */
  readonly direct?: 'always' | 'typed';
  /** False while nothing can be picked: its kind row shows as a disabled hint. */
  readonly available?: () => boolean;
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
   * Rows for `prefix` + typed `query`: items of `direct` providers and named items, kind rows for scoped and
   * single providers (`@fi` → `@file:`), and the second step of a scoped picker (`file:src/`).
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

/** Items a bare prefix shows before the kinds. */
const DIRECT_ROWS = 8;

const scopeOf = (entry: MentionProviderRegistration): string => entry.scope ?? entry.kind;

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
 * - Domain-free: maps `(prefix, kind)` pairs to provider descriptors; never imports features, adapters or shared
 *   schemas. What belongs under a prefix is the composer's grammar: files, workspace and runtime context, agents,
 *   sessions and projects under `@`, skills under `$`, snippets under `#`, nothing under `!`.
 * - A bare `@` starts with the items of its `direct: 'always'` provider (project files), then the kinds. With text
 *   typed, a kind that starts with it comes first, so `@diff` + Enter is always the diff.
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
      const providers = ofPrefix(prefix);
      const colon = query.indexOf(':');
      if (colon >= 0) {
        const scope = query.slice(0, colon);
        const found = await Promise.all(
          providers
            .filter((p) => p.mode === 'scoped' && scopeOf(p) === scope && p.available?.() !== false)
            .map(async (p) => p.search(query.slice(colon + 1))),
        );
        return found.flat().slice(0, limit);
      }
      const kinds: MentionCandidate[] = [];
      for (const provider of providers) {
        const name = scopeOf(provider);
        if (provider.mode === 'named' || score(name, query) === 0) continue;
        if (kinds.some((row) => row.label === name)) continue;
        if (provider.mode === 'single') {
          // The provider owns its one row (e.g. disabled outside a git repo).
          kinds.push(...(await provider.search(query)).slice(0, 1));
          continue;
        }
        kinds.push({
          id: `${prefix}${name}:`,
          prefix,
          kind: provider.kind,
          ref: `${prefix}${name}:`,
          label: name,
          detail: provider.label,
          scope: true,
          ...(provider.available?.() === false ? { disabled: true } : {}),
        });
      }
      const ranked = (rows: readonly MentionCandidate[]): MentionCandidate[] =>
        rows
          .map((row) => ({
            row,
            s: Math.max(score(row.label, query), row.keyword ? score(row.keyword, query) : 0),
          }))
          .filter((e) => e.s > 0)
          .sort((a, b) => b.s - a.s)
          .map((e) => e.row);
      const rowsOf = async (pick: (p: MentionProviderRegistration) => boolean) =>
        (await Promise.all(providers.filter(pick).map(async (p) => p.search(query)))).flat();
      const [always, typedOnly, named] = await Promise.all([
        rowsOf((p) => p.direct === 'always'),
        rowsOf((p) => p.direct === 'typed' && query !== ''),
        rowsOf((p) => p.mode === 'named'),
      ]);
      // Direct items arrive ranked by whoever searched them. A name with a word that starts with what was typed comes
      // before a long list of files, which would push it out.
      const exact = typedOnly.filter(
        (row) =>
          `${row.label} ${row.keyword ?? ''}`
            .split(/[\s-]+/)
            .some((word) => score(word, query) >= 3) || score(row.label, query) >= 3,
      );
      const items = [
        ...exact,
        ...always,
        ...typedOnly.filter((row) => !exact.includes(row)),
        ...ranked(named),
      ];
      if (query === '') {
        return [...items.slice(0, kinds.length > 0 ? DIRECT_ROWS : limit), ...kinds].slice(
          0,
          limit,
        );
      }
      const typed = query.toLowerCase();
      const isStart = (row: MentionCandidate): boolean => row.label.toLowerCase().startsWith(typed);
      const rankedKinds = ranked(kinds);
      return [
        ...rankedKinds.filter(isStart),
        ...items,
        ...rankedKinds.filter((row) => !isStart(row)),
      ].slice(0, limit);
    },
    async resolve(ref) {
      const prefix = ref[0] as MentionPrefix;
      const body = ref.slice(1);
      const colon = body.indexOf(':');
      const name = colon >= 0 ? body.slice(0, colon) : body;
      const providers = ofPrefix(prefix);
      const addressed = providers.filter((p) => p.mode !== 'named' && scopeOf(p) === name);
      for (const provider of addressed.length > 0
        ? addressed
        : providers.filter((p) => p.mode === 'named')) {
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
 * - Default singleton registry for composer trigger context providers (all prefixes).
 * @consumers `<Composer />` trigger popovers
 */
export const mentionProviderRegistry: MentionProviderRegistry = createMentionProviderRegistry();
