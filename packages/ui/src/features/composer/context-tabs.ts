import type { MentionCandidate, MentionProviderRegistry } from '../../registries/mentionRegistry';

/** The tabs of the `@` menu, in order. */
export const CONTEXT_TABS = ['all', 'files', 'changes', 'running', 'agents', 'sessions'] as const;
export type ContextTab = (typeof CONTEXT_TABS)[number];
type OneTab = Exclude<ContextTab, 'all'>;

/** The parts of each tab, and the kinds each part lists. */
const PARTS = {
  files: { file: ['file'], folder: ['folder'], symbol: ['symbol'] },
  changes: { diff: ['diff', 'staged'], commit: ['commit'], branch: ['branch'] },
  running: { terminal: ['terminal'] },
  agents: { agent: ['agent'] },
  sessions: { session: ['thread'] },
} as const satisfies Record<OneTab, Record<string, readonly string[]>>;

type PartOf<Tab extends OneTab> = keyof (typeof PARTS)[Tab] & string;
/** What a row is listed under: its tab in All, else a part of the open tab. */
export type ContextGroup = OneTab | { [Tab in OneTab]: PartOf<Tab> }[OneTab];

/** The word a heading stands for: typing it after `@` narrows the menu to what is below the heading. */
export const GROUP_WORDS: Readonly<Record<ContextGroup, string>> = {
  files: 'file',
  changes: 'changes',
  running: 'terminal',
  agents: 'agent',
  sessions: 'session',
  file: 'file',
  folder: 'folder',
  symbol: 'symbol',
  diff: 'diff',
  commit: 'commit',
  branch: 'branch',
  terminal: 'terminal',
  agent: 'agent',
  session: 'session',
};

export interface ContextRow extends MentionCandidate {
  /** The heading it is under; left out where the list needs none. */
  readonly group?: ContextGroup;
}

/** A category word, and what it lists. */
interface Category {
  readonly tab: OneTab;
  /** Left out for a word that means the whole tab. */
  readonly kinds?: readonly string[];
}

const CATEGORIES: ReadonlyMap<string, Category> = new Map<string, Category>([
  ...(
    [
      ['files', 'file', PARTS.files.file],
      ['files', 'folder', PARTS.files.folder],
      ['files', 'symbol', PARTS.files.symbol],
      ['changes', 'commit', PARTS.changes.commit],
      ['agents', 'agent', PARTS.agents.agent],
      ['sessions', 'session', PARTS.sessions.session],
      ['sessions', 'thread', PARTS.sessions.session],
    ] as const
  ).flatMap(([tab, word, kinds]): [string, Category][] => [
    [word, { tab, kinds }],
    [`${word}s`, { tab, kinds }],
  ]),
  ['change', { tab: 'changes' }],
  ['changes', { tab: 'changes' }],
  ['diff', { tab: 'changes', kinds: PARTS.changes.diff }],
  ['staged', { tab: 'changes', kinds: ['staged'] }],
  ['branch', { tab: 'changes', kinds: PARTS.changes.branch }],
  ['branches', { tab: 'changes', kinds: PARTS.changes.branch }],
  ['running', { tab: 'running' }],
  ['terminal', { tab: 'running', kinds: PARTS.running.terminal }],
]);

export interface ContextScope extends Category {
  readonly word: string;
  /** What to look for: the text after the colon. */
  readonly words: string;
}

/**
 * The category typed after `@`: `file:src`, `file:` or just `file`. Without a colon only the whole word counts, so
 * `agents.md` is a search for that file.
 */
export function contextScope(query: string): ContextScope | null {
  const colon = query.indexOf(':');
  const word = (colon < 0 ? query : query.slice(0, colon)).toLowerCase();
  const found = CATEGORIES.get(word);
  return found ? { ...found, word, words: colon < 0 ? '' : query.slice(colon + 1) } : null;
}

/** The tab `by` places after `from`, round and round. */
export function nextContextTab(from: ContextTab, by: 1 | -1): ContextTab {
  const { length } = CONTEXT_TABS;
  return CONTEXT_TABS[(CONTEXT_TABS.indexOf(from) + by + length) % length] ?? 'all';
}

