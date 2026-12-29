import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';

export const EPHEMERAL_ARTIFACT_TTL_MS = 24 * 60 * 60 * 1000;

export interface EphemeralArtifactRecord {
  readonly artifactId: string;
  readonly threadId: string;
  readonly turnId?: string | null;
  readonly toolName: string;
  readonly fullText: string;
  readonly tokenCount: number;
  readonly createdAt: number;
}

export interface SaveEphemeralArtifactInput {
  readonly artifactId?: string;
  readonly threadId: string;
  readonly turnId?: string | null;
  readonly toolName: string;
  readonly fullText: string;
  readonly tokenCount: number;
  readonly createdAt?: number;
}

export interface EphemeralArtifactStore {
  saveArtifact(input: SaveEphemeralArtifactInput): EphemeralArtifactRecord;
  getArtifact(input: {
    readonly artifactId: string;
    readonly threadId?: string;
  }): EphemeralArtifactRecord | null;
  /**
   * Returns the thread's existing artifact for byte-identical `fullText` of `toolName`, so a tool
   * output read more than once (ACP agents poll `terminal/output`) spills only once. Rows past the
   * 24h TTL are ignored, so an expiring artifact is never handed out again.
   */
  findDuplicate(input: {
    readonly threadId: string;
    readonly toolName: string;
    readonly fullText: string;
    readonly turnId?: string | null;
  }): EphemeralArtifactRecord | null;
  countForThread(threadId: string): number;
  purgeByThread(input: { readonly threadId: string; readonly optimize?: boolean }): number;
  purgeExpired(input?: {
    readonly cutoffMs?: number;
    readonly ttlMs?: number;
    readonly optimize?: boolean;
  }): number;
  cleanupOnCompaction(input: {
    readonly threadId: string;
    readonly ttlMs?: number;
    readonly beforeCreatedAt?: number;
  }): {
    readonly purgedThread: number;
    readonly purgedExpired: number;
  };
}

interface RawArtifactRow {
  artifact_id: string;
  thread_id: string;
  turn_id?: string | null;
  tool_name: string;
  full_text: string;
  token_count: number;
  created_at: number;
}

function hasTurnIdColumn(db: Database): boolean {
  try {
    return db
      .query<{ name: string }, []>('PRAGMA table_info(ephemeral_tool_artifacts)')
      .all()
      .some((col) => col.name === 'turn_id');
  } catch {
    return false;
  }
}

export function hasEphemeralArtifactsTable(db: Database): boolean {
  try {
    const row = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ephemeral_tool_artifacts'",
      )
      .get();
    return Boolean(row);
  } catch {
    return false;
  }
}

