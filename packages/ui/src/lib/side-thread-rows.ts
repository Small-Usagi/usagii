import { type CommittedRow, THREAD_OPEN_MAX_LIMIT } from '@usagii/shared';
import { fitSessionContext, parseRowsIntoTurns, sessionContextHeader } from './chat-session';
import type { ChatSessionIpc } from './engine-ipc';
import type { SideThreadAttachedSession } from './side-thread-send';

/** `thread.open` page size: the wire caps `limit` at `THREAD_OPEN_MAX_LIMIT`, anything larger is `malformed`. */
export const ROW_PAGE_LIMIT = THREAD_OPEN_MAX_LIMIT;
const ATTACHED_SESSION_MAX_PAGES = 4_096;

/** Reads every committed row of the side thread, paginating `thread.open` without silent truncation. */
export async function fetchAllRows(
  ipc: ChatSessionIpc,
  threadId: string,
  peek = false,
  maxPages = Number.POSITIVE_INFINITY,
): Promise<{ title: string; rows: readonly CommittedRow[] }> {
  let afterSeq: string | null = null;
  const rows: CommittedRow[] = [];
  const seenCursors = new Set<string>();
  let title = '';
  let pages = 0;
  while (pages < maxPages) {
    pages += 1;
    const snap = await ipc.openThread(threadId, afterSeq, ROW_PAGE_LIMIT, peek);
    title = snap.title;
    rows.push(...snap.rows);
    if (!snap.nextAfterSeq || seenCursors.has(snap.nextAfterSeq)) break;
    seenCursors.add(snap.nextAfterSeq);
    afterSeq = snap.nextAfterSeq;
  }
  return { title, rows };
}

/** Expands attached session references into bounded transcripts using Main's `fitSessionContext`. */
export async function expandAttachedSessions(
  ipc: ChatSessionIpc,
  prompt: string,
  attachedSessions: readonly SideThreadAttachedSession[] | undefined,
): Promise<string> {
  if (!attachedSessions || attachedSessions.length === 0) return prompt;
  const seen = new Set<string>();
  const found: { header: string; transcript: string }[] = [];
  for (const ref of attachedSessions) {
    if (!ref.threadId || seen.has(ref.threadId)) continue;
    seen.add(ref.threadId);
    try {
      const { title, rows } = await fetchAllRows(
        ipc,
        ref.threadId,
        true,
        ATTACHED_SESSION_MAX_PAGES,
      );
      const transcript = parseRowsIntoTurns(rows, new Map(), ref.threadId)
        .map((turn) =>
          [
            `User: ${turn.prompt.trim()}`,
            turn.assistantText.trim() && `Assistant: ${turn.assistantText.trim()}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        )
        .join('\n\n');
      if (!transcript) continue;
      found.push({
        header: sessionContextHeader(title || ref.label, ref.refId),
        transcript,
      });
    } catch {
      // Unreadable session: the bracketed reference in the prompt still names it.
    }
  }
  return fitSessionContext(prompt, found);
}
