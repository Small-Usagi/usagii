import { createSyncedSignal } from './sync-signal';

/** Where session renames live. The sessions pane writes them; the chat header reads them too. */
export const THREAD_TITLES_STORAGE_KEY = 'usagii.threadTitles';

function readStoredTitles(): Readonly<Record<string, string>> {
  try {
    const raw = globalThis.localStorage?.getItem(THREAD_TITLES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

const [overrides, setOverrides] = createSyncedSignal<Readonly<Record<string, string>>>(
  readStoredTitles(),
);

/** Session renames by thread id, shared by every view that shows a session title. */
export const threadTitleOverrides = overrides;

/** Re-reads the stored renames (a pane mounting after storage changed, or a test reset). */
export function reloadThreadTitleOverrides(): void {
  const next = readStoredTitles();
  if (JSON.stringify(next) === JSON.stringify(overrides())) return;
  setOverrides(next);
}

function storeOverrides(next: Readonly<Record<string, string>>): void {
  try {
    globalThis.localStorage?.setItem(THREAD_TITLES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors: the rename still shows for this run.
  }
  setOverrides(next);
}

/** Renames a session everywhere it is shown, and keeps the name across restarts. */
export function setThreadTitleOverride(threadId: string, title: string): void {
  storeOverrides({ ...overrides(), [threadId]: title });
}

/** Drops a stored rename once the engine holds it, unless a newer rename replaced `title`. */
export function clearThreadTitleOverride(threadId: string, title: string): void {
  if (overrides()[threadId] !== title) return;
  const next = { ...overrides() };
  delete next[threadId];
  storeOverrides(next);
}

/** Longest title the engine stores, in UTF-8 bytes (`thread.title.set`). */
const MAX_TITLE_BYTES = 256;

/** Trims `title` to what the engine stores without splitting a character. */
export function fitThreadTitle(title: string): string {
  const encoder = new TextEncoder();
  let bytes = 0;
  let out = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
    title.trim(),
  )) {
    bytes += encoder.encode(segment).length;
    if (bytes > MAX_TITLE_BYTES) break;
    out += segment;
  }
  return out.trim();
}

/** The title to show for a session: its rename, else the engine's title. */
export function resolveThreadTitle(threadId: string, engineTitle: string): string {
  return overrides()[threadId] || engineTitle;
}
