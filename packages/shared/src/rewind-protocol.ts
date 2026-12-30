import { z } from 'zod';
import {
  durableEnvelope,
  nonWhitespace,
  REFINE_MSG,
  safeNonnegative,
  threadId,
  turnId,
  utf8Bytes,
} from './durable-primitives';
import { rewindScopeSchema } from './extensions';
import { messagePartDescriptorSchema } from './message-parts';
import { USER_TURN_PROMPT_MAX_BYTES } from './shell';
import { hasWorktreeRelativeShape } from './worktree-path';

/**
 * @primitive REWIND_FILE_LIST_CAP (shared durable v1 bound)
 * @invariants Max entries per file list in `turn.rewind.result`; the schema and the engine's reply
 * builder both use this constant, so a producer that caps to it always encodes.
 * @consumers `turnRewindResult` schema, `DurableChatService` (`turn.rewind` handler)
 */
export const REWIND_FILE_LIST_CAP = 512;

/**
 * @primitive isRelativeWorktreePath (shared durable v1 predicate)
 * @invariants Exactly the `relativeWorktreePath` wire rules (1–1024 UTF-8 bytes, non-blank, no
 * NUL, no leading `/` or `\`, no drive prefix, no `..` segment); lets producers drop invalid paths before
 * encoding instead of failing a reply after a side effect already happened.
 * @consumers `DurableChatService` (`turn.rewind` handler), `packages/shared/test/protocol.test.ts`
 */
export function isRelativeWorktreePath(p: string): boolean {
  return relativeWorktreePath.safeParse(p).success;
}

/** Worktree-relative path only; rejects NUL, leading `/` / `\`, drive prefixes (`C:`), and `..` segments. */
export const relativeWorktreePath = utf8Bytes(1, 1024).refine(hasWorktreeRelativeShape, REFINE_MSG);

/**
 * @primitive Rewind durable frames (`turn.rewind`, `turn.rewind.undo`, `turn.rewind.symbol` and their results)
 * @invariants Strict objects; ids are UUIDs; file lists are worktree-relative only and capped at `REWIND_FILE_LIST_CAP` with true totals in the
 * `*Count` fields; `scope` in the result reports what was restored (`'code'` or `'both'`).
 * @consumers `DurableChatService`, `src-tauri/src/protocol.rs`, `src-tauri/src/supervisor.rs`,
 * `engine-ipc.ts`, `chat-session.ts`, `packages/shared/test/protocol.test.ts`
 */
export const turnRewind = durableEnvelope(
  'turn.rewind',
  z.strictObject({
    threadId,
    turnId,
    /** `code` (default) restores files; `both` also takes the conversation from that turn back. */
    scope: rewindScopeSchema.optional(),
    /** With `both`: send the taken-back message along for the composer. Default `true`. */
    restorePromptToComposer: z.boolean().optional(),
  }),
);

const rewindOutcomeSchema = z.enum(['completed', 'partial', 'refused', 'reset', 'reset_failed']);
const rewindRefusalReasonSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
/** Files left as they are because no snapshot holds them (too large, ignored). */
const rewindKeptFields = {
  keptFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP).optional(),
  keptCount: safeNonnegative.optional(),
};

export const turnRewindResult = durableEnvelope(
  'turn.rewind.result',
  z.strictObject({
    threadId,
    turnId,
    rewound: z.boolean(),
    /**
     * Optional outcome: `completed` (everything restored), `partial` (some paths restored, others
     * skipped; retry resumes), `refused` (refused before any write, see `refusalReason`), `reset`
     * (an interrupted attempt was cleared without writing; files may be partly restored, so run a
     * fresh rewind) or `reset_failed` (clearing that attempt failed; nothing changed).
     */
    outcome: rewindOutcomeSchema.optional(),
    /** Engine reason code when the rewind was refused before any write (`outcome: 'refused'`). */
    refusalReason: rewindRefusalReasonSchema.optional(),
    restoredFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    removedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    skippedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    /**
     * True totals. The lists above are capped at `REWIND_FILE_LIST_CAP` entries each so a large
     * rewind (files already rewritten on disk) still encodes; `truncated` flags a capped list.
     */
    restoredCount: safeNonnegative,
    removedCount: safeNonnegative,
    skippedCount: safeNonnegative,
    truncated: z.boolean(),
    ...rewindKeptFields,
    scope: rewindScopeSchema,
    turnsIncluded: safeNonnegative,
    /** Set when `turn.rewind.undo` can take this rewind back, until a turn starts in its folder. */
    undoId: z.uuid().optional(),
    /** The message the rewind took back, with its attachments (never their bytes). */
    restoredPrompt: z
      .strictObject({
        prompt: utf8Bytes(0, USER_TURN_PROMPT_MAX_BYTES),
        parts: z.array(messagePartDescriptorSchema).max(128),
      })
      .optional(),
  }),
);

