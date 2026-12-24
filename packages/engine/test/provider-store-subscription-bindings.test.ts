import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProviderStore } from '../src/db/provider-store';

function setBindings(db: Database, id: string, useWith: string, useWiths: string): void {
  db.run('UPDATE provider_config SET use_with = ?2, use_withs_json = ?3 WHERE provider_id = ?1', [
    id,
    useWith,
    useWiths,
  ]);
}

describe('provider store: subscription bindings', () => {
  test('a subscription saved with a non-official harness reads as bound to its official CLI', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const store = createProviderStore(db, () => 2);
    store.seedDefaults();
    // Rows saved before the official-harness rule could hold any registered harness.
    setBindings(db, 'chatgpt-subscription', 'gemini-cli', '["gemini-cli"]');
    setBindings(db, 'claude-subscription', 'opencode', '["opencode","claude-code"]');

    const byId = new Map(store.listProviders().map((p) => [p.providerId, p]));
    expect(byId.get('chatgpt-subscription')?.useWiths).toEqual(['codex']);
    expect(byId.get('chatgpt-subscription')?.useWith).toBe('codex');
    expect(byId.get('claude-subscription')?.useWiths).toEqual(['claude-code']);
    expect(byId.get('claude-subscription')?.useWith).toBe('claude-code');
  });

  test('API-key providers keep their saved bindings', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const store = createProviderStore(db, () => 2);
    store.seedDefaults();
    setBindings(db, 'openai', 'opencode', '["opencode","codex"]');
    const openai = store.listProviders().find((p) => p.providerId === 'openai');
    expect(openai?.useWiths).toEqual(['opencode', 'codex']);
  });

  test('a plan keeps the partners its vendor allows, and falls back to its own CLI only', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const store = createProviderStore(db, () => 2);
    store.seedDefaults();
    const read = () =>
      store.listProviders().find((p) => p.providerId === 'chatgpt-subscription')?.useWiths;
    setBindings(db, 'chatgpt-subscription', 'codex', '["codex","opencode","cline"]');
    expect(read()).toEqual(['codex', 'opencode']);
    // Allowed by the vendor, but not something Usagii can check or run.
    setBindings(db, 'chatgpt-subscription', 'hermes', '["hermes"]');
    expect(read()).toEqual(['codex']);
  });

  test('upgrading to v39 never switches on a partner an old row happened to name', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(
      db,
      MIGRATIONS.filter((m) => m.version < 39),
    );
    const store = createProviderStore(db, () => 2);
    store.seedDefaults();
    setBindings(db, 'chatgpt-subscription', 'opencode', '["opencode","codex"]');
    setBindings(db, 'github-copilot', 'opencode', '["opencode"]');
    setBindings(db, 'openai', 'opencode', '["opencode"]');
    store.setProviderEnabled({ providerId: 'chatgpt-subscription', enabled: false });
    runMigrations(db, MIGRATIONS);

    const byId = new Map(store.listProviders().map((p) => [p.providerId, p]));
    expect(byId.get('chatgpt-subscription')?.useWiths).toEqual(['codex']);
    expect(byId.get('chatgpt-subscription')?.enabled).toBe(false);
    expect(byId.get('github-copilot')?.useWiths).toEqual(['copilot-cli']);
    expect(byId.get('openai')?.useWiths).toEqual(['opencode']);
  });
});