const isPath = (row: MentionCandidate): boolean =>
  !row.scope && (row.kind === 'file' || row.kind === 'folder');

/** The name a row shows first: a file without its folders, else its label. */
export function contextRowName(row: MentionCandidate): string {
  if (!isPath(row)) return row.label;
  const path = row.label.replace(/\/+$/, '');
  return path.slice(path.lastIndexOf('/') + 1) || row.label;
}

/** The quieter text after the name: the folder of a file, else what tells the item apart. */
export function contextRowDetail(row: MentionCandidate): string | undefined {
  if (row.detail || !isPath(row)) return row.detail;
  const path = row.label.replace(/\/+$/, '');
  return path.slice(0, Math.max(0, path.lastIndexOf('/'))) || undefined;
}

/** Smaller is better: the name starts with the words, holds them, or something else matched. */
function distance(row: MentionCandidate, words: string): number {
  const name = contextRowName(row).toLowerCase();
  if (name.startsWith(words)) return 0;
  return name.includes(words) ? 1 : 2;
}

/** Rows of one kind that can be picked. */
async function rowsOfKind(
  registry: MentionProviderRegistry,
  kind: string,
  words: string,
  typedKind: boolean,
): Promise<readonly MentionCandidate[]> {
  const provider = registry.get('@', kind);
  if (!provider) return [];
  const rows =
    provider.mode === 'single'
      ? `${kind} ${provider.label}`.toLowerCase().includes(words.toLowerCase())
        ? await provider.search(words)
        : []
      : await registry.search('@', `${provider.scope ?? kind}:${words}`);
  // Any text would do as the name of a symbol or a branch. That is only meant when the kind was typed.
  return rows.filter((row) => !row.disabled && (typedKind || !row.literal));
}

/** Rows one heading shows in All, and in a tab with more headings than one. */
const ROWS_IN_ALL = 3;
const ROWS_IN_PART = 20;

/**
 * What the `@` menu lists: up to three rows of each kind in All, everything in a tab, and only its own rows for a
 * typed category (`@folder:src`). With words typed, the heading with the best match comes first. `chosen` is the tab
 * picked with Tab or a click; a category typed for another tab gives way to it.
 */
export async function searchContext(
  registry: MentionProviderRegistry,
  chosen: ContextTab | null,
  query: string,
  limit: number,
): Promise<readonly ContextRow[]> {
  const scope = contextScope(query);
  const words = scope ? scope.words : query;
  const holds = scope !== null && (chosen === null || chosen === scope.tab);
  const find = async (kinds: readonly string[], typedKind = false) =>
    (await Promise.all(kinds.map((kind) => rowsOfKind(registry, kind, words, typedKind)))).flat();
  if (holds && scope.kinds) return (await find(scope.kinds, true)).slice(0, limit);

  const tab = holds ? scope.tab : (chosen ?? 'all');
  const lists: readonly (readonly [ContextGroup, readonly string[]])[] =
    tab === 'all'
      ? (Object.keys(PARTS) as OneTab[]).map((name) => [name, Object.values(PARTS[name]).flat()])
      : (Object.entries(PARTS[tab]) as [ContextGroup, readonly string[]][]);
  const typed = words.toLowerCase();
  const found = await Promise.all(
    lists.map(async ([group, kinds]) => {
      const rows = await find(kinds);
      return {
        group,
        rows: typed ? rows.toSorted((a, b) => distance(a, typed) - distance(b, typed)) : rows,
      };
    }),
  );
  const groups = found.filter(({ rows }) => rows.length > 0);
  const [first] = groups;
  if (tab !== 'all' && groups.length === 1) return first?.rows.slice(0, limit) ?? [];
  const best = (rows: readonly MentionCandidate[]): number =>
    typed && rows[0] ? distance(rows[0], typed) : 0;
  const shown = tab === 'all' ? ROWS_IN_ALL : ROWS_IN_PART;
  return groups
    .sort((a, b) => best(a.rows) - best(b.rows))
    .flatMap(({ group, rows }) => rows.slice(0, shown).map((row) => ({ ...row, group })))
    .slice(0, limit);
}
