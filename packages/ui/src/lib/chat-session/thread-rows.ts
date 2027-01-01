import { type CommittedRow, type HydratedMessagePart, THREAD_OPEN_MAX_LIMIT } from '@usagii/shared';
import type { ChatSessionIpc, PayloadOf } from '../engine-ipc';

type Snapshot = PayloadOf<'thread.snapshot'>;

/** Rows in the first page of a thread: enough turns to fill the window. */
const NEWEST_PAGE_ROWS = 128;

/** What has been read of a thread. It grows in place; `version` goes up whenever its turns can differ. */
export interface ThreadRows {
  readonly threadId: string;
  title: string;
  archived: boolean;
  pinned: boolean;
  rows: readonly CommittedRow[];
  readonly parts: Map<string, readonly HydratedMessagePart[]>;
  /** Cursor of the older page that is still to be read; `null` once the start was reached. */
  olderThan: string | null;
  rewindRev: string | undefined;
  version: number;
}

const startedTurns = (rows: readonly CommittedRow[]): string[] => [
  ...new Set(
    rows.flatMap((row) => (row.kind === 'turn.started' && row.turnId ? [row.turnId] : [])),
  ),
];

/** Whether the loaded rows can be shown while older ones are missing. */
const standsAlone = (source: ThreadRows): boolean =>
  source.rows.some((row) => row.kind === 'turn.started') &&
  // An interface block belongs to the turn that first drew it, which may be on an older page.
  !source.rows.some((row) => row.kind?.startsWith('ui.'));

/**
 * @primitive createThreadRowReader
 * @invariants
 * - Reads a thread newest page first, then its older pages, then only what was added since.
 * - A saved row never changes, but a rewind can hide some and a shared session can be written anew.
 *   `readNew` and `readOlder` answer `false` when that happened: the caller must start over.
 * - Reads can overlap: rows are only ever added past the ones already there.
 * - Only `readNewest` and `readNew` resume a thread's queued follow-ups, and never with `peek`.
 * @consumers `thread-hydration.ts`
 */
export function createThreadRowReader(ipc: ChatSessionIpc) {
  const setParts = (
    source: ThreadRows,
    turnId: string,
    parts: readonly HydratedMessagePart[],
  ): void => {
    const known = source.parts.get(turnId) ?? [];
    if (JSON.stringify(known) === JSON.stringify(parts)) return;
    source.parts.set(turnId, parts);
    source.version += 1;
  };

  const readParts = async (source: ThreadRows, turnIds: readonly string[]): Promise<void> => {
    await Promise.all(
      turnIds.map(async (turnId) => {
        try {
          setParts(source, turnId, await ipc.getMessageParts(source.threadId, turnId, 0));
        } catch {
          // The prompt text still shows; the next read tries again.
        }
      }),
    );
  };

  const addParts = async (source: ThreadRows, snap: Snapshot): Promise<void> => {
    if (!snap.turnParts) return readParts(source, startedTurns(snap.rows));
    for (const entry of snap.turnParts) setParts(source, entry.turnId, entry.parts);
  };

  const append = (source: ThreadRows, rows: readonly CommittedRow[]): void => {
    const last = source.rows.at(-1);
    const added = last ? rows.filter((row) => BigInt(row.seq) > BigInt(last.seq)) : rows;
    if (added.length === 0) return;
    source.rows = [...source.rows, ...added];
    source.version += 1;
  };

  /** Follows `nextAfterSeq` from `first` to the end of the thread; `false` when it was rewound on the way. */
  const appendFrom = async (
    source: ThreadRows,
    first: Snapshot,
    peek: boolean,
  ): Promise<boolean> => {
    let snap = first;
    for (;;) {
      if (snap.rewindRev !== source.rewindRev) return false;
      append(source, snap.rows);
      await addParts(source, snap);
      const after = snap.nextAfterSeq;
      if (!after) return true;
      snap = await ipc.openThread(source.threadId, after, THREAD_OPEN_MAX_LIMIT, peek, {
        withParts: true,
      });
      if (snap.nextAfterSeq === after) return true;
    }
  };

  const readOlder = async (source: ThreadRows): Promise<boolean> => {
    const before = source.olderThan;
    if (before === null) return true;
    const snap = await ipc.openThread(source.threadId, null, THREAD_OPEN_MAX_LIMIT, true, {
      beforeSeq: before,
      withParts: true,
    });
    if (snap.rewindRev !== source.rewindRev) return false;
    if (source.olderThan !== before) return true;
    source.rows = [...snap.rows, ...source.rows];
    source.olderThan = snap.prevBeforeSeq ?? null;
    source.version += 1;
    await addParts(source, snap);
    return true;
  };

  /** Reads the end of a thread, or with `whole` all of it. */
  const readNewest = async (
    threadId: string,
    options: { readonly peek: boolean; readonly whole: boolean },
  ): Promise<ThreadRows> => {
    for (;;) {
      const snap = await ipc.openThread(threadId, null, NEWEST_PAGE_ROWS, options.peek, {
        beforeSeq: null,
        withParts: true,
      });
      const source: ThreadRows = {
        threadId,
        title: snap.title,
        archived: Boolean(snap.archived),
        pinned: Boolean(snap.pinned),
        rows: [],
        parts: new Map(),
        olderThan: snap.prevBeforeSeq ?? null,
        rewindRev: snap.rewindRev,
        version: 0,
      };
      let intact = await appendFrom(source, snap, options.peek);
      while (intact && source.olderThan !== null && (options.whole || !standsAlone(source))) {
        intact = await readOlder(source);
      }
      if (intact) return source;
    }
  };

  /** Adds what was committed since the last read. */
  const readNew = async (source: ThreadRows, peek: boolean): Promise<boolean> => {
    const last = source.rows.at(-1);
    const beforeLast = source.rows.at(-2);
    if (!last || !beforeLast) return false;
    const newestKnown = startedTurns(source.rows).at(-1);
    // Starts one row early: getting the same last row back shows that these are still the same rows.
    const snap = await ipc.openThread(
      source.threadId,
      beforeLast.seq,
      THREAD_OPEN_MAX_LIMIT,
      peek,
      peek ? { withParts: true } : { withParts: true, resume: true },
    );
    const [first] = snap.rows;
    if (first?.seq !== last.seq || first.eventId !== last.eventId) return false;
    if (snap.rewindRev !== source.rewindRev) return false;
    source.title = snap.title;
    source.archived = Boolean(snap.archived);
    source.pinned = Boolean(snap.pinned);
    if (!(await appendFrom(source, snap, peek))) return false;
    // A reference shows its title only while it is shared, and the newest message's parts are saved
    // just after its first row, so the last read may have missed those of the newest turn it knew.
    const turns = startedTurns(source.rows);
    const recent = turns.slice(Math.max(0, turns.indexOf(newestKnown ?? '')));
    await readParts(source, [
      ...[...source.parts]
        .filter(([, parts]) => parts.some((part) => part.kind === 'forge_ref'))
        .map(([turnId]) => turnId),
      ...recent.filter((turnId) => !source.parts.has(turnId)),
    ]);
    return true;
  };

  return { readNewest, readNew, readOlder };
}
