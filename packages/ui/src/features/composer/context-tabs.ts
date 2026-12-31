import type { MentionCandidate, MentionProviderRegistry } from '../../registries/mentionRegistry';

/** The tabs of the `@` menu, in order. */
export const CONTEXT_TABS = ['all', 'files', 'changes', 'running', 'agents', 'sessions'] as const;
export type ContextTab = (typeof CONTEXT_TABS)[number];

/** What each tab holds, as the words typed before the colon (`@file:`) or alone (`@diff`). */
const TAB_SCOPES: Readonly<Record<Exclude<ContextTab, 'all'>, readonly string[]>> = {
  files: ['file', 'folder', 'symbol'],
  changes: ['diff', 'staged', 'commit', 'branch'],
  running: ['terminal', 'errors', 'runtime', 'browser'],
  agents: ['agent'],
  sessions: ['thread'],
};

/** The tab a typed scope belongs to: `files` for `file:src`. */
export function tabOfQuery(query: string): ContextTab | null {
  const colon = query.indexOf(':');
  if (colon < 0) return null;
  const scope = query.slice(0, colon);
  return CONTEXT_TABS.find((tab) => tab !== 'all' && TAB_SCOPES[tab].includes(scope)) ?? null;
}

/** The tab `by` places after `from`, round and round. */
export function nextContextTab(from: ContextTab, by: 1 | -1): ContextTab {
  const { length } = CONTEXT_TABS;
  return CONTEXT_TABS[(CONTEXT_TABS.indexOf(from) + by + length) % length] ?? 'all';
}

/** Rows of one scope. Kinds that read alike in one list (a folder, a symbol, a branch) say what they are. */
async function scopeRows(
  registry: MentionProviderRegistry,
  scope: string,
  words: string,
): Promise<readonly MentionCandidate[]> {
  const provider = registry.get('@', scope);
  if (provider?.mode === 'single') {
    return scope.includes(words.toLowerCase()) ? provider.search(words) : [];
  }
  const rows = await registry.search('@', `${scope}:${words}`);
  if (!provider || scope === 'file') return rows;
  return rows.map((row) => (row.detail ? row : { ...row, detail: provider.label }));
}

/**
 * What the `@` menu lists for a chosen tab: everything as usual for `all`, else the items of each of the tab's
 * kinds. A scope typed for another tab gives way to the choice, so only the words after it are searched for.
 */
export async function searchContextTab(
  registry: MentionProviderRegistry,
  tab: ContextTab,
  query: string,
  limit: number,
): Promise<readonly MentionCandidate[]> {
  const typed = tabOfQuery(query);
  if (typed === tab && typed !== null) return registry.search('@', query, limit);
  const words = typed === null ? query : query.slice(query.indexOf(':') + 1);
  if (tab === 'all') return registry.search('@', words, limit);
  const rows = await Promise.all(
    TAB_SCOPES[tab].map(async (scope) => scopeRows(registry, scope, words)),
  );
  return rows.flat().slice(0, limit);
}
