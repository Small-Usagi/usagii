import { createHash } from 'node:crypto';
import type { ThreadAttentionSummary, ThreadListItem } from '@usagii/shared';
import type { PendingApprovalRecord } from '../acp/approvals';

/** One pending GenUI question blocking a thread. */
export interface PendingQuestionSummary {
  readonly blockId: string;
  readonly title: string;
  readonly detail?: string;
}

export interface ThreadStatusEnrichmentDeps {
  readonly pendingApprovalsFor: (threadId: string) => readonly PendingApprovalRecord[];
  readonly pendingQuestionsFor: (threadId: string) => readonly PendingQuestionSummary[];
}

function summarizeApproval(
  records: readonly PendingApprovalRecord[],
): ThreadAttentionSummary | undefined {
  const first = records[0];
  if (!first) return undefined;
  const title = (first.title.trim() || first.toolKey.trim() || 'Permission needed').slice(0, 200);
  const detailSource =
    first.toolKey.trim() && first.toolKey.trim() !== title
      ? `${first.toolKind ? `${first.toolKind}: ` : ''}${first.toolKey.trim()}`
      : first.toolKind.trim() || undefined;
  const detail = detailSource ? detailSource.slice(0, 320) : undefined;
  return {
    kind: 'permission',
    title,
    ...(detail ? { detail } : {}),
    ...(records.length > 1 ? { count: records.length } : {}),
  };
}

function summarizeQuestion(
  questions: readonly PendingQuestionSummary[],
): ThreadAttentionSummary | undefined {
  const first = questions[0];
  if (!first) return undefined;
  const title = (first.title.trim() || 'Question waiting').slice(0, 200);
  const detail = first.detail?.trim() ? first.detail.trim().slice(0, 320) : undefined;
  return {
    kind: 'question',
    title,
    ...(detail ? { detail } : {}),
    ...(questions.length > 1 ? { count: questions.length } : {}),
  };
}

/**
 * @primitive enrichThreadListItems
 * @invariants
 * - Merges live in-memory pending approvals and pending GenUI questions onto SQLite-backed
 *   `ThreadListItem` rows without mutating inputs.
 * - Priority order: `needs_input` (approval or question) > `running` (`activeTurnId !== null`) >
 *   persisted `error` / `completed` / `idle`.
 * - Bounded plain-text `attention` summaries never expose secrets or unbounded tool payloads.
 * @consumers `DurableChatService` (`thread.list`)
 */
export function enrichThreadListItems(
  items: readonly ThreadListItem[],
  deps: ThreadStatusEnrichmentDeps,
): ThreadListItem[] {
  return items.map((item) => {
    const approvals = deps.pendingApprovalsFor(item.threadId);
    const questions = deps.pendingQuestionsFor(item.threadId);
    const totalCount = approvals.length + questions.length;
    const baseAttention = summarizeApproval(approvals) ?? summarizeQuestion(questions);
    if (baseAttention) {
      const attention: ThreadAttentionSummary =
        totalCount > 1 ? { ...baseAttention, count: totalCount } : baseAttention;
      return { ...item, reviewStatus: 'needs_input', attention };
    }
    if (item.activeTurnId !== null) {
      return { ...item, reviewStatus: 'running' };
    }
    return item;
  });
}

/** Convenience wrapper for `DurableChatService` reading directly from its active turn and dispatch maps. */
export function enrichLiveThreadList<T extends { readonly items: readonly ThreadListItem[] }>(
  list: T,
  activeTurns: ReadonlyMap<
    string,
    { readonly approvals?: { listPending(threadId?: string): readonly PendingApprovalRecord[] } }
  >,
  dispatchApprovals: ReadonlyMap<
    string,
    ReadonlyMap<
      string,
      { readonly engine: { listPending(threadId?: string): readonly PendingApprovalRecord[] } }
    >
  >,
  questions: { listPending(threadId: string): readonly PendingQuestionSummary[] },
): T {
  const items = enrichThreadListItems(list.items, {
    pendingApprovalsFor: (tid) => [
      ...(activeTurns.get(tid)?.approvals?.listPending(tid) ?? []),
      ...[...(dispatchApprovals.get(tid)?.values() ?? [])].flatMap((e) =>
        e.engine.listPending(tid),
      ),
    ],
    pendingQuestionsFor: (tid) => questions.listPending(tid),
  });
  return { ...list, items };
}

/** A question's gate id. A block can be named after a provider's tool call id, which may not fit one: then its hash. */
export function questionGateId(blockId: string): string {
  const id = `question:${blockId}`;
  if (/^[\w.:+-]{1,64}$/.test(id)) return id;
  return `question:${createHash('sha256').update(blockId).digest('hex').slice(0, 40)}`;
}

/** Pending questions as the gate ids the AHP frames use. */
export const questionGateIds = (questions: readonly { readonly blockId: string }[]): string[] =>
  questions.map(({ blockId }) => questionGateId(blockId));
