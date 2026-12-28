import { z } from 'zod';

/**
 * @primitive ThreadReviewStatus & ThreadAttentionSummary
 * @invariants
 * - `ThreadReviewStatus` is the canonical sidebar status vocabulary shared across the engine,
 *   wire protocol, and UI session list.
 * - `ThreadAttentionSummary` carries a bounded plain-text preview of what blocks a session
 *   (`permission` approval or agent `question`) so the sidebar hover popover never reads raw
 *   engine internals or unbounded payloads.
 * @consumers `packages/shared/src/turn-protocol.ts`, `packages/engine/src/turns/thread-status.ts`,
 *   `packages/ui/src/components/chat/ThreadSidebar.tsx`, `packages/ui/src/components/chat/sidebar/ThreadRow.tsx`
 */
export const threadReviewStatusSchema = z.enum([
  'idle',
  'running',
  'needs_input',
  'needs_review',
  'completed',
  'error',
]);
export type ThreadReviewStatus = z.infer<typeof threadReviewStatusSchema>;

/** Compact summary of the pending user action blocking a session (`needs_input`). */
export const threadAttentionSummarySchema = z.strictObject({
  kind: z.enum(['permission', 'question']),
  title: z.string().min(1).max(200),
  detail: z.string().max(320).optional(),
  count: z.int().positive().optional(),
});
export type ThreadAttentionSummary = z.infer<typeof threadAttentionSummarySchema>;

/** Compact diff addition/deletion summary attached to a thread row. */
export const threadDiffStatsSchema = z.strictObject({
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
});
export type ThreadDiffStats = z.infer<typeof threadDiffStatsSchema>;

/** The status fields of a `thread.list` item. */
export const threadStatusFields = {
  reviewStatus: threadReviewStatusSchema.optional(),
  attention: threadAttentionSummarySchema.optional(),
  /** When the last turn's outcome was recorded; pinning or archiving never moves it. */
  outcomeAt: z.int().nonnegative().optional(),
  diffStats: threadDiffStatsSchema.optional(),
};
