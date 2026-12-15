import type { Migration } from '../migrations';

/**
 * Migration v36: Thread-scoped ephemeral tool output spill table (`ephemeral_tool_artifacts`)
 * paired with a `porter unicode61` FTS5 index (`ephemeral_tool_artifacts_fts`) synced across
 * INSERT/UPDATE/DELETE triggers for `<1 ms` BM25 snippet retrieval via `search_artifact`.
 *
 * Rows are purged automatically on thread deletion, compaction reset (`BackgroundCompactor`),
 * or 24h TTL expiration so the SQLite WAL database stays lean.
 */
export const m0036EphemeralToolArtifacts: Migration = {
  version: 36,
  name: 'ephemeral-tool-artifacts',
  up(db) {
    db.run(`CREATE TABLE ephemeral_tool_artifacts (
      artifact_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      full_text TEXT NOT NULL,
      token_count INTEGER NOT NULL CHECK(token_count >= 0),
      created_at INTEGER NOT NULL
    ) STRICT`);

    db.run(
      'CREATE INDEX idx_ephemeral_tool_artifacts_thread ON ephemeral_tool_artifacts(thread_id)',
    );
    db.run(
      'CREATE INDEX idx_ephemeral_tool_artifacts_created_at ON ephemeral_tool_artifacts(created_at)',
    );

    db.run(`CREATE VIRTUAL TABLE ephemeral_tool_artifacts_fts USING fts5(
      artifact_id UNINDEXED,
      thread_id UNINDEXED,
      content,
      tokenize='porter unicode61'
    )`);

    db.run(`CREATE TRIGGER ephemeral_tool_artifacts_fts_ai AFTER INSERT ON ephemeral_tool_artifacts BEGIN
      INSERT INTO ephemeral_tool_artifacts_fts(rowid, artifact_id, thread_id, content)
      VALUES (NEW.rowid, NEW.artifact_id, NEW.thread_id, NEW.full_text);
    END`);

    db.run(`CREATE TRIGGER ephemeral_tool_artifacts_fts_ad AFTER DELETE ON ephemeral_tool_artifacts BEGIN
      DELETE FROM ephemeral_tool_artifacts_fts WHERE rowid = OLD.rowid;
    END`);

    db.run(`CREATE TRIGGER ephemeral_tool_artifacts_fts_au AFTER UPDATE ON ephemeral_tool_artifacts BEGIN
      DELETE FROM ephemeral_tool_artifacts_fts WHERE rowid = OLD.rowid;
      INSERT INTO ephemeral_tool_artifacts_fts(rowid, artifact_id, thread_id, content)
      VALUES (NEW.rowid, NEW.artifact_id, NEW.thread_id, NEW.full_text);
    END`);
  },
  down(db) {
    db.run('DROP TRIGGER IF EXISTS ephemeral_tool_artifacts_fts_au');
    db.run('DROP TRIGGER IF EXISTS ephemeral_tool_artifacts_fts_ad');
    db.run('DROP TRIGGER IF EXISTS ephemeral_tool_artifacts_fts_ai');
    db.run('DROP TABLE IF EXISTS ephemeral_tool_artifacts_fts');
    db.run('DROP INDEX IF EXISTS idx_ephemeral_tool_artifacts_created_at');
    db.run('DROP INDEX IF EXISTS idx_ephemeral_tool_artifacts_thread');
    db.run('DROP TABLE IF EXISTS ephemeral_tool_artifacts');
  },
};
