import type { ThreadListItem } from '@usagii/shared';
import { lastReplyField } from '../threads/reply-preview';

/** Raw SQLite row returned by `ThreadOpsStore.listThreads`. */
export interface ThreadListRow {
  readonly thread_id: string;
  readonly title: string;
  readonly archived_at: number | null;
  readonly pinned_rank: number | null;
  readonly updated_at: number;
  readonly created_seq: number;
  readonly active_turn_id: string | null;
  readonly last_turn_status: 'open' | 'completed' | 'stopped' | null;
  readonly last_turn_needs_review: number | null;
  readonly outcome_at: number | null;
  readonly subagent_count: number;
  readonly last_reply: string | null;
  readonly automated: number;
}

/** Maps a SQLite `listThreads` row into a `ThreadListItem` with its persisted `reviewStatus`. */
export function mapThreadListRow(r: ThreadListRow): ThreadListItem {
  const reviewStatus =
    r.active_turn_id !== null
      ? ('running' as const)
      : r.last_turn_needs_review === 1
        ? ('error' as const)
        : r.last_turn_status === 'completed'
          ? ('completed' as const)
          : ('idle' as const);
  return {
    threadId: r.thread_id,
    title: r.title,
    archived: r.archived_at !== null,
    pinned: r.pinned_rank !== null,
    updatedAt: r.updated_at,
    createdSeq: r.created_seq,
    activeTurnId: r.active_turn_id,
    ...(reviewStatus !== 'idle' ? { reviewStatus } : {}),
    ...(r.active_turn_id === null && r.outcome_at !== null ? { outcomeAt: r.outcome_at } : {}),
    ...(r.subagent_count > 0 ? { subagentCount: r.subagent_count } : {}),
    ...lastReplyField(r.last_reply),
    ...(r.automated ? { automated: true as const } : {}),
  };
}
