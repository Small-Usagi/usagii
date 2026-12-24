import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { HarnessRegistry } from '../src/acp/registry';
import { createAcpStore } from '../src/db/acp-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';

const MINE = {
  harnessId: 'custom:mine',
  displayName: 'Mine',
  command: 'mine.exe',
  args: [],
  envAllowlist: [],
};

test('removing a custom harness forgets it in the database and the registry, never a built-in', () => {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  const store = createAcpStore(db, () => 1);
  store.upsertCustomHarness(MINE);
  store.removeCustomHarness('custom:mine');
  expect(store.listCustomHarnesses()).toEqual([]);
  db.close();

  const registry = new HarnessRegistry();
  const builtins = registry.list().length;
  registry.upsertCustomHarness(MINE);
  registry.removeCustomHarness('custom:mine');
  registry.removeCustomHarness('claude-code');
  expect(registry.getManifest('custom:mine')).toBeUndefined();
  expect(registry.list()).toHaveLength(builtins);
});
