import type { Database } from 'bun:sqlite';
import { type LeaseHeartbeat, startLeaseHeartbeat } from './lease-heartbeat';

export const LEASE_TTL_MS = 30_000;
export const LEASE_REAP_INTERVAL_MS = 15_000;
/** Issued leases remembered to tell `stolen` from `not_found`; the oldest are forgotten first. */
const MAX_REMEMBERED_LEASES = 1024;

export interface AcquireLeaseInput {
  /** Key from `normalizeLeaseScope`. */
  readonly scopeKey: string;
  /** The `worktree:` key of a `file:` scope, so file and whole-worktree leases exclude each other. */
  readonly parentScopeKey?: string;
  /** subagentId, turnId, automationRunId or remote clientId. */
  readonly workerId: string;
  readonly ownerKind: 'local' | 'remote';
  readonly ttlMs?: number;
}

export interface LeaseGrant {
  readonly ok: true;
  readonly leaseId: string;
  readonly fencingToken: number;
  readonly expiresAt: number;
  /** The worker already held this scope and only its TTL was extended. */
  readonly renewed: boolean;
}

export interface LeaseConflict {
  readonly ok: false;
  readonly holderWorkerId: string;
  readonly expiresAt: number;
  /** The held scope that blocks the request; may be a parent, child or overlapping path. */
  readonly conflictScope: string;
  readonly requestedScope: string;
}

export type AcquireLeasesResult =
  | { readonly ok: true; readonly grants: readonly LeaseGrant[] }
  | LeaseConflict;

export type LeaseLostReason = 'expired' | 'stolen' | 'not_found';

export type RenewLeaseResult =
  | { readonly ok: true; readonly expiresAt: number }
  | { readonly ok: false; readonly reason: LeaseLostReason };

export interface WorkerLease {
  readonly leaseId: string;
  readonly scopeKey: string;
  readonly parentScopeKey: string | null;
  readonly workerId: string;
  readonly ownerKind: 'local' | 'remote';
  readonly fencingToken: number;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

/** What a lease holder needs; the manager itself, or a client to the one in the SQLite worker. */
export interface WorkerLeasePort {
  acquireAll(
    inputs: readonly AcquireLeaseInput[],
  ): AcquireLeasesResult | Promise<AcquireLeasesResult>;
  renewAll(
    workerId: string,
    grants: readonly LeaseGrant[],
    ttlMs?: number,
  ): RenewLeaseResult | Promise<RenewLeaseResult>;
  releaseAllForWorker(workerId: string): number | Promise<number>;
}

const LEASE_COLUMNS = `lease_id AS leaseId, scope_key AS scopeKey, parent_scope_key AS parentScopeKey,
  worker_id AS workerId, owner_kind AS ownerKind, fencing_token AS fencingToken,
  acquired_at AS acquiredAt, expires_at AS expiresAt`;

/** Rolls back an `acquireAll` whose later request conflicts. */
class ConflictRollback extends Error {
  constructor(readonly conflict: LeaseConflict) {
    super('lease conflict');
  }
}

/** Rolls back a `renewAll` in which a lease was lost. */
class RenewRollback extends Error {
  constructor(readonly reason: LeaseLostReason) {
    super('lease lost');
  }
}

/**
 * @primitive WorkerLeaseManager
 * @invariants
 * - A scope has at most one live lease, enforced by `worker_leases.scope_key` and one
 *   `BEGIN IMMEDIATE` transaction per acquire. Every lease is `exclusive`; `shared` is reserved.
 * - A `worktree:` lease excludes other workers' leases whose parent is that worktree, and the
 *   reverse. `file:` leases also exclude other workers' leases on a folder above or below the path.
 * - Fencing tokens only grow, across releases and engine restarts, so a stalled worker's old token
 *   never verifies again once its lease lapsed.
 * - `expires_at >= now` means live. Expired rows never block anyone, reaped or not.
 * - Local leases belong to one engine boot: `reapStaleBootLeases` drops those of other boots at
 *   startup, while remote leases only end by release or TTL.
 * - Synchronous: it runs on the thread that owns the database (the SQLite worker in production).
 *   Never wait for a release before killing a process; release in `finally`.
 * - `release`, `releaseAllForWorker` and `dispose` never throw: what they miss, the TTL ends.
 * @consumers `sqlite-worker.ts` (boot reap, reaper, shutdown, `createLeaseOps`),
 *   `claimWorktreeFiles` (as `WorkerLeasePort`),
 *   `packages/engine/test/worker-lease-manager.test.ts`
 */
export class WorkerLeaseManager implements WorkerLeasePort {
  readonly hostBootId: string;
  private readonly now: () => number;
  private readonly issued = new Map<string, AcquireLeaseInput>();
  private readonly heartbeats = new Set<LeaseHeartbeat>();
  private reaper: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly db: Database,
    options: { readonly hostBootId?: string; readonly now?: () => number } = {},
  ) {
    this.hostBootId = options.hostBootId ?? crypto.randomUUID();
    this.now = options.now ?? Date.now;
  }

