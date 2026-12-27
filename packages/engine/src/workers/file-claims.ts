import { posix } from 'node:path';
import { canonicalWorktreeKey } from '../git/worktree-key';
import { startLeaseHeartbeat } from './lease-heartbeat';
import { type AcquireLeaseInput, LEASE_TTL_MS, type WorkerLeasePort } from './lease-manager';
import { normalizeLeaseScope } from './lease-scope';

/** Another worker already holds `filePath`, a folder around or below it, or the whole worktree. */
export class SubagentFileClaimConflictError extends Error {
  readonly code = 'file_claim_conflict' as const;
  readonly filePath: string;
  readonly conflictingRunId: string;

  constructor(filePath: string, conflictingRunId: string) {
    super(`File "${filePath}" is already claimed by active subagent run "${conflictingRunId}"`);
    this.name = 'SubagentFileClaimConflictError';
    this.filePath = filePath;
    this.conflictingRunId = conflictingRunId;
  }
}

/** A claim path that is absolute, escapes the worktree, or names no file. */
export class SubagentClaimPathError extends Error {
  readonly code = 'invalid_claim_path' as const;
  readonly filePath: string;

  constructor(filePath: string) {
    super(`Invalid subagent file claim path: ${filePath}`);
    this.name = 'SubagentClaimPathError';
    this.filePath = filePath;
  }
}

/**
 * Cleans a worktree-relative claim path: `\\` -> `/`, with `.`, `..` and `//` resolved. Absolute paths
 * and paths that leave the worktree throw {@link SubagentClaimPathError}. Case is left alone;
 * `normalizeLeaseScope` folds it where the file system does.
 */
export function normalizeClaimPath(filePath: string): string {
  const slashed = filePath.trim().replaceAll('\\', '/');
  if (!slashed || slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) {
    throw new SubagentClaimPathError(filePath);
  }
  const normalized = posix.normalize(slashed).replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new SubagentClaimPathError(filePath);
  }
  return normalized;
}

export interface FileClaims {
  /**
   * Renews now and answers whether the files are still ours; `false` too when the database cannot
   * tell. Ask right before writing to the worktree. A loss found here does not call `onLost`.
   */
  stillHeld(): Promise<boolean>;
  release(): Promise<void>;
}

/**
 * Leases a worker's files in a worktree and keeps them until released.
 * @primitive claimWorktreeFiles
 * @invariants
 * - All files or none. A conflict throws `SubagentFileClaimConflictError`, a bad path
 *   `SubagentClaimPathError`.
 * - The scope is the file itself, so workers of different chats on one worktree conflict too.
 * - A lease that lapsed (the PC slept, say) is taken again when its files are still free. If another
 *   worker has them, the claims are lost for good: the heartbeat calls `onLost` once.
 * - Nothing is taken again after `release()`, which rejects only when the database call fails.
 * @consumers `SubagentOrchestrator`, `packages/engine/test/worker-file-claims.test.ts`
 */
export async function claimWorktreeFiles(
  leases: WorkerLeasePort,
  input: {
    readonly workerId: string;
    readonly worktreeRoot: string;
    readonly filePaths: readonly string[];
    readonly ttlMs?: number;
    readonly onLost?: () => void;
  },
): Promise<FileClaims> {
  const { workerId, ttlMs = LEASE_TTL_MS } = input;
  // Resolves junctions, so every way to open one project leads to the same files.
  // A root keeps its slash (`c:/`), since a bare `c:` is no absolute path.
  const worktreeRoot = canonicalWorktreeKey(input.worktreeRoot).replace(/^[a-z]:$/, '$&/');
  const parentScopeKey = normalizeLeaseScope('worktree', worktreeRoot);
  const pathByScope = new Map(
    input.filePaths.map((raw) => {
      const path = normalizeClaimPath(raw);
      return [normalizeLeaseScope('file', `${worktreeRoot.replace(/\/$/, '')}/${path}`), path];
    }),
  );
  const requests: AcquireLeaseInput[] = [...pathByScope.keys()].map((scopeKey) => ({
    scopeKey,
    parentScopeKey,
    workerId,
    ownerKind: 'local',
    ttlMs,
  }));

  const first = await leases.acquireAll(requests);
  if (!first.ok) {
    throw new SubagentFileClaimConflictError(
      pathByScope.get(first.requestedScope) ?? first.requestedScope,
      first.holderWorkerId,
    );
  }
  let held = first.grants;
  let isOver = false;

  const renew = async (): Promise<boolean> => {
    if (isOver) return false;
    const renewed = await leases.renewAll(workerId, held, ttlMs);
    if (isOver) return false;
    if (renewed.ok) return true;
    if (renewed.reason !== 'stolen') {
      const again = await leases.acquireAll(requests);
      if (isOver) return false;
      if (again.ok) {
        held = again.grants;
        return true;
      }
    }
    isOver = true;
    return false;
  };
  const heartbeat = startLeaseHeartbeat<'lost'>({
    intervalMs: ttlMs / 3,
    renew: async () => ((await renew()) ? null : 'lost'),
    onLost: () => input.onLost?.(),
  });

  return {
    async stillHeld() {
      const isHeld = await renew().catch(() => false);
      if (!isHeld) heartbeat.stop();
      return isHeld;
    },
    async release() {
      isOver = true;
      heartbeat.stop();
      await leases.releaseAllForWorker(workerId);
    },
  };
}
