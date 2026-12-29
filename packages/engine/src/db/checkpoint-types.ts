import type { CheckpointKind } from '@usagii/shared';
import type { SkippedPath } from '../checkpoints/snapshot-capture';
import type { RewindStore } from './rewind-store';

/** One `turn_checkpoints` row (engine-local: carries the absolute `worktreeRoot`). */
export interface CheckpointRecord {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly kind: CheckpointKind;
  readonly gitRef: string | null;
  readonly treeOid: string | null;
  readonly headOid: string | null;
  readonly untrackedComplete: boolean;
  readonly createdAt: number;
  readonly rewoundAt: number | null;
  readonly rewoundByTurnId: string | null;
  readonly blobCount: number;
  readonly purpose: CheckpointPurpose;
  /** 1: a stash commit plus untracked blobs. 2: a commit whose tree holds every captured file. */
  readonly snapshotFormat: 1 | 2;
  /** Tree of what was staged at capture (format 2, outside a merge conflict). */
  readonly indexTreeOid: string | null;
}

/** `pre_rewind_undo`: the files as they were right before a rewind changed them (v48). */
export type CheckpointPurpose = 'pre_turn' | 'pre_rewind_undo';

export type CheckpointBlobSource = 'untracked' | 'touched';

/** Pre-edit bytes for one file; `existed: false` (no content) means the turn created the file. */
export interface CheckpointBlobInput {
  readonly relPath: string;
  readonly source: CheckpointBlobSource;
  readonly existed: boolean;
  readonly sha256: string | null;
  readonly content: Uint8Array | null;
}

export interface CheckpointBlobRecord extends CheckpointBlobInput {
  readonly byteLength: number | null;
  readonly capturedAt: number;
}

export interface InsertCheckpointInput {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly kind: CheckpointKind;
  readonly gitRef: string | null;
  readonly treeOid: string | null;
  readonly headOid: string | null;
  readonly untrackedComplete: boolean;
  readonly blobs: readonly CheckpointBlobInput[];
  /**
   * Paths that existed but were ignored at capture (`dir/` for an ignored directory), v33; omit or
   * `null` when no listing was recorded. Read back with `getCheckpointIgnoredPaths`.
   */
  readonly ignoredPaths?: readonly string[] | null;
  /** Default `pre_turn`. */
  readonly purpose?: CheckpointPurpose;
  /** Default 1. */
  readonly snapshotFormat?: 1 | 2;
  readonly indexTreeOid?: string | null;
  /** What existed at capture and was not stored (v48). */
  readonly skippedPaths?: readonly SkippedPath[];
}

/** Durable state of a started, not-yet-completed rewind of one target checkpoint (v31, v32). */
export interface RewindProgressRecord {
  readonly checkpointId: string;
  /** Checkpoint ids (target + later same-worktree, not-yet-rewound) the first attempt covered. */
  readonly downstreamCheckpointIds: readonly string[];
  /** The turn the attempt rewinds to (v32); `null` for attempts opened before v32. */
  readonly targetTurnId: string | null;
  readonly treeRestored: boolean;
  /** The Git tree restore started and its outcome was never recorded (v32). */
  readonly treePending: boolean;
  /** Paths whose blob restore/removal finished, sorted. */
  readonly completedPaths: readonly string[];
  /** Paths whose blob restore started and whose outcome was never recorded, sorted (v32). */
  readonly pendingPaths: readonly string[];
  /**
   * Legacy-store paths a mixed rewind already restored, sorted, in the shadow checkpoint root's
   * coordinates (so a thread rebound to another folder never matches them).
   */
  readonly legacyCompletedPaths: readonly string[];
  /** Legacy paths (shadow coordinates) whose restore started and was never recorded (v33). */
  readonly legacyPendingPaths: readonly string[];
  readonly startedAt: number;
}

