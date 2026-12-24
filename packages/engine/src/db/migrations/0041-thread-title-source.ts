import type { Migration } from '../migrations';

/**
 * Migration v41: `thread.title_source` records who named a session (`ThreadTitleSourceSchema`), so
 * automatic titles never overwrite a person's rename. Existing threads become `'default'`; they are
 * not retitled, because automatic drafts only run on a thread's first turn.
 */
export const m0041ThreadTitleSource: Migration = {
  version: 41,
  name: 'thread-title-source',
  up(db) {
    db.run(
      "ALTER TABLE thread ADD COLUMN title_source TEXT NOT NULL DEFAULT 'default' CHECK (title_source IN ('default', 'auto_draft', 'auto_refined', 'acp_native', 'user'))",
    );
  },
  down(db) {
    db.run('ALTER TABLE thread DROP COLUMN title_source');
  },
};
