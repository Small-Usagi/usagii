import { type Accessor, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

/** A delete the person asked for that the engine has not confirmed yet. */
export interface PendingThreadDelete {
  readonly threadId: string;
  readonly projectId: string | null;
}

/** Where unconfirmed deletes survive a crash, a kill or a close too slow to send them. */
export interface PendingThreadDeleteStore {
  readonly read: () => readonly PendingThreadDelete[];
  readonly write: (entries: readonly PendingThreadDelete[]) => void;
}

/** What an undoable delete needs from the chat session and the shell. */
export interface UndoableThreadDeleteDeps {
  /** Sends `thread.delete`; resolves false when the engine refused it. */
  readonly deleteThread: (threadId: string, projectId: string | null) => Promise<boolean>;
  /**
   * Sends a bare `thread.delete`, quietly. `resume` uses it for deletes left over from an earlier
   * launch (it may have landed already: the engine then answers not_found, so any outcome counts as
   * done and nothing is shown); `flush` uses it at app close, where only a resolved send is dropped
   * from `store`.
   */
  readonly resendDelete: (threadId: string) => Promise<unknown>;
  readonly activeThreadId: () => string | null;
  /** Shows the project's new-session draft in place of a session that went away. */
  readonly startNewSession: (projectId: string | null) => void;
  readonly selectThread: (threadId: string) => void;
  /**
   * Shows the "Deleted" notice whose action calls `undo`. Return true when the notice will call
   * `closed` as it goes away: the delete then waits for that too, so Undo never stays on screen
   * (a notice paused under the pointer, say) after the delete has gone out.
   */
  readonly notifyDeleted: (title: string, undo: () => void, closed: () => void) => boolean | void;
  readonly notifyFailed: () => void;
  /** The shortest time Undo stays available: the toast's lifetime, or longer while it is paused. */
  readonly undoWindowMs: number;
  /** Keeps unconfirmed deletes across launches; without it, a crash mid-window loses them. */
  readonly store?: PendingThreadDeleteStore;
}

export interface UndoableThreadDelete {
  /** Sessions deleted a moment ago, or not yet confirmed by the engine; lists leave them out. */
  readonly hiddenThreadIds: Accessor<ReadonlySet<string>>;
  readonly request: (threadId: string, projectId: string | null, title: string) => void;
  /** Sends every delete still waiting now (the app is closing, so Undo goes away); settles when sent. */
  readonly flush: () => Promise<void>;
  /**
   * Sends the deletes an earlier launch left unconfirmed (it crashed, was killed, or closed before
   * the engine answered). Their rows stay hidden until it settles. Call once, after the engine is up.
   * Resolves to the deletes it resent, so the shell can move off one that is still open.
   */
  readonly resume: () => Promise<readonly PendingThreadDelete[]>;
}

/**
 * Delete session on one click, with Undo in its toast instead of a confirm. The engine soft-deletes
 * with no undelete, so the row is hidden at once and `thread.delete` goes out only when the undo window
 * ends; Undo cancels it. An open session hands the chat to its project's draft at once; Undo reopens it
 * only while that draft is still showing (it never pulls the person off a session they moved to).
 *
 * Every delete is written to `store` on request and dropped once the engine answers (or on Undo).
 * Closing the app mid-window calls `flush` (the app-close hook does); a delete the close could not
 * finish, or one a crash cut off, is still in `store`, and `resume` sends it on the next launch.
 */
export function createUndoableThreadDelete(deps: UndoableThreadDeleteDeps): UndoableThreadDelete {
  const [hidden, rawSetHidden] = createSignal<ReadonlySet<string>>(
    new Set(),
    EXTERNAL_STORE_SIGNAL,
  );
  const setHidden = (update: (prev: ReadonlySet<string>) => ReadonlySet<string>): void => {
    syncFlush(() => rawSetHidden(update));
  };
  const pending = new Map<
    string,
    { readonly timer: ReturnType<typeof setTimeout>; readonly projectId: string | null }
  >();

  const hide = (threadIds: readonly string[]): void =>
    setHidden((prev) => {
      const next = new Set(prev);
      for (const id of threadIds) next.add(id);
      return next;
    });
  const unhide = (threadId: string): void =>
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(threadId);
      return next;
    });

  // A broken store (full, blocked, corrupt) costs only the crash cover, never the delete itself.
  const readStore = (): readonly PendingThreadDelete[] => {
    try {
      return deps.store?.read() ?? [];
    } catch {
      return [];
    }
  };
  const writeStore = (entries: readonly PendingThreadDelete[]): void => {
    try {
      deps.store?.write(entries);
    } catch {
      // Ignored: see readStore.
    }
  };
  const remember = (entry: PendingThreadDelete): void =>
    writeStore([...readStore().filter((e) => e.threadId !== entry.threadId), entry]);
  const forget = (threadId: string): void =>
    writeStore(readStore().filter((e) => e.threadId !== threadId));

  const commit = async (threadId: string, projectId: string | null): Promise<void> => {
    pending.delete(threadId);
    let ok = false;
    try {
      ok = await deps.deleteThread(threadId, projectId);
    } catch {
      // Treated as refused: the row comes back and the failure notice shows.
    }
    // Answered either way: a refused delete is not retried next launch (the row is back to show it).
    forget(threadId);
    unhide(threadId);
    if (!ok) deps.notifyFailed();
  };

  const request = (threadId: string, projectId: string | null, title: string): void => {
    if (pending.has(threadId) || hidden().has(threadId)) return;
    const wasActive = deps.activeThreadId() === threadId;
    hide([threadId]);
    remember({ threadId, projectId });
    if (wasActive) deps.startNewSession(projectId);
    // The delete goes out once the window has run and the notice has gone, whichever is later.
    let windowDone = false;
    let noticeGone = false;
    const tryCommit = (): void => {
      if (windowDone && noticeGone && pending.has(threadId)) void commit(threadId, projectId);
    };
    const timer = setTimeout(() => {
      windowDone = true;
      tryCommit();
    }, deps.undoWindowMs);
    pending.set(threadId, { timer, projectId });
    const tracksClose = deps.notifyDeleted(
      title,
      () => {
        const entry = pending.get(threadId);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(threadId);
        forget(threadId);
        unhide(threadId);
        if (wasActive && deps.activeThreadId() === null) deps.selectThread(threadId);
      },
      () => {
        noticeGone = true;
        tryCommit();
      },
    );
    if (tracksClose !== true) noticeGone = true;
  };

  // The app is closing: send only the bare delete (`resendDelete`, no list refresh or new-session
  // draft) so it fits the close handshake's short wait. A delete that doesn't land in time stays in
  // `store`, and `resume` sends it on the next launch.
  const flush = async (): Promise<void> => {
    const waiting = [...pending];
    for (const [threadId, entry] of waiting) {
      clearTimeout(entry.timer);
      pending.delete(threadId);
    }
    await Promise.allSettled(
      waiting.map(async ([threadId]) => {
        await deps.resendDelete(threadId);
        forget(threadId);
      }),
    );
  };

  let resumed = false;
  const resume = async (): Promise<readonly PendingThreadDelete[]> => {
    if (resumed) return [];
    resumed = true;
    const leftover = readStore().filter((e) => !pending.has(e.threadId));
    if (leftover.length === 0) return [];
    hide(leftover.map((e) => e.threadId));
    await Promise.allSettled(
      leftover.map(async (entry) => {
        try {
          await deps.resendDelete(entry.threadId);
        } catch {
          // Already deleted (not_found) or refused: done either way, see resendDelete.
        }
        forget(entry.threadId);
        unhide(entry.threadId);
      }),
    );
    return leftover;
  };

  return { hiddenThreadIds: hidden, request, flush, resume };
}

/** `localStorage` key for unconfirmed deletes; versioned so a shape change can't misread old data. */
export const PENDING_THREAD_DELETES_KEY = 'usagii.pendingThreadDeletes.v1';

/** A `PendingThreadDeleteStore` over Web Storage; ignores anything that isn't a well-formed entry. */
export function createStoragePendingDeleteStore(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): PendingThreadDeleteStore {
  return {
    read() {
      const raw = storage.getItem(PENDING_THREAD_DELETES_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item: unknown): PendingThreadDelete[] => {
        if (typeof item !== 'object' || item === null) return [];
        const { threadId, projectId } = item as Record<string, unknown>;
        if (typeof threadId !== 'string' || threadId.length === 0) return [];
        return [{ threadId, projectId: typeof projectId === 'string' ? projectId : null }];
      });
    },
    write(entries) {
      if (entries.length === 0) storage.removeItem(PENDING_THREAD_DELETES_KEY);
      else storage.setItem(PENDING_THREAD_DELETES_KEY, JSON.stringify(entries));
    },
  };
}
