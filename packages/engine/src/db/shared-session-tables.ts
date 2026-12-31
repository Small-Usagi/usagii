/** The open profile's own database, or the one all profiles share. */
export type Schema = 'main' | 'shared';

/** Rows that hang on a turn of the session. */
export const TURNS = (schema: Schema): string =>
  `message_id IN (SELECT turn_id FROM ${schema}.turn WHERE thread_id = ?1)`;
const THREAD = (): string => 'thread_id = ?1';
const REWINDS = (schema: Schema): string =>
  `rewind_id IN (SELECT id FROM ${schema}.thread_rewinds WHERE thread_id = ?1)`;

/** Everything a session is made of, besides its events. `text` and `json` columns can hold secrets. */
export const SESSION_TABLES: readonly {
  readonly table: string;
  readonly where: (schema: Schema) => string;
  readonly text?: readonly string[];
  readonly json?: readonly string[];
}[] = [
  { table: 'thread', where: THREAD, text: ['title'] },
  { table: 'turn', where: THREAD },
  { table: 'thread_filter', where: THREAD },
  { table: 'thread_worktree', where: THREAD },
  { table: 'checklist_item', where: THREAD },
  { table: 'message_part', where: TURNS, text: ['text'], json: ['blob_ref'] },
  { table: 'context_pins', where: THREAD },
  { table: 'context_exclusions', where: THREAD, text: ['reason'] },
  { table: 'thread_rewinds', where: THREAD },
  { table: 'thread_rewind_turns', where: REWINDS },
  { table: 'context_snapshots', where: THREAD, json: ['snapshot_json'] },
  { table: 'compaction_checkpoints', where: THREAD, text: ['summary_md'] },
  {
    table: 'subagent_runs',
    where: () => 'parent_thread_id = ?1',
    text: ['return_envelope'],
    json: ['steps_json'],
  },
  { table: 'search_doc', where: THREAD, text: ['title', 'body'] },
];

/** File snapshots are not shared, so only the profile that rewound knows them and can undo it. */
export const OWN_COLUMNS = [
  'thread_rewinds.undo_checkpoint_id',
  'thread_rewinds.checkpoint_ids_json',
];

function compositeRowKey(row: Record<string, unknown>, keys: readonly string[]): string {
  return JSON.stringify(keys.map((key) => row[key] ?? null));
}

export function indexRowsByKey<T extends Record<string, unknown>>(
  rows: readonly T[],
  keys: readonly string[],
): { readonly get: (row: T) => T | undefined } {
  const byKey = new Map(rows.map((row) => [compositeRowKey(row, keys), row]));
  return { get: (row) => byKey.get(compositeRowKey(row, keys)) };
}

export function restoreLocalColumns<T extends Record<string, unknown>>(
  row: T,
  mine: T | null | undefined,
  columns: readonly string[],
  hide: (source: T) => T,
): void {
  if (!mine) return;
  const known = hide(mine);
  for (const column of columns) {
    if (known[column] === row[column])
      (row as Record<string, unknown>)[column] = mine[column] ?? null;
  }
}

export function hideRowColumns<T extends Record<string, unknown>>(
  row: T,
  text: readonly string[],
  json: readonly string[],
  hideText: (value: string) => string,
  hideJsonValue: (value: string) => string,
): T {
  const next = { ...row } as Record<string, unknown>;
  for (const column of text) {
    if (typeof next[column] === 'string') next[column] = hideText(next[column] as string);
  }
  for (const column of json) {
    if (typeof next[column] === 'string') next[column] = hideJsonValue(next[column] as string);
  }
  return next as T;
}
