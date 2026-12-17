import type { Accessor } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

/** Where a new session's first turn runs: the project folder itself, or a new worktree. */
export type DraftTargetMode = 'local' | 'worktree';

/** The branch and checkout choice for the open new-session draft (its project lives in the chat session). */
export interface DraftTargetSnapshot {
  /** A branch picked under the composer; null keeps the project's current branch. */
  readonly branch: string | null;
  readonly mode: DraftTargetMode;
}

/**
 * Controller for the new-session draft's branch and Local / New worktree choice. Owned by the shell
 * (an imperative store: `createSyncedSignal`), read by the draft row under the composer, the
 * Inspector, and the hook that binds a draft's first thread to its checkout.
 */
export interface DraftTarget {
  readonly branch: Accessor<string | null>;
  readonly mode: Accessor<DraftTargetMode>;
  readonly setBranch: (branch: string | null) => void;
  readonly setMode: (mode: DraftTargetMode) => void;
  /** Back to the project's current branch, in the project folder (a new draft, or a new project). */
  readonly reset: () => void;
  readonly snapshot: () => DraftTargetSnapshot;
}

export function createDraftTarget(): DraftTarget {
  const [branch, setBranch] = createSyncedSignal<string | null>(null);
  const [mode, setMode] = createSyncedSignal<DraftTargetMode>('local');
  return {
    branch,
    mode,
    setBranch: (next) => setBranch(next),
    setMode: (next) => setMode(next),
    reset: () => {
      setBranch(null);
      setMode('local');
    },
    snapshot: () => ({ branch: branch(), mode: mode() }),
  };
}
