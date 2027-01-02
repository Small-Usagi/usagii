import type { Migration } from '../migrations';

/**
 * Migration v52: optional login command, non-interactive status args, and ACP saved-login
 * method ID on user-added custom ACP harnesses.
 */
export const m0052CustomHarnessAuth: Migration = {
  version: 52,
  name: 'custom-harness-auth',
  up(db) {
    db.run('ALTER TABLE custom_harness ADD COLUMN login_command TEXT');
    db.run('ALTER TABLE custom_harness ADD COLUMN status_args_json TEXT');
    db.run('ALTER TABLE custom_harness ADD COLUMN saved_login_method TEXT');
  },
  down(db) {
    db.run('ALTER TABLE custom_harness DROP COLUMN saved_login_method');
    db.run('ALTER TABLE custom_harness DROP COLUMN status_args_json');
    db.run('ALTER TABLE custom_harness DROP COLUMN login_command');
  },
};
