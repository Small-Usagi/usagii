import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertProfileOnlyScope,
  profileIdSchema,
  type SettingValue,
  settingValueSchema,
  type ThreadTitleSource,
} from '@usagii/shared';
import {
  ensureThreadTitleSourceColumn,
  type ScopedChecklistItemRow,
  type ScopedCompactionCheckpointRow,
  type ScopedEventRow,
  type ScopedProjectRow,
  type ScopedThreadRow,
  type ScopedTurnCheckpointRow,
} from './global-store';

/**
 * @primitive ProfileStore
 * @invariants
 * - Owns Tier 2 (Strictly Profile-Isolated) state at `<dataRoot>/profiles/<profileId>/profile.db`
 *   with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA secure_delete = ON`,
 *   and FTS5 `events_fts`.
 * - Stores profile-only threads (`scope = 'profile'`), profile-only projects (`scope = 'profile'`),
 *   profile setting overrides, per-profile `usage_events` (always `scope = 'profile'`), and
 *   `encrypted_secrets` blobs (written by Rust `ProfileSecretVault`).
 * - Enforces the Hard Non-Shareable Invariant at both runtime (`assertProfileOnlyScope`) and SQLite
 *   `CHECK (scope = 'profile')` constraints.
 * @consumers `ProfileManager`, `EventStoreRouter`, `packages/engine/test/profiles.test.ts`
 */

export interface UsageEventRow {
  readonly id: string;
  readonly profileId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly scope: 'profile';
  readonly createdAt: number;
}

export class ProfileStore {
  readonly profileId: string;
  readonly profileDir: string;
  readonly dbPath: string;
  readonly cliHomeDir: string;
  readonly webview2Dir: string;
  readonly db: Database;
  private readonly now: () => number;

  constructor(dataRoot: string, profileId: string, options: { readonly now?: () => number } = {}) {
    this.profileId = profileIdSchema.parse(profileId);
    this.now = options.now ?? Date.now;
    this.profileDir = join(dataRoot, 'profiles', this.profileId);
    this.dbPath = join(this.profileDir, 'profile.db');
    this.cliHomeDir = join(this.profileDir, 'cli-home');
    this.webview2Dir = join(this.profileDir, 'webview2');
    mkdirSync(this.profileDir, { recursive: true });
    mkdirSync(this.cliHomeDir, { recursive: true });
    mkdirSync(this.webview2Dir, { recursive: true });
    this.db = new Database(this.dbPath, { create: true });
    this.initSchema();
  }

