import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { checkHarnessesAtStart } from '../src/acp/custom-harnesses';
import { HarnessRegistry } from '../src/acp/registry';
import { createAcpStore } from '../src/db/acp-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';

const OPTIONS = {
  resolveBinary: (candidate: string) => (candidate === 'mine.exe' ? 'C:\\mine.exe' : null),
  runVersion: async () => 'mine 1.2.3',
};

test('a custom harness added earlier can be used after a restart', async () => {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  const store = createAcpStore(db, () => 1);
  store.upsertCustomHarness({
    harnessId: 'custom:mine',
    displayName: 'Mine',
    command: 'mine.exe',
    args: ['acp'],
    envAllowlist: [],
  });

  const registry = new HarnessRegistry();
  const database = { acpOp: async <T>() => store.listCustomHarnesses() as T };
  registry.waitFor(checkHarnessesAtStart(registry, database, OPTIONS));
  await registry.checked();
  db.close();

  expect(registry.getManifest('custom:mine')?.certification).toMatchObject({
    state: 'available',
    blocker: null,
    verifiedVersion: '1.2.3',
  });
  expect(registry.resolveLaunchable('custom:mine').args).toEqual(['acp']);
});

test('the built-in harnesses are still checked when the database cannot be read', async () => {
  const registry = new HarnessRegistry();
  const database = { acpOp: () => Promise.reject(new Error('closed')) };
  const outcomes = await checkHarnessesAtStart(registry, database, OPTIONS);
  expect(outcomes).toHaveLength(registry.list().length);
});
