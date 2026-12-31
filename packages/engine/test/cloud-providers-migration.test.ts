import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { BUILTIN_PROVIDERS } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { m0047CloudProviders } from '../src/db/migrations/0047-cloud-providers';
import { MIGRATIONS } from '../src/db/migrations/index';

const rows = (db: Database) =>
  db
    .query<Record<string, unknown>, []>(
      `SELECT provider_id AS id, access_mode AS mode, available, enabled, unavailable_reason AS reason,
              use_with AS useWith, use_withs_json AS useWiths
       FROM provider_config ORDER BY provider_id`,
    )
    .all();

test('v47 hands the stored Bedrock and Vertex rows to OpenCode, still switched off', () => {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS.slice(0, 46));
  const add = (id: string, kind: string) =>
    db.run(
      `INSERT INTO provider_config (provider_id, display_name, kind, compatibility, base_url,
         models_endpoint, access_mode, account_alias, enabled, available, unavailable_reason, updated_at)
       VALUES (?1, ?1, ?2, 'cloud-iam', 'https://example.com', '/m', 'cloud_iam_unavailable', 'x', 0, 0,
         'auth_outside_policy', 0)`,
      [id, kind],
    );
  for (const id of ['bedrock', 'vertex', 'other']) add(id, 'builtin');
  const before = rows(db).find((row) => row.id === 'other');

  m0047CloudProviders.up(db);
  for (const id of ['bedrock', 'vertex']) {
    expect(rows(db).find((row) => row.id === id)).toEqual({
      id,
      mode: 'subscription',
      available: 1,
      enabled: 0,
      reason: null,
      useWith: 'opencode',
      useWiths: '["opencode"]',
    });
  }
  expect(rows(db).find((row) => row.id === 'other')).toEqual(before);

  // The cloud providers that only exist since v47 go again.
  const known = (rows(db).map((row) => row.id) as string[]).sort();
  for (const provider of BUILTIN_PROVIDERS.filter((p) => p.compatibility === 'cloud-iam')) {
    if (!known.includes(provider.providerId)) add(provider.providerId, 'builtin');
  }
  m0047CloudProviders.down(db);
  expect(rows(db).map((row) => row.id)).toEqual(known);
  expect(rows(db).find((row) => row.id === 'vertex')).toMatchObject({
    mode: 'cloud_iam_unavailable',
    available: 0,
    reason: 'auth_outside_policy',
  });
  db.close();
});