export function hasEphemeralArtifactsFtsTable(db: Database): boolean {
  try {
    const row = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ephemeral_tool_artifacts_fts'",
      )
      .get();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * @primitive EphemeralArtifactStore
 * @invariants
 * - Stores spilled tool outputs (`>3,000` tokens) scoped strictly to `thread_id` in
 *   `ephemeral_tool_artifacts` with automatic trigger-based FTS5 sync (`ephemeral_tool_artifacts_fts`).
 * - Never performs per-token streaming writes; inserts once per completed oversized tool output.
 * - A repeated output reuses its artifact only within one turn, because `block_recall` goes by turn.
 * - Purges rows cleanly on thread deletion, compaction reset (`BackgroundCompactor`), or 24h TTL
 *   expiration and runs `PRAGMA optimize` on compaction cleanup to keep the SQLite WAL lean.
 * @consumers `maybeSpillToolOutput`, `searchArtifact`, `ContextStore`, `ThreadOpsStore`,
 *   `BackgroundCompactor`, `DurableChatService`
 */
export function createEphemeralArtifactStore(
  db: Database,
  nowFn: () => number = Date.now,
): EphemeralArtifactStore {
  const withTurnId = hasTurnIdColumn(db);
  const runOptimize = (): void => {
    try {
      db.run('PRAGMA optimize');
    } catch {
      // Best-effort WAL planner maintenance; never fail caller cleanup.
    }
  };

  return {
    saveArtifact(input) {
      const artifactId = input.artifactId ?? `art_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const createdAt = input.createdAt ?? nowFn();
      const tokenCount = Math.max(0, Math.floor(input.tokenCount));
      const turnId = input.turnId ?? null;
      if (withTurnId) {
        db.query(
          `INSERT INTO ephemeral_tool_artifacts (
             artifact_id, thread_id, turn_id, tool_name, full_text, token_count, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        ).run(
          artifactId,
          input.threadId,
          turnId,
          input.toolName,
          input.fullText,
          tokenCount,
          createdAt,
        );
      } else {
        db.query(
          `INSERT INTO ephemeral_tool_artifacts (
             artifact_id, thread_id, tool_name, full_text, token_count, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        ).run(artifactId, input.threadId, input.toolName, input.fullText, tokenCount, createdAt);
      }
      return {
        artifactId,
        threadId: input.threadId,
        ...(turnId !== null ? { turnId } : {}),
        toolName: input.toolName,
        fullText: input.fullText,
        tokenCount,
        createdAt,
      };
    },

    getArtifact(input) {
      const row = withTurnId
        ? input.threadId
          ? db
              .query<RawArtifactRow, [string, string]>(
                `SELECT artifact_id, thread_id, turn_id, tool_name, full_text, token_count, created_at
                 FROM ephemeral_tool_artifacts
                 WHERE artifact_id = ?1 AND thread_id = ?2
                 LIMIT 1`,
              )
              .get(input.artifactId, input.threadId)
          : db
              .query<RawArtifactRow, [string]>(
                `SELECT artifact_id, thread_id, turn_id, tool_name, full_text, token_count, created_at
                 FROM ephemeral_tool_artifacts
                 WHERE artifact_id = ?1
                 LIMIT 1`,
              )
              .get(input.artifactId)
        : input.threadId
          ? db
              .query<RawArtifactRow, [string, string]>(
                `SELECT artifact_id, thread_id, tool_name, full_text, token_count, created_at
                 FROM ephemeral_tool_artifacts
                 WHERE artifact_id = ?1 AND thread_id = ?2
                 LIMIT 1`,
              )
              .get(input.artifactId, input.threadId)
          : db
              .query<RawArtifactRow, [string]>(
                `SELECT artifact_id, thread_id, tool_name, full_text, token_count, created_at
                 FROM ephemeral_tool_artifacts
                 WHERE artifact_id = ?1
                 LIMIT 1`,
              )
              .get(input.artifactId);
      if (!row) return null;
      return {
        artifactId: row.artifact_id,
        threadId: row.thread_id,
        ...(row.turn_id !== undefined ? { turnId: row.turn_id } : {}),
        toolName: row.tool_name,
        fullText: row.full_text,
        tokenCount: row.token_count,
        createdAt: row.created_at,
      };
    },

    findDuplicate(input) {
      const row = db
        .query<RawArtifactRow, (string | number | null)[]>(
          `SELECT artifact_id, thread_id, tool_name, full_text, token_count, created_at
           FROM ephemeral_tool_artifacts
           WHERE thread_id = ?1 AND tool_name = ?2 AND full_text = ?3 AND created_at >= ?4
             ${withTurnId ? 'AND turn_id IS ?5' : ''}
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(
          input.threadId,
          input.toolName,
          input.fullText,
          nowFn() - EPHEMERAL_ARTIFACT_TTL_MS,
          ...(withTurnId ? [input.turnId ?? null] : []),
        );
      if (!row) return null;
      return {
        artifactId: row.artifact_id,
        threadId: row.thread_id,
        toolName: row.tool_name,
        fullText: row.full_text,
        tokenCount: row.token_count,
        createdAt: row.created_at,
      };
    },

    countForThread(threadId) {
      if (!hasEphemeralArtifactsTable(db)) return 0;
      const row = db
        .query<{ cnt: number }, [string]>(
          'SELECT COUNT(*) AS cnt FROM ephemeral_tool_artifacts WHERE thread_id = ?1',
        )
        .get(threadId);
      return row?.cnt ?? 0;
    },

    purgeByThread({ threadId, optimize }) {
      if (!hasEphemeralArtifactsTable(db)) return 0;
      const deleted = db
        .query<{ artifact_id: string }, [string]>(
          'DELETE FROM ephemeral_tool_artifacts WHERE thread_id = ?1 RETURNING artifact_id',
        )
        .all(threadId);
      if (optimize) {
        runOptimize();
      }
      return deleted.length;
    },

    purgeExpired(input) {
      if (!hasEphemeralArtifactsTable(db)) return 0;
      const ttlMs = input?.ttlMs ?? EPHEMERAL_ARTIFACT_TTL_MS;
      const cutoff = input?.cutoffMs ?? nowFn() - ttlMs;
      const deleted = db
        .query<{ artifact_id: string }, [number]>(
          'DELETE FROM ephemeral_tool_artifacts WHERE created_at < ?1 RETURNING artifact_id',
        )
        .all(cutoff);
      if (input?.optimize) {
        runOptimize();
      }
      return deleted.length;
    },

    cleanupOnCompaction({ threadId, ttlMs, beforeCreatedAt }) {
      if (!hasEphemeralArtifactsTable(db)) {
        return { purgedThread: 0, purgedExpired: 0 };
      }
      const cutoff = nowFn() - (ttlMs ?? EPHEMERAL_ARTIFACT_TTL_MS);
      const result = db
        .transaction(() => {
          const threadDeleted =
            beforeCreatedAt !== undefined
              ? db
                  .query<{ artifact_id: string }, [string, number]>(
                    'DELETE FROM ephemeral_tool_artifacts WHERE thread_id = ?1 AND created_at < ?2 RETURNING artifact_id',
                  )
                  .all(threadId, beforeCreatedAt)
              : db
                  .query<{ artifact_id: string }, [string]>(
                    'DELETE FROM ephemeral_tool_artifacts WHERE thread_id = ?1 RETURNING artifact_id',
                  )
                  .all(threadId);
          const expiredDeleted = db
            .query<{ artifact_id: string }, [number]>(
              'DELETE FROM ephemeral_tool_artifacts WHERE created_at < ?1 RETURNING artifact_id',
            )
            .all(cutoff);
          return {
            purgedThread: threadDeleted.length,
            purgedExpired: expiredDeleted.length,
          };
        })
        .immediate();
      runOptimize();
      return result;
    },
  };
}
