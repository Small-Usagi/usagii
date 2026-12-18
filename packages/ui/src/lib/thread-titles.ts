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

/** Renames a session everywhere it is shown, and keeps the name across restarts. */
export function setThreadTitleOverride(threadId: string, title: string): void {
  setOverrides((prev) => {
    const next = { ...prev, [threadId]: title };
    try {
      globalThis.localStorage?.setItem(THREAD_TITLES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors: the rename still shows for this run.
    }
    return next;
  });
}

/** The title to show for a session: its rename, else the engine's title. */
export function resolveThreadTitle(threadId: string, engineTitle: string): string {
  return overrides()[threadId] || engineTitle;
}
