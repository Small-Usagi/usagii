import type { Database } from 'bun:sqlite';
import { THREAD_OPEN_MAX_LIMIT } from '@usagii/shared';
import { DbError } from './errors';
import { isCanonicalCursor } from './event-journal';
import { hasEventMetadataColumns } from './event-metadata';
import { visibleTurnSql } from './visible-turns';

/** A page ends once its payloads pass this size, so one reply stays small whatever the rows hold. */
const PAGE_MAX_CHARS = 1_048_576;
/** Rows read per query: how far a page of large payloads can read past its size. */
const BATCH_ROWS = 16;

interface RawEventRow {
  seq: string;
  thread_rev: number;
  event_id: string;
  turn_id: string | null;
  kind: string;
  preset_id: string;
  preset_version: number;
  created_at: number;
  payload_json: string;
  token_count?: number;
  is_pinned?: number;
  pin_kind?: string | null;
}

export interface ThreadPageRow {
  readonly seq: string;
  readonly eventId: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly presetId: string;
  readonly presetVersion: number;
  readonly createdAt: number;
  readonly payloadJson: string;
  readonly tokenCount?: number;
  readonly isPinned?: boolean;
  readonly pinKind?: string | null;
}

export interface ThreadPage {
  readonly rows: ThreadPageRow[];
  readonly nextAfterSeq: string | null;
  readonly prevBeforeSeq?: string | null;
  readonly rewindRev: string;
}

const toPageRow = (r: RawEventRow): ThreadPageRow => ({
  seq: r.seq,
  eventId: r.event_id,
  turnId: r.turn_id,
  kind: r.kind,
  presetId: r.preset_id,
  presetVersion: r.preset_version,
  createdAt: r.created_at,
  payloadJson: r.payload_json,
  ...(r.token_count !== undefined ? { tokenCount: r.token_count } : {}),
  ...(r.is_pinned !== undefined ? { isPinned: r.is_pinned === 1 } : {}),
  ...(r.pin_kind !== undefined ? { pinKind: r.pin_kind } : {}),
});

/** Changes when a rewind hides turns of the thread or is undone: rewinds are only added, and undone once. */
function readRewindRev(db: Database, threadId: string): string {
  if (visibleTurnSql(db, 'turn_id') === '1 = 1') return '0.0';
  const row = db
    .query<{ total: number; undone: number }, [string]>(
      'SELECT COUNT(*) AS total, COUNT(undone_at) AS undone FROM thread_rewinds WHERE thread_id = ?1',
    )
    .get(threadId);
  return `${row?.total ?? 0}.${row?.undone ?? 0}`;
}

/**
 * @primitive readThreadPage
 * @invariants
 * - One page of a thread's visible rows, always in ascending order: after `afterSeq`, or, when
 *   `beforeSeq` is given, the newest ones before it (`null` = from the end).
 * - Holds at most `limit` rows and stops early once the payloads pass `PAGE_MAX_CHARS`, but never
 *   returns an empty page while there is more. Only the cursors say whether there is more.
 * - Walks the `(thread_id, thread_rev)` index, whose order is the order of `seq`, so a page costs the
 *   same however long the thread is.
 * @consumers `ThreadOpsStore.openThreadFull`
 */
export function readThreadPage(
  db: Database,
  input: {
    readonly threadId: string;
    readonly afterSeq: string | null;
    readonly beforeSeq?: string | null;
    readonly limit: number;
  },
): ThreadPage {
  const { threadId, afterSeq, beforeSeq } = input;
  const backwards = beforeSeq !== undefined;
  const cursor = backwards ? beforeSeq : afterSeq;
  if (cursor !== null && !isCanonicalCursor(cursor)) {
    throw new DbError('malformed', 'invalid cursor');
  }
  const limit = Math.max(1, Math.min(input.limit, THREAD_OPEN_MAX_LIMIT));
  const edge = backwards ? '<' : '>';

  // The cursor's own row is normally there; otherwise start at its nearest neighbour.
  const revOf = (seq: string): number | null =>
    db
      .query<{ rev: number }, [string, string]>(
        'SELECT thread_rev AS rev FROM event_log WHERE thread_id = ?1 AND seq = CAST(?2 AS INTEGER)',
      )
      .get(threadId, seq)?.rev ??
    db
      .query<{ rev: number | null }, [string, string]>(
        backwards
          ? 'SELECT MIN(thread_rev) AS rev FROM event_log WHERE thread_id = ?1 AND seq > CAST(?2 AS INTEGER)'
          : 'SELECT MAX(thread_rev) AS rev FROM event_log WHERE thread_id = ?1 AND seq < CAST(?2 AS INTEGER)',
      )
      .get(threadId, seq)?.rev ??
    null;
  let from = (cursor === null ? null : revOf(cursor)) ?? (backwards ? Number.MAX_SAFE_INTEGER : 0);

  const metadata = hasEventMetadataColumns(db) ? ', token_count, is_pinned, pin_kind' : '';
  const batch = db.query<RawEventRow, [string, number, number]>(
    `SELECT CAST(seq AS TEXT) AS seq, thread_rev, event_id, turn_id, kind, preset_id, preset_version,
            created_at, payload_json${metadata}
     FROM event_log
     WHERE thread_id = ?1 AND thread_rev ${edge} ?2 AND ${visibleTurnSql(db, 'turn_id')}
     ORDER BY thread_rev ${backwards ? 'DESC' : 'ASC'}
     LIMIT ?3`,
  );

  const rows: ThreadPageRow[] = [];
  let chars = 0;
  let more = true;
  while (more && rows.length < limit && chars < PAGE_MAX_CHARS) {
    const wanted = Math.min(BATCH_ROWS, limit - rows.length);
    const found = batch.all(threadId, from, wanted);
    more = found.length === wanted;
    for (const row of found) {
      rows.push(toPageRow(row));
      from = row.thread_rev;
      chars += row.payload_json.length;
      if (chars >= PAGE_MAX_CHARS) {
        more = more || row !== found.at(-1);
        break;
      }
    }
  }
  const nextCursor = more ? (rows.at(-1)?.seq ?? null) : null;
  const rewindRev = readRewindRev(db, threadId);
  if (!backwards) return { rows, nextAfterSeq: nextCursor, rewindRev };
  return { rows: rows.reverse(), nextAfterSeq: null, prevBeforeSeq: nextCursor, rewindRev };
}
