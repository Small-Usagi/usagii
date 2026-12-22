import { z } from 'zod';

/**
 * @primitive Daily-driver polish contracts (`ThreadTitleSourceSchema`,
 * `ClipboardSafeReadResultSchema`, `ClipboardErrorCandidateSchema`, `SessionRecapSchema`,
 * `ChecklistSyncProposalSchema`)
 * @invariants
 * - Everything here is computed locally with zero LLM calls; no schema carries prompt-prefix text.
 * - `title_source` only moves forward (`canReplaceThreadTitle`): `'user'` is permanently locked and
 *   nothing automatic ever replaces it.
 * - `ClipboardErrorCandidate.content` is already secret-masked. Raw clipboard text is only ever
 *   sent to the engine for inspection and is never persisted.
 * - A `ChecklistSyncProposal` is a suggestion: it never implies a checklist write happened.
 * @consumers `packages/shared/src/turn-protocol.ts`, engine `auto-titler.ts`,
 *   `clipboard-error-detector.ts`, `session-recap.ts`, `checklist-diff-sync.ts`, UI
 *   `<ClipboardErrorChip />`, `<WhereYouLeftOffBanner />`, `<ChecklistSyncCard />`
 */

export const ThreadTitleSourceSchema = z.enum([
  'default',
  'auto_draft',
  'auto_refined',
  'acp_native',
  'user',
]);
export type ThreadTitleSource = z.infer<typeof ThreadTitleSourceSchema>;

/**
 * True when a title from `next` may replace one from `current`. A person may always rename; an
 * agent may update anything a person did not name; each automatic phase only follows the one
 * right before it, so a late or repeated phase never moves a title backwards.
 */
export function canReplaceThreadTitle(
  current: ThreadTitleSource,
  next: ThreadTitleSource,
): boolean {
  if (next === 'user') return true;
  if (current === 'user') return false;
  if (next === 'acp_native') return true;
  if (next === 'auto_refined') return current === 'auto_draft';
  if (next === 'auto_draft') return current === 'default';
  return false;
}

/** Longest automatic title, in graphemes. */
export const THREAD_TITLE_MAX_GRAPHEMES = 48;

/** Hard ceiling on clipboard text the Rust guard returns and the engine inspects (UTF-8 bytes). */
export const CLIPBOARD_MAX_BYTES = 64 * 1024;

/** Reply of the Tauri `clipboard_read_safe` command. */
export const ClipboardSafeReadResultSchema = z.object({
  changed: z.boolean(),
  sequence: z.int().nonnegative(),
  skippedPrivate: z.boolean().optional(),
  tooLarge: z.boolean().optional(),
  text: z.string().optional(),
});
export type ClipboardSafeReadResult = z.infer<typeof ClipboardSafeReadResultSchema>;

export const ClipboardErrorKindSchema = z.enum([
  'js_stack',
  'rust',
  'python_traceback',
  'ts_diagnostic',
  'git_diff',
]);
export type ClipboardErrorKind = z.infer<typeof ClipboardErrorKindSchema>;

export const ClipboardErrorCandidateSchema = z.strictObject({
  hash: z.string().regex(/^[0-9a-f]{1,16}$/),
  kind: ClipboardErrorKindSchema,
  /** Short name shown on the chip, e.g. `TypeError`, `E0308`, `git diff`. */
  errorName: z.string().min(1).max(64),
  /** `file.ts:42`, or `null` when no frame resolved to a workspace file. */
  location: z.string().max(256).nullable(),
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(1024), line: z.int().positive() }))
    .max(5),
  tokenCount: z.int().nonnegative(),
  maskedSecretCount: z.int().nonnegative(),
  /** Masked excerpt plus file slices, ready for the user turn envelope. */
  content: z.string().max(65_536),
});
export type ClipboardErrorCandidate = z.infer<typeof ClipboardErrorCandidateSchema>;

export const SessionRecapSchema = z.strictObject({
  threadId: z.string().min(1).max(64),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  reason: z.enum(['idle', 'dirty_worktree']),
  lastTurnAt: z.int().nonnegative(),
  lastTurnStatus: z.enum(['completed', 'stopped', 'needs_review']),
  /** What the person last asked for, on one line. */
  lastActivity: z.string().min(1).max(280),
  workingTree: z.strictObject({
    /** `null` when Git could not answer in time. */
    branch: z.string().max(256).nullable(),
    changedFiles: z.int().nonnegative(),
    samplePaths: z.array(z.string().max(1024)).max(3),
    available: z.boolean(),
  }),
  /** The next unchecked step, or `null` when nothing is pending. */
  nextStep: z.string().max(280).nullable(),
});
export type SessionRecap = z.infer<typeof SessionRecapSchema>;

export const ChecklistSyncStatusSchema = z.enum([
  'likely_completed',
  'touched_needs_review',
  'still_pending',
]);
export type ChecklistSyncStatus = z.infer<typeof ChecklistSyncStatusSchema>;

export const ChecklistVerificationSchema = z.enum(['passed', 'failed', 'none']);
export type ChecklistVerification = z.infer<typeof ChecklistVerificationSchema>;

export const ChecklistSyncProposalSchema = z.strictObject({
  threadId: z.string().min(1).max(64),
  /** Turn that owns the checklist; `null` when the thread has none. */
  turnId: z.string().min(1).max(64).nullable(),
  verification: ChecklistVerificationSchema,
  items: z
    .array(
      z.strictObject({
        itemId: z.string().min(1).max(64),
        label: z.string().min(1).max(256),
        revision: z.int().nonnegative(),
        status: ChecklistSyncStatusSchema,
        evidence: z.array(z.string().max(256)).max(4),
      }),
    )
    .max(128),
  /** Touched files no checklist item accounts for (`untracked_change`). */
  untrackedChanges: z.array(z.string().max(1024)).max(32),
  docDriftHints: z.array(z.string().max(1024)).max(16),
});
export type ChecklistSyncProposal = z.infer<typeof ChecklistSyncProposalSchema>;
