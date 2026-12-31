import { untrack } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

/** Where session done flags live. Shared by the sessions sidebar and the session heading. */
export const THREAD_DONE_STORAGE_KEY = 'usagii.threadDone';

function getStorage(): Storage | undefined {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return globalThis.localStorage;
}

function readStoredDone(): Readonly<Record<string, string>> {
  try {
    const raw = getStorage()?.getItem(THREAD_DONE_STORAGE_KEY);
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

const [doneMap, setDoneMap] = createSyncedSignal<Readonly<Record<string, string>>>(
  readStoredDone(),
);

/** Session done flags by thread id, shared across the sidebar and chat header. */
export const threadDoneMap = doneMap;

/** Re-reads the stored done flags (a pane mounting after storage changed, or a test reset). */
export function reloadThreadDoneMap(): void {
  const next = readStoredDone();
  if (JSON.stringify(next) === JSON.stringify(untrack(doneMap))) return;
  setDoneMap(next);
}

function storeDoneMap(next: Readonly<Record<string, string>>): void {
  try {
    getStorage()?.setItem(THREAD_DONE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors: the done flag still holds for this run.
  }
  setDoneMap(next);
}

/** Marks several sessions as done, or as not done, in one step. */
export function setThreadsDone(threadIds: readonly string[], done: boolean): void {
  const next = { ...untrack(doneMap) };
  for (const threadId of threadIds) {
    if (done) next[threadId] = '1';
    else delete next[threadId];
  }
  storeDoneMap(next);
}

/** Toggles whether `threadId` is marked as done, syncing every view and persisting to storage. */
export function toggleThreadDone(threadId: string): boolean {
  const current = untrack(doneMap);
  const { [threadId]: wasDone, ...rest } = current;
  const nextDone = !wasDone;
  const updated = nextDone ? { ...current, [threadId]: '1' } : rest;
  storeDoneMap(updated);
  return nextDone;
}
