import type { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { rawMemoryDb } from './helpers/db';

const BEFORE = MIGRATIONS.filter((migration) => migration.version < 50);
const UP_TO_V50 = MIGRATIONS.filter((migration) => migration.version <= 50);

function addRole(db: Database, id: string, role: Record<string, unknown>): void {
  db.query(
    `INSERT INTO subagent_profiles
       (profile_id, name, role, role_kind, harness_id, provider_id, model_id, workspace_mode, profile_json, updated_at)
     VALUES (?1, ?1, 'r', 'custom', ?2, ?3, 'm', 'read_only', ?4, 0)`,
  ).run(id, String(role.harnessId), String(role.providerId), JSON.stringify({ id, ...role }));
}

function addApi(db: Database, id: string, harnessId: string, enabled: 0 | 1): void {
  db.query(
    `INSERT INTO provider_config
       (provider_id, display_name, kind, compatibility, base_url, models_endpoint, access_mode,
        account_alias, enabled, available, updated_at, use_with, use_withs_json)
     VALUES (?1, ?1, 'builtin', 'native', '', '', 'api_key', '', ?3, 1, 0, ?2, ?4)`,
  ).run(id, harnessId, enabled, JSON.stringify([harnessId]));
}

/** Provider of each role after v50, from the column and from the stored profile. */
function providers(db: Database): Record<string, string> {
  const rows = db
    .query<{ profile_id: string; provider_id: string; json: string }, []>(
      `SELECT profile_id, provider_id, json_extract(profile_json, '$.providerId') AS json
       FROM subagent_profiles ORDER BY profile_id`,
    )
    .all();
  for (const row of rows) expect(row.json).toBe(row.provider_id);
  return Object.fromEntries(rows.map((row) => [row.profile_id, row.provider_id]));
}

const imported = { harnessId: 'claude-code', providerId: 'anthropic', modelId: 'sonnet' };
const sourcePath = '.claude/agents/a.md';

describe('migration v50: sign-in of imported roles', () => {
  test('imported roles move to the sign-in, picked ones stay', () => {
    const db = rawMemoryDb();
    runMigrations(db, BEFORE);
    addRole(db, 'claude', { ...imported, sourcePath });
    const cursorPath = '.cursor/agents/a.md';
    addRole(db, 'cursor', {
      harnessId: 'cursor-agent',
      providerId: 'cursor',
      sourcePath: cursorPath,
    });
    addRole(db, 'opencode', {
      harnessId: 'opencode',
      providerId: 'mistral',
      modelId: 'mistral/large',
      sourcePath: '.opencode/agent/a.md',
    });
    addRole(db, 'other', { ...imported, providerId: 'openrouter', sourcePath });
    addRole(db, 'picked', imported);
    addRole(db, 'repicked', { harnessId: 'codex', providerId: 'openai', sourcePath });
    addRole(db, 'own-file', { ...imported, sourcePath: '.usagii/agents/a.md' });
    addRole(db, 'implement', { ...imported, harnessId: 'inherit' });
    expect(runMigrations(db, UP_TO_V50)).toEqual([50]);
    expect(providers(db)).toEqual({
      claude: 'default',
      cursor: 'default',
      implement: 'default',
      opencode: 'default',
      other: 'openrouter',
      'own-file': 'anthropic',
      picked: 'anthropic',
      repicked: 'openai',
    });
  });

  test('an imported role that ran on the API provider keeps it', () => {
    for (const [harnessId, enabled, expected] of [
      ['claude-code', 1, 'anthropic'],
      ['claude-code', 0, 'default'],
      ['opencode', 1, 'default'],
    ] as const) {
      const db = rawMemoryDb();
      runMigrations(db, BEFORE);
      addApi(db, 'anthropic', harnessId, enabled);
      addRole(db, 'claude', { ...imported, sourcePath });
      runMigrations(db, UP_TO_V50);
      expect(providers(db)).toEqual({ claude: expected });
    }
  });

  test('a broken role is left alone', () => {
    const db = rawMemoryDb();
    runMigrations(db, BEFORE);
    addRole(db, 'broken', { ...imported, sourcePath });
    db.run("UPDATE subagent_profiles SET profile_json = '{'");
    expect(runMigrations(db, UP_TO_V50)).toEqual([50]);
  });
});
