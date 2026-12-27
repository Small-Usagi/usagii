import type { Migration } from '../migrations';

/**
 * Migration v43: `worker_leases` (TTL leases on files, worktrees and threads) and
 * `worker_lease_fence`, the single-row counter behind their fencing tokens. The counter is its own
 * table so tokens keep growing after leases are deleted. Replaces `subagent_file_claims`, whose
 * rows never outlived the engine process that wrote them.
 */
export const m0043WorkerLeases: Migration = {
  version: 43,
  name: 'worker-leases',
  up(db) {
    db.run(`CREATE TABLE worker_leases (
  lease_id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL UNIQUE,
  parent_scope_key TEXT,
  worker_id TEXT NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('local', 'remote')),
  host_boot_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'exclusive' CHECK (mode IN ('exclusive', 'shared')),
  fencing_token INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT`);
    db.run('CREATE INDEX idx_worker_leases_expires ON worker_leases(expires_at)');
    db.run('CREATE INDEX idx_worker_leases_parent ON worker_leases(parent_scope_key)');
    db.run('CREATE INDEX idx_worker_leases_worker ON worker_leases(worker_id)');

    db.run(`CREATE TABLE worker_lease_fence (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_token INTEGER NOT NULL
) STRICT`);
    db.run('INSERT INTO worker_lease_fence (id, last_token) VALUES (1, 0)');

    db.run('DROP TABLE IF EXISTS subagent_file_claims');
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS worker_leases');
    db.run('DROP TABLE IF EXISTS worker_lease_fence');
    db.run(`CREATE TABLE subagent_file_claims (
  claim_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  parent_thread_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  UNIQUE(parent_thread_id, file_path)
) STRICT`);
    db.run('CREATE INDEX subagent_file_claims_run ON subagent_file_claims (run_id)');
  },
};