  private initSchema(): void {
    // The Rust secret vault writes profile.db too; wait for a peer's write lock instead of failing.
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;

      CREATE TABLE IF NOT EXISTS ui_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS workspace_layouts (
        workspace_id TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        layout_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS thread_drafts (
        thread_id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS profile_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'profile' CHECK (scope = 'profile'),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS profile_settings_overrides (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        title TEXT NOT NULL,
        title_source TEXT NOT NULL DEFAULT 'default',
        scope TEXT NOT NULL DEFAULT 'profile' CHECK (scope = 'profile'),
        last_active_profile_id TEXT NOT NULL,
        harness_id TEXT,
        provider_id TEXT,
        model_id TEXT,
        reasoning_effort TEXT,
        approval_mode TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        thread_id TEXT NOT NULL,
        turn_id TEXT,
        kind TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        pin_kind TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_profile_events_thread_seq
        ON events(thread_id, seq);

      CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
        payload_json,
        content='events',
        content_rowid='seq'
      );

      CREATE TRIGGER IF NOT EXISTS profile_events_ai AFTER INSERT ON events BEGIN
        INSERT INTO events_fts(rowid, payload_json) VALUES (new.seq, new.payload_json);
      END;

      CREATE TRIGGER IF NOT EXISTS profile_events_ad AFTER DELETE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, payload_json) VALUES('delete', old.seq, old.payload_json);
      END;

      CREATE TRIGGER IF NOT EXISTS profile_events_au AFTER UPDATE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, payload_json) VALUES('delete', old.seq, old.payload_json);
        INSERT INTO events_fts(rowid, payload_json) VALUES (new.seq, new.payload_json);
      END;

      CREATE TABLE IF NOT EXISTS checklist_items (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        label TEXT NOT NULL,
        checked INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS turn_checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS compaction_checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        cutoff_seq INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        turn_id TEXT,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        scope TEXT NOT NULL DEFAULT 'profile' CHECK (scope = 'profile'),
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS encrypted_secrets (
        secret_id TEXT PRIMARY KEY,
        nonce BLOB NOT NULL,
        ciphertext BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    ensureThreadTitleSourceColumn(this.db);
  }

  // --- Profile setting overrides ---

  getSettingOverride(key: string): SettingValue | undefined {
    const row = this.db
      .query(`SELECT value_json FROM profile_settings_overrides WHERE key = ?`)
      .get(key) as { value_json: string } | null;
    if (!row) return undefined;
    return settingValueSchema.parse(JSON.parse(row.value_json));
  }

  getAllSettingOverrides(): Record<string, SettingValue> {
    const rows = this.db
      .query(`SELECT key, value_json FROM profile_settings_overrides`)
      .all() as Array<{ key: string; value_json: string }>;
    const out: Record<string, SettingValue> = {};
    for (const r of rows) {
      out[r.key] = settingValueSchema.parse(JSON.parse(r.value_json));
    }
    return out;
  }

  setSettingOverride(key: string, value: SettingValue): void {
    const validated = settingValueSchema.parse(value);
    this.db
      .query(
        `INSERT INTO profile_settings_overrides (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(validated), this.now());
  }

  deleteSettingOverride(key: string): boolean {
    const res = this.db.query(`DELETE FROM profile_settings_overrides WHERE key = ?`).run(key);
    return res.changes > 0;
  }

  // --- Profile projects ---

  upsertProject(project: Omit<ScopedProjectRow, 'scope'>): ScopedProjectRow {
    this.db
      .query(
        `INSERT INTO profile_projects (id, name, root_path, scope, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, 'profile', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           root_path = excluded.root_path,
           metadata_json = excluded.metadata_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        project.id,
        project.name,
        project.rootPath,
        project.metadataJson,
        project.createdAt,
        project.updatedAt,
      );
    return { ...project, scope: 'profile' };
  }

  getProject(projectId: string): ScopedProjectRow | null {
    const row = this.db
      .query(
        `SELECT id, name, root_path, scope, metadata_json, created_at, updated_at
         FROM profile_projects WHERE id = ?`,
      )
      .get(projectId) as {
      id: string;
      name: string;
      root_path: string;
      scope: 'profile';
      metadata_json: string;
      created_at: number;
      updated_at: number;
    } | null;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      scope: 'profile',
      metadataJson: row.metadata_json,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listProjects(): ScopedProjectRow[] {
    const rows = this.db
      .query(
        `SELECT id, name, root_path, scope, metadata_json, created_at, updated_at
         FROM profile_projects ORDER BY updated_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      root_path: string;
      scope: 'profile';
      metadata_json: string;
      created_at: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      rootPath: r.root_path,
      scope: 'profile',
      metadataJson: r.metadata_json,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  deleteProject(projectId: string): boolean {
    const res = this.db.query(`DELETE FROM profile_projects WHERE id = ?`).run(projectId);
    return res.changes > 0;
  }

  // --- Profile threads & events ---

  upsertThread(thread: Omit<ScopedThreadRow, 'scope'>): ScopedThreadRow {
    this.db
      .query(
        `INSERT INTO threads (id, project_id, title, title_source, scope, last_active_profile_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'profile', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project_id = excluded.project_id,
           title = excluded.title,
           title_source = excluded.title_source,
           last_active_profile_id = excluded.last_active_profile_id,
           updated_at = excluded.updated_at`,
      )
      .run(
        thread.id,
        thread.projectId,
        thread.title,
        thread.titleSource ?? 'default',
        thread.lastActiveProfileId,
        thread.createdAt,
        thread.updatedAt,
      );
    return { ...thread, scope: 'profile' };
  }

  getThread(threadId: string): ScopedThreadRow | null {
    const row = this.db
      .query(
        `SELECT id, project_id, title, title_source, scope, last_active_profile_id, created_at, updated_at
         FROM threads WHERE id = ?`,
      )
      .get(threadId) as {
      id: string;
      project_id: string | null;
      title: string;
      title_source: ThreadTitleSource;
      scope: 'profile';
      last_active_profile_id: string;
      created_at: number;
      updated_at: number;
    } | null;
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      titleSource: row.title_source,
      scope: 'profile',
      lastActiveProfileId: row.last_active_profile_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listThreads(): ScopedThreadRow[] {
    const rows = this.db
      .query(
        `SELECT id, project_id, title, title_source, scope, last_active_profile_id, created_at, updated_at
         FROM threads ORDER BY updated_at DESC`,
      )
      .all() as Array<{
      id: string;
      project_id: string | null;
      title: string;
      title_source: ThreadTitleSource;
      scope: 'profile';
      last_active_profile_id: string;
      created_at: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      title: r.title,
      titleSource: r.title_source,
      scope: 'profile',
      lastActiveProfileId: r.last_active_profile_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  /** Unconditional write; `EventStoreRouter.setThreadTitle` owns the `title_source` rules. */
  setThreadTitle(threadId: string, title: string, titleSource: ThreadTitleSource): void {
    this.db
      .query(`UPDATE threads SET title = ?, title_source = ? WHERE id = ?`)
      .run(title, titleSource, threadId);
  }

  deleteThread(threadId: string): boolean {
    const res = this.db.query(`DELETE FROM threads WHERE id = ?`).run(threadId);
    return res.changes > 0;
  }

  appendEvent(input: Omit<ScopedEventRow, 'seq'>): ScopedEventRow {
    const res = this.db
      .query(
        `INSERT INTO events (event_id, thread_id, turn_id, kind, profile_id, payload_json, is_pinned, pin_kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        input.threadId,
        input.turnId,
        input.kind,
        input.profileId,
        input.payloadJson,
        input.isPinned ? 1 : 0,
        input.pinKind,
        input.createdAt,
      );
    // `last_active_profile_id` is left alone on purpose: it records which profile last ran a turn
    // and is advanced only by `EventStoreRouter.prepareCrossProfileTurn` once the cold handoff
    // (if any) is written, so an earlier append cannot hide the profile change from it.
    this.db
      .query(`UPDATE threads SET updated_at = MAX(updated_at, ?) WHERE id = ?`)
      .run(input.createdAt, input.threadId);
    return {
      ...input,
      seq: Number(res.lastInsertRowid),
    };
  }

  /** Records `profileId` as the profile that last ran a turn on `threadId`. */
  setThreadLastActiveProfile(threadId: string, profileId: string): void {
    this.db
      .query(`UPDATE threads SET last_active_profile_id = ? WHERE id = ?`)
      .run(profileId, threadId);
  }

  listEvents(threadId: string): ScopedEventRow[] {
    const rows = this.db
      .query(
        `SELECT seq, event_id, thread_id, turn_id, kind, profile_id, payload_json, is_pinned, pin_kind, created_at
         FROM events WHERE thread_id = ? ORDER BY seq ASC`,
      )
      .all(threadId) as Array<{
      seq: number;
      event_id: string;
      thread_id: string;
      turn_id: string | null;
      kind: string;
      profile_id: string;
      payload_json: string;
      is_pinned: number;
      pin_kind: string | null;
      created_at: number;
    }>;
    return rows.map((r) => ({
      seq: r.seq,
      eventId: r.event_id,
      threadId: r.thread_id,
      turnId: r.turn_id,
      kind: r.kind,
      profileId: r.profile_id,
      payloadJson: r.payload_json,
      isPinned: r.is_pinned === 1,
      pinKind: r.pin_kind,
      createdAt: r.created_at,
    }));
  }

  upsertChecklistItem(item: ScopedChecklistItemRow): void {
    this.db
      .query(
        `INSERT INTO checklist_items (id, thread_id, label, checked, position, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           checked = excluded.checked,
           position = excluded.position,
           updated_at = excluded.updated_at`,
      )
      .run(item.id, item.threadId, item.label, item.checked ? 1 : 0, item.position, item.updatedAt);
  }

  listChecklistItems(threadId: string): ScopedChecklistItemRow[] {
    const rows = this.db
      .query(
        `SELECT id, thread_id, label, checked, position, updated_at
         FROM checklist_items WHERE thread_id = ? ORDER BY position ASC`,
      )
      .all(threadId) as Array<{
      id: string;
      thread_id: string;
      label: string;
      checked: number;
      position: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      threadId: r.thread_id,
      label: r.label,
      checked: r.checked === 1,
      position: r.position,
      updatedAt: r.updated_at,
    }));
  }

  upsertTurnCheckpoint(cp: ScopedTurnCheckpointRow): void {
    this.db
      .query(
        `INSERT INTO turn_checkpoints (checkpoint_id, thread_id, turn_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(checkpoint_id) DO UPDATE SET payload_json = excluded.payload_json`,
      )
      .run(cp.checkpointId, cp.threadId, cp.turnId, cp.payloadJson, cp.createdAt);
  }

  listTurnCheckpoints(threadId: string): ScopedTurnCheckpointRow[] {
    const rows = this.db
      .query(
        `SELECT checkpoint_id, thread_id, turn_id, payload_json, created_at
         FROM turn_checkpoints WHERE thread_id = ? ORDER BY created_at ASC`,
      )
      .all(threadId) as Array<{
      checkpoint_id: string;
      thread_id: string;
      turn_id: string;
      payload_json: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      checkpointId: r.checkpoint_id,
      threadId: r.thread_id,
      turnId: r.turn_id,
      payloadJson: r.payload_json,
      createdAt: r.created_at,
    }));
  }

  upsertCompactionCheckpoint(cp: ScopedCompactionCheckpointRow): void {
    this.db
      .query(
        `INSERT INTO compaction_checkpoints (checkpoint_id, thread_id, summary_json, cutoff_seq, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(checkpoint_id) DO UPDATE SET
           summary_json = excluded.summary_json,
           cutoff_seq = excluded.cutoff_seq`,
      )
      .run(cp.checkpointId, cp.threadId, cp.summaryJson, cp.cutoffSeq, cp.createdAt);
  }

  listCompactionCheckpoints(threadId: string): ScopedCompactionCheckpointRow[] {
    const rows = this.db
      .query(
        `SELECT checkpoint_id, thread_id, summary_json, cutoff_seq, created_at
         FROM compaction_checkpoints WHERE thread_id = ? ORDER BY cutoff_seq ASC`,
      )
      .all(threadId) as Array<{
      checkpoint_id: string;
      thread_id: string;
      summary_json: string;
      cutoff_seq: number;
      created_at: number;
    }>;
    return rows.map((r) => ({
      checkpointId: r.checkpoint_id,
      threadId: r.thread_id,
      summaryJson: r.summary_json,
      cutoffSeq: r.cutoff_seq,
      createdAt: r.created_at,
    }));
  }

  // --- Usage events (STRICTLY profile-isolated) ---

  recordUsageEvent(
    input: Omit<UsageEventRow, 'scope'> & { readonly scope?: string },
  ): UsageEventRow {
    const scope = input.scope ?? 'profile';
    assertProfileOnlyScope('usage_event', scope);
    this.db
      .query(
        `INSERT INTO usage_events (id, profile_id, thread_id, turn_id, provider_id, model_id, input_tokens, output_tokens, scope, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'profile', ?)`,
      )
      .run(
        input.id,
        this.profileId,
        input.threadId,
        input.turnId,
        input.providerId,
        input.modelId,
        input.inputTokens,
        input.outputTokens,
        input.createdAt,
      );
    return {
      ...input,
      profileId: this.profileId,
      scope: 'profile',
    };
  }

  listUsageEvents(threadId?: string): UsageEventRow[] {
    const rows = (
      threadId
        ? this.db
            .query(
              `SELECT id, profile_id, thread_id, turn_id, provider_id, model_id, input_tokens, output_tokens, scope, created_at
               FROM usage_events WHERE thread_id = ? ORDER BY created_at ASC`,
            )
            .all(threadId)
        : this.db
            .query(
              `SELECT id, profile_id, thread_id, turn_id, provider_id, model_id, input_tokens, output_tokens, scope, created_at
               FROM usage_events ORDER BY created_at ASC`,
            )
            .all()
    ) as Array<{
      id: string;
      profile_id: string;
      thread_id: string;
      turn_id: string | null;
      provider_id: string;
      model_id: string;
      input_tokens: number;
      output_tokens: number;
      scope: 'profile';
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      profileId: r.profile_id,
      threadId: r.thread_id,
      turnId: r.turn_id,
      providerId: r.provider_id,
      modelId: r.model_id,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      scope: 'profile',
      createdAt: r.created_at,
    }));
  }