  /** Drops local leases left by a crashed engine. Call once at startup; returns how many. */
  reapStaleBootLeases(): number {
    return this.db
      .query("DELETE FROM worker_leases WHERE owner_kind = 'local' AND host_boot_id <> ?1")
      .run(this.hostBootId).changes;
  }

  /** Takes a scope, or extends it when `workerId` already holds it. */
  acquire(input: AcquireLeaseInput): LeaseGrant | LeaseConflict {
    const result = this.acquireAll([input]);
    if (!result.ok) return result;
    const [grant] = result.grants;
    if (!grant) throw new Error('lease acquire returned no grant');
    return grant;
  }

  /** Takes every scope in one transaction, or none of them. Grants keep the order of `inputs`. */
  acquireAll(inputs: readonly AcquireLeaseInput[]): AcquireLeasesResult {
    try {
      const grants = this.db
        .transaction(() =>
          inputs.map((input) => {
            const result = this.acquireInTransaction(input);
            if (!result.ok) throw new ConflictRollback(result);
            return result;
          }),
        )
        .immediate();
      for (const [index, grant] of grants.entries()) {
        const input = inputs[index];
        if (input) this.remember(grant.leaseId, input);
      }
      return { ok: true, grants };
    } catch (error) {
      if (error instanceof ConflictRollback) return error.conflict;
      throw error;
    }
  }

  /** Extends a lease that is still live and still this worker's; never revives a lapsed one. */
  renew(
    leaseId: string,
    workerId: string,
    fencingToken: number,
    ttlMs: number = LEASE_TTL_MS,
  ): RenewLeaseResult {
    return this.renewAt(this.now(), leaseId, workerId, fencingToken, ttlMs);
  }

  private renewAt(
    now: number,
    leaseId: string,
    workerId: string,
    fencingToken: number,
    ttlMs: number,
  ): RenewLeaseResult {
    const expiresAt = now + ttlMs;
    const { changes } = this.db
      .query(
        `UPDATE worker_leases SET heartbeat_at = ?1, expires_at = ?2
         WHERE lease_id = ?3 AND worker_id = ?4 AND fencing_token = ?5 AND expires_at >= ?1`,
      )
      .run(now, expiresAt, leaseId, workerId, fencingToken);
    if (changes > 0) return { ok: true, expiresAt };
    return { ok: false, reason: this.lostReason(leaseId, workerId, now) };
  }

  /** Renews leases held together: all of them, or none. `stolen` outranks the other reasons. */
  renewAll(
    workerId: string,
    grants: readonly LeaseGrant[],
    ttlMs: number = LEASE_TTL_MS,
  ): RenewLeaseResult {
    const now = this.now();
    try {
      this.db
        .transaction(() => {
          let lost: LeaseLostReason | undefined;
          for (const { leaseId, fencingToken } of grants) {
            const result = this.renewAt(now, leaseId, workerId, fencingToken, ttlMs);
            if (!result.ok && (!lost || result.reason === 'stolen')) lost = result.reason;
          }
          if (lost) throw new RenewRollback(lost);
        })
        .immediate();
      return { ok: true, expiresAt: now + ttlMs };
    } catch (error) {
      if (error instanceof RenewRollback) return { ok: false, reason: error.reason };
      throw error;
    }
  }

