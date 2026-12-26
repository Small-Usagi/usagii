import type { Migration } from '../migrations';

/** Migration v42: `new_session_draft` holds messages typed for sessions that do not exist yet, one JSON row each. */
export const m0042NewSessionDrafts: Migration = {
  version: 42,
  name: 'new-session-drafts',
  up(db) {
    db.run(`CREATE TABLE new_session_draft (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS new_session_draft');
  },
};
