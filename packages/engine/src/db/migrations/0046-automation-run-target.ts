import type { Migration } from '../migrations';

/** Migration v46: `automation_runs.target_json`, where a run worked and who did it. Null for runs before it. */
export const m0046AutomationRunTarget: Migration = {
  version: 46,
  name: 'automation-run-target',
  up(db) {
    db.run('ALTER TABLE automation_runs ADD COLUMN target_json TEXT');
  },
  down(db) {
    db.run('ALTER TABLE automation_runs DROP COLUMN target_json');
  },
};
