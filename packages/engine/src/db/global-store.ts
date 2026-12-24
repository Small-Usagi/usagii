import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_PROFILE_ID,
  NON_SHAREABLE_RESOURCE_KINDS,
  type NonShareableResourceKind,
  type Profile,
  ProfileSchema,
  profileIdSchema,
  type SettingValue,
  settingValueSchema,
  type ThreadTitleSource,
} from '@usagii/shared';

/**
 * @primitive GlobalStore
 * @invariants
 * - Owns Tier 1 (Shared Global Catalog) at `<dataRoot>/global.db` (SQLite WAL + FTS5).
 * - Stores `profiles` registry (auto-seeding `default`), global projects (`scope = 'global'`),
 *   global settings (including `defaultThreadScope`, defaulting to `'profile'`), global chat
 *   threads (`threads`, `events`, `events_fts`, `checklist_items`, `turn_checkpoints`,
 *   `compaction_checkpoints`), global assets (rules, `SKILL.md` links, snippets, `/commands`),
 *   and secret-free provider/MCP templates.
 * - Enforces the Hard Non-Shareable Invariant: rejects storing credentials, CLI logins, WebView2
 *   cookies, or `usage_events` in `global.db`, and rejects any secret-like keys in templates.
 * @consumers `ProfileManager`, `EventStoreRouter`, `packages/engine/test/profiles.test.ts`
 */

export interface ScopedProjectRow {
  readonly id: string;
  readonly name: string;
  readonly rootPath: string;
  readonly scope: 'global' | 'profile';
  readonly metadataJson: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ScopedThreadRow {
  readonly id: string;
  readonly projectId: string | null;
  readonly title: string;
  /** Who named the thread; absent on write means `'default'`. */
  readonly titleSource?: ThreadTitleSource;
  readonly scope: 'global' | 'profile';
  readonly lastActiveProfileId: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Adds `threads.title_source` to a store file created before the column existed. */
export function ensureThreadTitleSourceColumn(db: Database): void {
  const columns = db.query<{ name: string }, []>('PRAGMA table_info(threads)').all();
  if (columns.some((column) => column.name === 'title_source')) return;
  db.run("ALTER TABLE threads ADD COLUMN title_source TEXT NOT NULL DEFAULT 'default'");
}

export interface ScopedEventRow {
  readonly seq: number;
  readonly eventId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly profileId: string;
  readonly payloadJson: string;
  readonly isPinned: boolean;
  readonly pinKind: string | null;
  readonly createdAt: number;
}

export interface ScopedChecklistItemRow {
  readonly id: string;
  readonly threadId: string;
  readonly label: string;
  readonly checked: boolean;
  readonly position: number;
  readonly updatedAt: number;
}

export interface ScopedTurnCheckpointRow {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly payloadJson: string;
  readonly createdAt: number;
}

export interface ScopedCompactionCheckpointRow {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly summaryJson: string;
  readonly cutoffSeq: number;
  readonly createdAt: number;
}

export interface GlobalAssetRow {
  readonly id: string;
  readonly kind: 'rule' | 'skill_link' | 'snippet' | 'command';
  readonly name: string;
  readonly content: string;
  readonly updatedAt: number;
}

export interface SecretFreeTemplateRow {
  readonly id: string;
  readonly kind: 'provider' | 'mcp_server';
  readonly payloadJson: string;
  readonly updatedAt: number;
}

/** Key segments that mark a secret anywhere in a template key (`clientSecret`, `password_hash`). */
const FORBIDDEN_TEMPLATE_KEY_SEGMENTS = new Set([
  'apikey',
  'secret',
  'secrets',
  'password',
  'passwd',
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
]);

/** Splits `maxOutputTokens` / `api_key` / `x-auth-token` into lowercase word segments. */
function templateKeySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}

/**
 * Whether a template key names a secret. Matches whole segments, so counts such as `maxTokens`,
 * `contextTokens` or `tokenLimit` pass while `apiKey`, `accessToken` and `clientSecret` do not.
 * `token` counts only as the last segment (`authToken`), never as a qualifier (`tokenLimit`).
 */
function isSecretTemplateKey(key: string): boolean {
  const segs = templateKeySegments(key);
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i] as string;
    if (FORBIDDEN_TEMPLATE_KEY_SEGMENTS.has(seg)) return true;
    if (seg === 'api' && segs[i + 1] === 'key') return true;
  }
  return segs[segs.length - 1] === 'token';
}

