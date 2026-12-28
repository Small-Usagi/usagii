import type { Migration } from '../migrations';

/**
 * Migration v45: `automations` (rules with their plan), `automation_runs`, `automation_proposals` (rules an agent
 * suggested, inert until the user approves) and `automation_origin` (threads an automation started). The tables of
 * v11 belonged to a mock and are left alone; nothing reads them any more.
 */
export const m0045Automations: Migration = {
  version: 45,
  name: 'automations',
  up(db) {
    db.run(`CREATE TABLE automations (
  id TEXT PRIMARY KEY,
  rule_json TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  anchor_at INTEGER NOT NULL,
  next_run_at INTEGER,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run('CREATE INDEX idx_automations_due ON automations(next_run_at) WHERE enabled = 1');
    db.run(`CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  trigger_name TEXT NOT NULL,
  status TEXT NOT NULL,
  conditions_json TEXT NOT NULL,
  thread_id TEXT,
  reason TEXT,
  output TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT`);
    db.run('CREATE INDEX idx_automation_runs_recent ON automation_runs(automation_id, started_at)');
    db.run(`CREATE TABLE automation_proposals (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'dismissed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
) STRICT`);
    db.run(`CREATE TABLE automation_origin (
  thread_id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  depth INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS automation_origin');
    db.run('DROP TABLE IF EXISTS automation_proposals');
    db.run('DROP TABLE IF EXISTS automation_runs');
    db.run('DROP TABLE IF EXISTS automations');
  },
};
