import {
  isRelativeWorktreePath,
  type Message,
  type MessagePartDescriptor,
  PROTOCOL_VERSION,
  REWIND_FILE_LIST_CAP,
  type RewindScope,
} from '@usagii/shared';
import type { RewindTurnResult } from '../../checkpoints/turn-checkpoint-store';

/** What a rewind of a thread did, across both checkpoint stores. */
export interface ThreadRewindResult extends RewindTurnResult {
  readonly scope: RewindScope;
  readonly turnsIncluded: number;
  /** Names the finished rewind for its undo; absent when nothing can be undone. */
  readonly undoId?: string;
  /** Files that exist now, were not in the snapshot and so were left alone, with the reason. */
  readonly keptFiles?: Readonly<Record<string, string>>;
}

/** The message a conversation rewind took back, for the composer. */
export interface RestoredPrompt {
  readonly prompt: string;
  readonly parts: readonly MessagePartDescriptor[];
}

/** A rewind refused before either store wrote anything. */
export function refusedRewind(
  reason: string,
  scope: RewindScope,
  files: { readonly skippedFiles?: readonly string[] } = {},
): ThreadRewindResult {
  return {
    rewound: false,
    restoredFiles: [],
    removedFiles: [],
    skippedFiles: [...(files.skippedFiles ?? [])],
    skippedReasons: { _: reason },
    attemptReason: reason,
    scope,
    turnsIncluded: 0,
  };
}

/** The file part both rewind replies share. */
function fileFields(result: ThreadRewindResult) {
  // Files are already rewritten at this point, so the reply must always encode: the store returns
  // worktree-relative paths, anything else is dropped (never rewritten into a misleading relative
  // path), and each list is capped while true counts travel alongside.
  const lists = {
    restored: result.restoredFiles,
    removed: result.removedFiles,
    skipped: result.skippedFiles ?? [],
    kept: Object.keys(result.keptFiles ?? {}).sort(),
  };
  const sent = (paths: readonly string[]): string[] =>
    paths.filter(isRelativeWorktreePath).slice(0, REWIND_FILE_LIST_CAP);
  const kept = sent(lists.kept);
  // The attempt-level reason, never the `_` key of `skippedReasons`: a file named `_` (e.g.
  // skipped as `now_a_directory` by a partial attempt) is a per-file skip, not a refusal.
  const refusal = result.attemptReason;
  const untouched = lists.restored.length === 0 && lists.removed.length === 0;
  const outcome =
    refusal === 'rewind_attempt_reset'
      ? ('reset' as const)
      : refusal === 'rewind_attempt_reset_failed'
        ? ('reset_failed' as const)
        : result.rewound
          ? ('completed' as const)
          : refusal !== undefined && untouched
            ? ('refused' as const)
            : ('partial' as const);
  const refusalReason =
    outcome === 'refused' && refusal && /^[a-z][a-z0-9_]{0,63}$/.test(refusal)
      ? refusal
      : undefined;
  return {
    outcome,
    ...(refusalReason ? { refusalReason } : {}),
    restoredFiles: sent(lists.restored),
    removedFiles: sent(lists.removed),
    skippedFiles: sent(lists.skipped),
    restoredCount: lists.restored.length,
    removedCount: lists.removed.length,
    skippedCount: lists.skipped.length,
    ...(kept.length > 0 ? { keptFiles: kept, keptCount: lists.kept.length } : {}),
    // Set when any list is capped or had a non-relative path dropped.
    truncated: Object.values(lists).some((paths) => sent(paths).length < paths.length),
  };
}

/**
 * @primitive rewindReply
 * @invariants Always encodes: lists hold only relative paths, capped at `REWIND_FILE_LIST_CAP`, with
 *   true totals beside them. `scope` reports what happened, not what was asked for.
 * @consumers `DurableChatService` (`turn.rewind`)
 */
export function rewindReply(
  id: string,
  at: { readonly threadId: string; readonly turnId: string },
  result: ThreadRewindResult,
  restoredPrompt?: RestoredPrompt,
): Message {
  return {
    v: PROTOCOL_VERSION,
    id,
    type: 'turn.rewind.result',
    payload: {
      ...at,
      rewound: result.rewound,
      ...fileFields(result),
      scope: result.scope,
      turnsIncluded: result.turnsIncluded,
      ...(result.undoId ? { undoId: result.undoId } : {}),
      ...(restoredPrompt
        ? { restoredPrompt: { prompt: restoredPrompt.prompt, parts: [...restoredPrompt.parts] } }
        : {}),
    },
  };
}

/** The reply to `turn.rewind.undo`; `targetTurnId` is the turn the undone rewind went back to. */
export function rewindUndoReply(
  id: string,
  threadId: string,
  targetTurnId: string | null,
  result: ThreadRewindResult,
): Message {
  return {
    v: PROTOCOL_VERSION,
    id,
    type: 'turn.rewind.undo.result',
    payload: {
      threadId,
      targetTurnId,
      undone: result.rewound,
      ...fileFields(result),
      scope: result.scope,
    },
  };
}
