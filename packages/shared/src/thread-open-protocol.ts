import { z } from 'zod';
import { cursor, turnId } from './durable-primitives';
import { hydratedMessagePartSchema } from './message-parts';

/**
 * @primitive `THREAD_OPEN_MAX_LIMIT`
 * @invariants Largest `thread.open` page size the wire accepts; a larger `limit` fails
 * `encodeMessage` / `decodeMessage` as `malformed`. The engine may return fewer rows than asked to
 * keep a page small, so only the cursors tell whether there is more.
 * @consumers `thread.open` schema, `ThreadOpsStore.openThreadFull`, `chat-session/thread-rows.ts`,
 * `side-thread-rows.ts` (`ROW_PAGE_LIMIT`)
 */
export const THREAD_OPEN_MAX_LIMIT = 256;

/**
 * @primitive `threadOpenPageFields` (additive durable v1 wire fields of `thread.open`)
 * @invariants
 * - `peek: true` reads the thread's rows only: opening an idle thread from the start does not resume
 *   its queued follow-ups. Omitted or `false` keeps the normal open, which does resume them.
 * - `beforeSeq` reads backwards and wins over `afterSeq`: `null` is the newest page, a cursor the
 *   page just before it. Rows stay in ascending order.
 * - `resume: true` marks a read that starts at a cursor as a reopening, so it resumes follow-ups too.
 * - `withParts: true` adds the message parts of the turns that start on the page.
 * @consumers `DurableChatService` (`thread.open`), `engine-ipc/chat.ts`
 */
export const threadOpenPageFields = {
  peek: z.boolean().optional(),
  beforeSeq: cursor.nullable().optional(),
  resume: z.boolean().optional(),
  withParts: z.boolean().optional(),
};

/**
 * @primitive `threadSnapshotPageFields` (additive durable v1 wire fields of `thread.snapshot`)
 * @invariants
 * - `prevBeforeSeq` is only on a page read backwards: the cursor of the older page, `null` at the start.
 * - `rewindRev` changes whenever a rewind hides turns or is undone; rows read under another value
 *   must be read again.
 * - `turnParts` leaves out turns without parts.
 * @consumers `chat-session/thread-rows.ts`
 */
export const threadSnapshotPageFields = {
  prevBeforeSeq: cursor.nullable().optional(),
  rewindRev: z.string().max(64).optional(),
  turnParts: z
    .array(z.strictObject({ turnId, parts: z.array(hydratedMessagePartSchema).max(256) }))
    .max(THREAD_OPEN_MAX_LIMIT)
    .optional(),
};