  /** Returns secret IDs present in this profile's vault (metadata only; never returns ciphertext/plaintext). */
  listEncryptedSecretIds(): string[] {
    const rows = this.db
      .query(`SELECT secret_id FROM encrypted_secrets ORDER BY secret_id ASC`)
      .all() as Array<{ secret_id: string }>;
    return rows.map((r) => r.secret_id);
  }

  // --- UI state (`ui_state` WITHOUT ROWID) ---

  getAllUiStateRaw(): Record<string, unknown> {
    const rows = this.db.query(`SELECT key, value_json FROM ui_state`).all() as Array<{
      key: string;
      value_json: string;
    }>;
    const out: Record<string, unknown> = {};
    for (const r of rows) {
      try {
        out[r.key] = JSON.parse(r.value_json);
      } catch {
        // Ignore corrupt single entry; self-healing defaults apply.
      }
    }
    return out;
  }

  hasAnyUiState(): boolean {
    const row = this.db.query(`SELECT 1 AS ok FROM ui_state LIMIT 1`).get() as {
      ok: number;
    } | null;
    return row !== null;
  }

  setUiStateEntry(key: string, value: unknown): void {
    this.db
      .query(
        `INSERT INTO ui_state (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), this.now());
  }

  // --- Workspace layouts (`workspace_layouts` WITHOUT ROWID) ---

  getWorkspaceLayoutRaw(workspaceId: string): {
    readonly schemaVersion: number;
    readonly layoutJson: string;
    readonly updatedAt: number;
  } | null {
    const row = this.db
      .query(
        `SELECT schema_version, layout_json, updated_at FROM workspace_layouts WHERE workspace_id = ?`,
      )
      .get(workspaceId) as {
      schema_version: number;
      layout_json: string;
      updated_at: number;
    } | null;
    if (!row) return null;
    return {
      schemaVersion: row.schema_version,
      layoutJson: row.layout_json,
      updatedAt: row.updated_at,
    };
  }

  hasAnyWorkspaceLayout(): boolean {
    const row = this.db.query(`SELECT 1 AS ok FROM workspace_layouts LIMIT 1`).get() as {
      ok: number;
    } | null;
    return row !== null;
  }

  setWorkspaceLayoutRaw(workspaceId: string, schemaVersion: number, layoutJson: string): number {
    const updatedAt = this.now();
    this.db
      .query(
        `INSERT INTO workspace_layouts (workspace_id, schema_version, layout_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           schema_version = excluded.schema_version,
           layout_json = excluded.layout_json,
           updated_at = excluded.updated_at`,
      )
      .run(workspaceId, schemaVersion, layoutJson, updatedAt);
    return updatedAt;
  }

  // --- Thread drafts (`thread_drafts` WITHOUT ROWID) ---

  getThreadDraftRaw(threadId: string): {
    readonly threadId: string;
    readonly text: string;
    readonly attachmentsJson: string;
    readonly updatedAt: number;
  } | null {
    const row = this.db
      .query(
        `SELECT thread_id, text, attachments_json, updated_at FROM thread_drafts WHERE thread_id = ?`,
      )
      .get(threadId) as {
      thread_id: string;
      text: string;
      attachments_json: string;
      updated_at: number;
    } | null;
    if (!row) return null;
    return {
      threadId: row.thread_id,
      text: row.text,
      attachmentsJson: row.attachments_json,
      updatedAt: row.updated_at,
    };
  }

  listAllThreadDraftsRaw(): Array<{
    readonly threadId: string;
    readonly text: string;
    readonly attachmentsJson: string;
    readonly updatedAt: number;
  }> {
    const rows = this.db
      .query(`SELECT thread_id, text, attachments_json, updated_at FROM thread_drafts`)
      .all() as Array<{
      thread_id: string;
      text: string;
      attachments_json: string;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      threadId: r.thread_id,
      text: r.text,
      attachmentsJson: r.attachments_json,
      updatedAt: r.updated_at,
    }));
  }

  setThreadDraftRaw(threadId: string, text: string, attachmentsJson: string): number {
    const updatedAt = this.now();
    this.db
      .query(
        `INSERT INTO thread_drafts (thread_id, text, attachments_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           text = excluded.text,
           attachments_json = excluded.attachments_json,
           updated_at = excluded.updated_at`,
      )
      .run(threadId, text, attachmentsJson, updatedAt);
    return updatedAt;
  }

  deleteThreadDraft(threadId: string): boolean {
    const res = this.db.query(`DELETE FROM thread_drafts WHERE thread_id = ?`).run(threadId);
    return res.changes > 0;
  }

  // --- Per-thread model & mode persistence ---

  getThreadModelConfig(threadId: string): {
    readonly harnessId: string | null;
    readonly providerId: string | null;
    readonly modelId: string | null;
    readonly reasoningEffort: string | null;
    readonly approvalMode: 'on-request' | 'auto' | null;
  } {
    const row = this.db
      .query(
        `SELECT harness_id, provider_id, model_id, reasoning_effort, approval_mode
         FROM threads WHERE id = ?`,
      )
      .get(threadId) as {
      harness_id: string | null;
      provider_id: string | null;
      model_id: string | null;
      reasoning_effort: string | null;
      approval_mode: 'on-request' | 'auto' | null;
    } | null;
    return {
      harnessId: row?.harness_id ?? null,
      providerId: row?.provider_id ?? null,
      modelId: row?.model_id ?? null,
      reasoningEffort: row?.reasoning_effort ?? null,
      approvalMode: row?.approval_mode ?? null,
    };
  }

  setThreadModelConfig(
    threadId: string,
    config: {
      readonly harnessId?: string | null;
      readonly providerId?: string | null;
      readonly modelId?: string | null;
      readonly reasoningEffort?: string | null;
      readonly approvalMode?: 'on-request' | 'auto' | null;
    },
  ): void {
    this.db
      .query(
        `UPDATE threads SET
           harness_id = COALESCE(?, harness_id),
           provider_id = COALESCE(?, provider_id),
           model_id = COALESCE(?, model_id),
           reasoning_effort = COALESCE(?, reasoning_effort),
           approval_mode = COALESCE(?, approval_mode),
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        config.harnessId ?? null,
        config.providerId ?? null,
        config.modelId ?? null,
        config.reasoningEffort ?? null,
        config.approvalMode ?? null,
        this.now(),
        threadId,
      );
  }

  close(): void {
    this.db.close();
  }
}