  /** Whether this worker's token still guards the scope; check it right before a late write. */
  verifyFencingToken(scopeKey: string, workerId: string, fencingToken: number): boolean {
    return (
      this.db
        .query(
          `SELECT 1 FROM worker_leases
           WHERE scope_key = ?1 AND worker_id = ?2 AND fencing_token = ?3 AND expires_at >= ?4`,
        )
        .get(scopeKey, workerId, fencingToken, this.now()) !== null
    );
  }

  /** Frees one lease; `false` when it was not (or no longer) this worker's. */
  release(leaseId: string, workerId: string, fencingToken?: number): boolean {
    const changes = this.deleteQuietly(
      'lease_id = ?1 AND worker_id = ?2 AND (?3 IS NULL OR fencing_token = ?3)',
      [leaseId, workerId, fencingToken ?? null],
    );
    if (changes > 0) this.issued.delete(leaseId);
    return changes > 0;
  }

  /** Frees everything the worker holds; returns how many leases that was. */
  releaseAllForWorker(workerId: string): number {
    for (const [leaseId, input] of this.issued) {
      if (input.workerId === workerId) this.issued.delete(leaseId);
    }
    return this.deleteQuietly('worker_id = ?1', [workerId]);
  }

  /** The worker's live leases, oldest first. */
  listForWorker(workerId: string): WorkerLease[] {
    return this.db
      .query<WorkerLease, [string, number]>(
        `SELECT ${LEASE_COLUMNS} FROM worker_leases
         WHERE worker_id = ?1 AND expires_at >= ?2 ORDER BY fencing_token`,
      )
      .all(workerId, this.now());
  }

  /** Deletes expired leases and returns them for logging. */
  reapExpired(): WorkerLease[] {
    return this.db
      .query<WorkerLease, [number]>(
        `DELETE FROM worker_leases WHERE expires_at < ?1 RETURNING ${LEASE_COLUMNS}`,
      )
      .all(this.now());
  }