/** Synchronous SQLite store for `turn_checkpoints` / `checkpoint_file_blobs` (runs in the worker). */
export interface CheckpointStore extends RewindStore {
  getCheckpoint(input: {
    readonly threadId: string;
    readonly turnId: string;
  }): CheckpointRecord | null;
  /** Inserts the checkpoint and its blobs atomically; an existing `(threadId, turnId)` wins. */
  insertCheckpoint(input: InsertCheckpointInput): {
    readonly record: CheckpointRecord;
    readonly created: boolean;
  };
  /** Adds blobs (first touch per `relPath` wins); returns how many were new. */
  putBlobs(input: {
    readonly checkpointId: string;
    readonly blobs: readonly CheckpointBlobInput[];
  }): number;
  hasBlob(input: { readonly checkpointId: string; readonly relPath: string }): boolean;
  /**
   * The capture-time ignored-and-present listing of `checkpointId` (v33), sorted; `null` when none
   * was recorded or the checkpoint does not exist.
   */
  getCheckpointIgnoredPaths(input: { readonly checkpointId: string }): string[] | null;
  /** What existed at capture and was not stored (v48), `[]` when nothing was skipped. */
  getCheckpointSkippedPaths(input: { readonly checkpointId: string }): SkippedPath[];
  /** One checkpoint of either purpose. */
  getCheckpointById(input: { readonly checkpointId: string }): CheckpointRecord | null;
  listBlobs(input: { readonly checkpointId: string }): CheckpointBlobRecord[];
  /** `pre_turn` checkpoints, oldest first. */
  listCheckpoints(input: { readonly threadId: string }): CheckpointRecord[];
  markRewound(input: {
    readonly checkpointIds: readonly string[];
    readonly rewoundByTurnId: string;
  }): number;
  /** The persisted partial-rewind state of `checkpointId`, or `null` when no attempt is open. */
  getRewindProgress(input: { readonly checkpointId: string }): RewindProgressRecord | null;
  /**
   * Opens a rewind attempt (before its first write). An existing attempt wins and is returned
   * unchanged, so the recorded downstream set and target turn are always the first attempt's.
   */
  beginRewindAttempt(input: {
    readonly checkpointId: string;
    readonly downstreamCheckpointIds: readonly string[];
    readonly targetTurnId?: string;
  }): RewindProgressRecord;
  /**
   * Marks the open attempt's Git tree restore as started (`pending: true`, before checkout) or as
   * not performed after all (`pending: false`, nothing was written).
   */
  markRewindTreePending(input: {
    readonly checkpointId: string;
    readonly pending: boolean;
  }): number;
  /** Records that the Git tree restore of the open attempt finished (clears `treePending`). */
  markRewindTreeRestored(input: { readonly checkpointId: string }): number;
  /**
   * `pending: true` records blob paths of the open attempt as started (before the filesystem is
   * touched; a finished path stays finished); `pending: false` drops pending marks of paths whose
   * restore was skipped without writing. Returns how many rows changed.
   */
  markRewindPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
    readonly pending: boolean;
  }): number;
  /** Records finished blob paths of the open attempt; returns how many were new or were pending. */
  markRewindPathsCompleted(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Write-ahead: legacy paths of the open attempt about to be restored (never downgrades done). */
  markRewindLegacyPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Drops pending legacy steps whose restore was skipped without touching the file. */
  clearRewindLegacyPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Records legacy-store paths of the open attempt a mixed rewind restored; returns new rows. */
  markRewindLegacyPathsCompleted(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Drops the attempt and its path progress; returns 1 when an attempt existed. */
  clearRewindProgress(input: { readonly checkpointId: string }): number;
  /** Deletes the checkpoint row, its blobs and any rewind progress; `true` when a row existed. */
  deleteCheckpoint(input: { readonly checkpointId: string }): boolean;
  /** Write-ahead record of a checkpoint ref about to be pinned or deleted (replaces by ref). */
  recordRefIntent(input: CheckpointRefIntent): void;
  /** All recorded ref intents, oldest first. */
  listRefIntents(): CheckpointRefIntent[];
  /** Drops the intent for `gitRef`; returns the number of rows removed. */
  deleteRefIntent(input: { readonly gitRef: string }): number;
  /** Unfinished rewind attempts joined with their owning checkpoint's thread and worktree root. */
  listOpenRewindAttempts(): OpenRewindAttempt[];
}

/** An unfinished rewind attempt persisted in `checkpoint_rewind_attempts`. */
export interface OpenRewindAttempt {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly worktreeRoot: string;
  readonly targetTurnId: string | null;
  readonly startedAt: number;
}

/** A `refs/usagii-checkpoints/…` ref the engine is pinning or deleting (v33 `checkpoint_ref_intents`). */
export interface CheckpointRefIntent {
  readonly gitRef: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly treeOid: string;
}

/** Promise view of {@link CheckpointStore}, used by `CheckpointManager`. */
export type AsyncCheckpointStore = {
  [K in keyof CheckpointStore]: (
    ...args: Parameters<CheckpointStore[K]>
  ) => Promise<ReturnType<CheckpointStore[K]>>;
};
