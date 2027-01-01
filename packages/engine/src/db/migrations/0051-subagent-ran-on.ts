import type { Migration } from '../migrations';

/**
 * Migration v51: which harness and model a subagent ran on. A backup model may have taken over from
 * the role's own, and the role may have been changed since. Older runs don't know it (`NULL`).
 */
export const m0051SubagentRanOn: Migration = {
  version: 51,
  name: 'subagent-ran-on',
  up(db) {
    db.run('ALTER TABLE subagent_runs ADD COLUMN ran_on_harness_id TEXT');
    db.run('ALTER TABLE subagent_runs ADD COLUMN ran_on_model_id TEXT');
  },
  down(db) {
    db.run('ALTER TABLE subagent_runs DROP COLUMN ran_on_model_id');
    db.run('ALTER TABLE subagent_runs DROP COLUMN ran_on_harness_id');
  },
};