const NON_SHAREABLE_SET = new Set<string>(NON_SHAREABLE_RESOURCE_KINDS);

function assertNoSecretKeys(value: unknown, path = ''): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSecretKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretTemplateKey(k)) {
        throw new Error(
          `Global template cannot contain secret-bearing field "${path ? `${path}.${k}` : k}".`,
        );
      }
      assertNoSecretKeys(v, path ? `${path}.${k}` : k);
    }
  }
}

export class GlobalStore {
  readonly dbPath: string;
  readonly db: Database;
  private readonly now: () => number;

  constructor(dataRoot: string, options: { readonly now?: () => number } = {}) {
    this.dbPath = join(dataRoot, 'global.db');
    this.now = options.now ?? Date.now;
    mkdirSync(dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath, { create: true });
    this.initSchema();
    this.ensureDefaultProfile();
  }

  private initSchema(): void {
    // The Rust secret vault writes profile.db too; wait for a peer's write lock instead of failing.
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS app_boot_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'user',
        color TEXT NOT NULL DEFAULT 'honey',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'global' CHECK (scope = 'global'),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        title TEXT NOT NULL,
        title_source TEXT NOT NULL DEFAULT 'default',
        scope TEXT NOT NULL DEFAULT 'global' CHECK (scope = 'global'),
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

      CREATE INDEX IF NOT EXISTS idx_global_events_thread_seq
        ON events(thread_id, seq);

      CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
        payload_json,
        content='events',
        content_rowid='seq'
      );

      CREATE TRIGGER IF NOT EXISTS global_events_ai AFTER INSERT ON events BEGIN
        INSERT INTO events_fts(rowid, payload_json) VALUES (new.seq, new.payload_json);
      END;

