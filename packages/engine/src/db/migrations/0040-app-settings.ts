import type { Migration } from '../migrations';

/**
 * Migration v40: `app_setting` holds every settings document of the app channel, app-wide (`scope = ''`) or for
 * one project root. `app_secret` holds values encrypted by `EngineSecretStore`; its key is in the Windows
 * Credential Manager.
 */
export const m0040AppSettings: Migration = {
  version: 40,
  name: 'app-settings',
  up(db) {
    db.run(`CREATE TABLE app_setting (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
) STRICT, WITHOUT ROWID`);
    db.run(`CREATE TABLE app_secret (
  id TEXT PRIMARY KEY,
  blob BLOB NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS app_secret');
    db.run('DROP TABLE IF EXISTS app_setting');
  },
};