/** Takes the newest rewind of a thread back: files as they were before it, hidden turns shown. */
export const turnRewindUndo = durableEnvelope('turn.rewind.undo', z.strictObject({ threadId }));

export const turnRewindUndoResult = durableEnvelope(
  'turn.rewind.undo.result',
  z.strictObject({
    threadId,
    /** The turn the undone rewind had gone back to; `null` when there was nothing to undo. */
    targetTurnId: turnId.nullable(),
    undone: z.boolean(),
    outcome: rewindOutcomeSchema,
    refusalReason: rewindRefusalReasonSchema.optional(),
    restoredFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    removedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    skippedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    restoredCount: safeNonnegative,
    removedCount: safeNonnegative,
    skippedCount: safeNonnegative,
    truncated: z.boolean(),
    ...rewindKeptFields,
    scope: rewindScopeSchema,
  }),
);

const symbolRewindFailureSchema = z.enum([
  'no_checkpoint',
  'invalid_path',
  'file_missing',
  'file_changed',
  'unsupported_span',
  'symbol_not_in_checkpoint',
  'symbol_not_found',
  'symbol_ambiguous',
  'worktree_mismatch',
]);

export const turnRewindSymbol = durableEnvelope(
  'turn.rewind.symbol',
  z.strictObject({
    threadId,
    turnId,
    filePath: relativeWorktreePath,
    symbolName: utf8Bytes(1, 256).refine(nonWhitespace, REFINE_MSG),
    kind: utf8Bytes(1, 64).refine(nonWhitespace, REFINE_MSG).optional(),
    /**
     * Absolute worktree the caller's diff was read from (1–4096 chars). It must identify the
     * checkpoint's root or a directory inside it, else the engine replies
     * `reason: 'worktree_mismatch'` before any write. Validation uses the root stored with the
     * checkpoint, not the thread's current binding, so the current root of a thread rebound since
     * the checkpoint was taken may get `worktree_mismatch`.
     */
    worktreePath: z.string().min(1).max(4096).refine(nonWhitespace, REFINE_MSG).optional(),
  }),
);

export const turnRewindSymbolResult = durableEnvelope(
  'turn.rewind.symbol.result',
  z.strictObject({
    threadId,
    turnId,
    filePath: relativeWorktreePath,
    symbolName: utf8Bytes(1, 256).refine(nonWhitespace, REFINE_MSG),
    reverted: z.boolean(),
    startLine: safeNonnegative.optional(),
    endLine: safeNonnegative.optional(),
    unchanged: z.boolean().optional(),
    reason: symbolRewindFailureSchema.optional(),
  }),
);

/** Max turn ids in `checkpoint.list.result` (newest kept when a thread has more). */
export const CHECKPOINT_TURN_LIST_CAP = 512;

/**
 * @primitive `checkpoint.list` -> `checkpoint.list.result` (durable v1 frames)
 * @invariants Lists the turn ids of `threadId` that have at least one captured pre-edit file
 * (so a rewind would restore something); UUIDs only, capped at `CHECKPOINT_TURN_LIST_CAP`, no
 * paths or file contents. Empty when the thread has no bound worktree.
 * @consumers `DurableChatService`, `src-tauri/src/protocol.rs`, `engine-ipc.ts`, `chat-session.ts`
 * (`checkpointTurnIds` → `<Timeline />` Rewind gate), `packages/shared/test/protocol.test.ts`
 */
export const checkpointList = durableEnvelope('checkpoint.list', z.strictObject({ threadId }));

export const checkpointListResult = durableEnvelope(
  'checkpoint.list.result',
  z.strictObject({
    threadId,
    turnIds: z.array(turnId).max(CHECKPOINT_TURN_LIST_CAP),
    /** The newest rewind of the thread while it can still be undone. */
    undo: z.strictObject({ undoId: z.uuid(), turnId, scope: rewindScopeSchema }).optional(),
  }),
);