      CREATE TRIGGER IF NOT EXISTS global_events_ad AFTER DELETE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, payload_json) VALUES('delete', old.seq, old.payload_json);
      END;

      CREATE TRIGGER IF NOT EXISTS global_events_au AFTER UPDATE ON events BEGIN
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

      CREATE TABLE IF NOT EXISTS global_assets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('rule', 'skill_link', 'snippet', 'command')),
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS secret_free_templates (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('provider', 'mcp_server')),
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    ensureThreadTitleSourceColumn(this.db);
  }

  private ensureDefaultProfile(): void {
    const existing = this.getProfile(DEFAULT_PROFILE_ID);
    if (!existing) {
      this.db
        .query(
          `INSERT INTO profiles (id, name, icon, color, is_default, created_at)
           VALUES (?, ?, ?, ?, 1, ?)`,
        )
        .run(DEFAULT_PROFILE_ID, 'Default', 'user', 'honey', this.now());
    }
  }

  /** Explicitly blocks non-shareable resource kinds from entering Tier 1 `global.db`. */
  assertShareableKind(kind: string): void {
    if (NON_SHAREABLE_SET.has(kind)) {
      throw new Error(
        `Hard Non-Shareable Invariant: "${kind as NonShareableResourceKind}" cannot be stored in global.db.`,
      );
    }
  }

  // --- Profiles registry ---

  listProfiles(): Profile[] {
    const rows = this.db
      .query(
        `SELECT id, name, icon, color, is_default, created_at
         FROM profiles
         ORDER BY is_default DESC, created_at ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      icon: string;
      color: string;
      is_default: number;
      created_at: number;
    }>;
    return rows.map((r) =>
      ProfileSchema.parse({
        id: r.id,
        name: r.name,
        icon: r.icon,
        color: r.color,
        isDefault: r.is_default === 1,
        createdAt: r.created_at,
      }),
    );
  }

  getProfile(profileId: string): Profile | null {
    const row = this.db
      .query(
        `SELECT id, name, icon, color, is_default, created_at
         FROM profiles WHERE id = ?`,
      )
      .get(profileId) as {
      id: string;
      name: string;
      icon: string;
      color: string;
      is_default: number;
      created_at: number;
    } | null;
    if (!row) return null;
    return ProfileSchema.parse({
      id: row.id,
      name: row.name,
      icon: row.icon,
      color: row.color,
      isDefault: row.is_default === 1,
      createdAt: row.created_at,
    });
  }

  createProfile(input: {
    readonly id: string;
    readonly name: string;
    readonly icon?: string;
    readonly color?: string;
  }): Profile {
    const id = profileIdSchema.parse(input.id);
    const created = ProfileSchema.parse({
      id,
      name: input.name,
      icon: input.icon ?? 'user',
      color: input.color ?? 'sky',
      isDefault: false,
      createdAt: this.now(),
    });
    this.db
      .query(
        `INSERT INTO profiles (id, name, icon, color, is_default, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .run(created.id, created.name, created.icon, created.color, created.createdAt);
    return created;
  }

  deleteProfile(profileId: string): boolean {
    if (profileId === DEFAULT_PROFILE_ID) {
      throw new Error('Cannot delete the default profile.');
    }
    const res = this.db.query(`DELETE FROM profiles WHERE id = ?`).run(profileId);
    return res.changes > 0;
  }

  // --- Global settings ---

  getSetting(key: string): SettingValue | undefined {
    const row = this.db.query(`SELECT value_json FROM global_settings WHERE key = ?`).get(key) as {
      value_json: string;
    } | null;
    if (!row) return undefined;
    return settingValueSchema.parse(JSON.parse(row.value_json));
  }

  getAllSettings(): Record<string, SettingValue> {
    const rows = this.db.query(`SELECT key, value_json FROM global_settings`).all() as Array<{
      key: string;
      value_json: string;
    }>;
    const out: Record<string, SettingValue> = {};
    for (const r of rows) {
      out[r.key] = settingValueSchema.parse(JSON.parse(r.value_json));
    }
    return out;
  }

  setSetting(key: string, value: SettingValue): void {
    const validated = settingValueSchema.parse(value);
    this.db
      .query(
        `INSERT INTO global_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(validated), this.now());
  }

  deleteSetting(key: string): boolean {
    const res = this.db.query(`DELETE FROM global_settings WHERE key = ?`).run(key);
    return res.changes > 0;
  }

  // --- Global projects ---

  upsertProject(project: Omit<ScopedProjectRow, 'scope'>): ScopedProjectRow {
    this.db
      .query(
        `INSERT INTO global_projects (id, name, root_path, scope, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, 'global', ?, ?, ?)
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
    return { ...project, scope: 'global' };
  }

  getProject(projectId: string): ScopedProjectRow | null {
    const row = this.db
      .query(
        `SELECT id, name, root_path, scope, metadata_json, created_at, updated_at
         FROM global_projects WHERE id = ?`,
      )
      .get(projectId) as {
      id: string;
      name: string;
      root_path: string;
      scope: 'global';
      metadata_json: string;
      created_at: number;
      updated_at: number;
    } | null;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      scope: 'global',
      metadataJson: row.metadata_json,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listProjects(): ScopedProjectRow[] {
    const rows = this.db
      .query(
        `SELECT id, name, root_path, scope, metadata_json, created_at, updated_at
         FROM global_projects ORDER BY updated_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      root_path: string;
      scope: 'global';
      metadata_json: string;
      created_at: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      rootPath: r.root_path,
      scope: 'global',
      metadataJson: r.metadata_json,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  deleteProject(projectId: string): boolean {
    const res = this.db.query(`DELETE FROM global_projects WHERE id = ?`).run(projectId);
    return res.changes > 0;
  }

  // --- Global threads & events ---

  upsertThread(thread: Omit<ScopedThreadRow, 'scope'>): ScopedThreadRow {
    this.db
      .query(
        `INSERT INTO threads (id, project_id, title, title_source, scope, last_active_profile_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'global', ?, ?, ?)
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
    return { ...thread, scope: 'global' };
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
      scope: 'global';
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
      scope: 'global',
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
      scope: 'global';
      last_active_profile_id: string;
      created_at: number;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      title: r.title,
      titleSource: r.title_source,
      scope: 'global',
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

  // --- Global assets & secret-free templates ---

  upsertAsset(asset: GlobalAssetRow): void {
    this.db
      .query(
        `INSERT INTO global_assets (id, kind, name, content, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           name = excluded.name,
           content = excluded.content,
           updated_at = excluded.updated_at`,
      )
      .run(asset.id, asset.kind, asset.name, asset.content, asset.updatedAt);
  }

  listAssets(kind?: GlobalAssetRow['kind']): GlobalAssetRow[] {
    const rows = (
      kind
        ? this.db
            .query(
              `SELECT id, kind, name, content, updated_at FROM global_assets WHERE kind = ? ORDER BY updated_at DESC`,
            )
            .all(kind)
        : this.db
            .query(
              `SELECT id, kind, name, content, updated_at FROM global_assets ORDER BY updated_at DESC`,
            )
            .all()
    ) as Array<{
      id: string;
      kind: GlobalAssetRow['kind'];
      name: string;
      content: string;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      content: r.content,
      updatedAt: r.updated_at,
    }));
  }

  upsertSecretFreeTemplate(
    id: string,
    kind: 'provider' | 'mcp_server',
    payload: Record<string, unknown>,
  ): SecretFreeTemplateRow {
    assertNoSecretKeys(payload);
    const payloadJson = JSON.stringify(payload);
    const updatedAt = this.now();
    this.db
      .query(
        `INSERT INTO secret_free_templates (id, kind, payload_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      )
      .run(id, kind, payloadJson, updatedAt);
    return { id, kind, payloadJson, updatedAt };
  }

  listSecretFreeTemplates(kind?: 'provider' | 'mcp_server'): SecretFreeTemplateRow[] {
    const rows = (
      kind
        ? this.db
            .query(
              `SELECT id, kind, payload_json, updated_at FROM secret_free_templates WHERE kind = ? ORDER BY updated_at DESC`,
            )
            .all(kind)
        : this.db
            .query(
              `SELECT id, kind, payload_json, updated_at FROM secret_free_templates ORDER BY updated_at DESC`,
            )
            .all()
    ) as Array<{
      id: string;
      kind: 'provider' | 'mcp_server';
      payload_json: string;
      updated_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      payloadJson: r.payload_json,
      updatedAt: r.updated_at,
    }));
  }

  // --- App boot state (`last_active_profile_id`, self-healing to 'default') ---

  getLastActiveProfileId(): string {
    const row = this.db
      .query(`SELECT value FROM app_boot_state WHERE key = 'last_active_profile_id'`)
      .get() as { value: string } | null;
    if (!row) return DEFAULT_PROFILE_ID;
    const exists = this.getProfile(row.value);
    if (!exists) {
      this.setLastActiveProfileId(DEFAULT_PROFILE_ID);
      return DEFAULT_PROFILE_ID;
    }
    return row.value;
  }

  setLastActiveProfileId(profileId: string): void {
    const safeId = profileIdSchema.parse(profileId);
    this.db
      .query(
        `INSERT INTO app_boot_state (key, value, updated_at)
         VALUES ('last_active_profile_id', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(safeId, this.now());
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
