import type { Migration } from '../migrations';

/**
 * Migration v49: Link spilled ephemeral tool output artifacts to their originating `turn_id`
 * so `block_recall` exclusions on that turn's tool/reply items block `search_artifact` without
 * relying on artifact-ID substring matching in `event_log`.
 */
export const m0049ArtifactSourceTurn: Migration = {
  version: 49,
  name: 'artifact-source-turn',
  up(db) {
    const cols = db
      .query<{ name: string }, []>('PRAGMA table_info(ephemeral_tool_artifacts)')
      .all();
    if (!cols.some((c) => c.name === 'turn_id')) {
      db.run('ALTER TABLE ephemeral_tool_artifacts ADD COLUMN turn_id TEXT');
    }
  },
  down(db) {
    const cols = db
      .query<{ name: string }, []>('PRAGMA table_info(ephemeral_tool_artifacts)')
      .all();
    if (cols.some((c) => c.name === 'turn_id')) {
      db.run('ALTER TABLE ephemeral_tool_artifacts DROP COLUMN turn_id');
    }
  },
};