  /** Runs `reapExpired` in the background until `dispose`; never keeps the process alive. */
  startReaper(
    onEvicted?: (leases: readonly WorkerLease[]) => void,
    intervalMs: number = LEASE_REAP_INTERVAL_MS,
  ): void {
    clearInterval(this.reaper);
    this.reaper = setInterval(() => {
      try {
        const evicted = this.reapExpired();
        if (evicted.length > 0) onEvicted?.(evicted);
      } catch (error) {
        // Expired rows block nobody, so a busy database only delays this until the next run.
        console.warn(
          `[worker-leases] reap failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, intervalMs);
    this.reaper.unref();
  }

  /** Renews a lease in the background; `onLost` fires once if it lapsed or was taken. */
  startHeartbeat(
    lease: {
      readonly leaseId: string;
      readonly workerId: string;
      readonly fencingToken: number;
      readonly ttlMs?: number;
    },
    intervalMs: number = (lease.ttlMs ?? LEASE_TTL_MS) / 3,
    onLost?: (reason: LeaseLostReason) => void,
  ): LeaseHeartbeat {
    const beat = startLeaseHeartbeat<LeaseLostReason>({
      intervalMs,
      renew: () => {
        const result = this.renew(lease.leaseId, lease.workerId, lease.fencingToken, lease.ttlMs);
        return result.ok ? null : result.reason;
      },
      onLost: (reason) => {
        this.heartbeats.delete(handle);
        onLost?.(reason);
      },
    });
    const handle: LeaseHeartbeat = {
      stop: () => {
        beat.stop();
        this.heartbeats.delete(handle);
      },
    };
    this.heartbeats.add(handle);
    return handle;
  }

  /** Clean shutdown: stops the reaper and heartbeats, and frees this boot's local leases. */
  dispose(): void {
    clearInterval(this.reaper);
    this.reaper = undefined;
    this.issued.clear();
    for (const heartbeat of this.heartbeats) heartbeat.stop();
    this.heartbeats.clear();
    this.deleteQuietly("owner_kind = 'local' AND host_boot_id = ?1", [this.hostBootId]);
  }

  private deleteQuietly(where: string, params: (string | number | null)[]): number {
    try {
      return this.db.query(`DELETE FROM worker_leases WHERE ${where}`).run(...params).changes;
    } catch (error) {
      console.error(
        `[worker-leases] release failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 0;
    }
  }

  private acquireInTransaction(input: AcquireLeaseInput): LeaseGrant | LeaseConflict {
    const { scopeKey, workerId } = input;
    const parentScopeKey = input.parentScopeKey ?? null;
    const now = this.now();
    const expiresAt = now + (input.ttlMs ?? LEASE_TTL_MS);

    this.db
      .query('DELETE FROM worker_leases WHERE expires_at < ?1 AND scope_key IN (?2, ?3)')
      .run(now, scopeKey, parentScopeKey);

    const held = this.db
      .query<{ leaseId: string; fencingToken: number }, [number, number, string, string]>(
        `UPDATE worker_leases SET heartbeat_at = ?1, expires_at = ?2
         WHERE scope_key = ?3 AND worker_id = ?4
         RETURNING lease_id AS leaseId, fencing_token AS fencingToken`,
      )
      .get(now, expiresAt, scopeKey, workerId);
    if (held) return { ok: true, ...held, expiresAt, renewed: true };

    const conflict = this.findConflict(input, now);
    if (conflict) return conflict;

    const fence = this.db
      .query<{ token: number }, []>(
        'UPDATE worker_lease_fence SET last_token = last_token + 1 WHERE id = 1 RETURNING last_token AS token',
      )
      .get();
    if (!fence) throw new Error('worker_lease_fence has no counter row');
    const leaseId = crypto.randomUUID();
    this.db
      .query(
        `INSERT INTO worker_leases (lease_id, scope_key, parent_scope_key, worker_id, owner_kind,
           host_boot_id, mode, fencing_token, acquired_at, heartbeat_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'exclusive', ?7, ?8, ?8, ?9)`,
      )
      .run(
        leaseId,
        scopeKey,
        parentScopeKey,
        workerId,
        input.ownerKind,
        this.hostBootId,
        fence.token,
        now,
        expiresAt,
      );
    return { ok: true, leaseId, fencingToken: fence.token, expiresAt, renewed: false };
  }

  /** Another worker's live lease on the scope, its worktree, its children or an overlapping path. */
  private findConflict(
    input: Pick<AcquireLeaseInput, 'scopeKey' | 'parentScopeKey' | 'workerId'>,
    now: number,
  ): LeaseConflict | null {
    const row = this.db
      .query<
        { holderWorkerId: string; expiresAt: number; conflictScope: string },
        [number, string, string, string | null]
      >(
        `SELECT worker_id AS holderWorkerId, expires_at AS expiresAt, scope_key AS conflictScope
         FROM worker_leases
         WHERE expires_at >= ?1 AND worker_id <> ?2 AND (
           scope_key = ?3
           OR (scope_key = ?4 AND mode = 'exclusive')
           OR parent_scope_key = ?3
           OR (?3 LIKE 'file:%' AND scope_key LIKE 'file:%' AND (
             substr(scope_key, 1, length(rtrim(?3, '/')) + 1) = rtrim(?3, '/') || '/'
             OR substr(?3, 1, length(rtrim(scope_key, '/')) + 1) = rtrim(scope_key, '/') || '/'
           ))
         )
         ORDER BY scope_key = ?3 DESC, fencing_token
         LIMIT 1`,
      )
      .get(now, input.workerId, input.scopeKey, input.parentScopeKey ?? null);
    return row ? { ok: false, ...row, requestedScope: input.scopeKey } : null;
  }

  private lostReason(leaseId: string, workerId: string, now: number): LeaseLostReason {
    const row = this.db
      .query<{ workerId: string; live: number }, [string, number]>(
        'SELECT worker_id AS workerId, expires_at >= ?2 AS live FROM worker_leases WHERE lease_id = ?1',
      )
      .get(leaseId, now);
    // A live row that refused the renewal belongs to another worker or token.
    if (row && (row.live === 1 || row.workerId !== workerId)) return 'stolen';
    const issued = this.issued.get(leaseId);
    if (issued?.workerId === workerId && this.findConflict(issued, now)) return 'stolen';
    return row || issued ? 'expired' : 'not_found';
  }

  private remember(leaseId: string, input: AcquireLeaseInput): void {
    this.issued.delete(leaseId);
    this.issued.set(leaseId, input);
    if (this.issued.size <= MAX_REMEMBERED_LEASES) return;
    const oldest = this.issued.keys().next().value;
    if (oldest !== undefined) this.issued.delete(oldest);
  }
}
