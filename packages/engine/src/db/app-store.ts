import type { Database } from 'bun:sqlite';

/** Synchronous store for `app_setting`, `app_secret` and `new_session_draft` (runs inside the SQLite worker). */
export interface AppStore {
  listSetting(input: { readonly key: string }): { scope: string; json: string }[];
  /** `json: null` removes the row. */
  putSetting(input: {
    readonly key: string;
    readonly scope: string;
    readonly json: string | null;
  }): null;
  putSecret(input: { readonly id: string; readonly blob: Uint8Array }): null;
  getSecret(input: { readonly id: string }): Uint8Array | null;
  listSecrets(input: { readonly prefix: string }): string[];
  deleteSecrets(input: { readonly ids: readonly string[] }): null;
  /** Newest first. */
  listDrafts(input: { readonly limit: number }): { json: string }[];
  putDraft(input: { readonly id: string; readonly json: string; readonly updatedAt: number }): null;
  deleteDraft(input: { readonly id: string }): null;
}

/**
 * @primitive AppStore
 * @invariants
 * - `app_setting` holds one JSON object per (key, project root); an empty scope is the app-wide value.
 * - `app_secret` holds ciphertext only (`EngineSecretStore`). It is left out of backups.
 * - `new_session_draft` holds one JSON row per unsent new session (`attachDrafts`).
 * - No validation here: `AppSettingsService`, `EngineSecretStore` and `attachDrafts` are the only callers.
 * @consumers `sqlite-worker.ts` (`appOp`)
 */
export function createAppStore(db: Database, now: () => number = Date.now): AppStore {
  const list = db.query<{ scope: string; json: string }, [string]>(
    'SELECT scope, json FROM app_setting WHERE key = ?1',
  );
  const put = db.query<never, [string, string, string, number]>(
    `INSERT INTO app_setting (key, scope, json, updated_at) VALUES (?1, ?2, ?3, ?4)
ON CONFLICT(key, scope) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
  );
  const drop = db.query<never, [string, string]>(
    'DELETE FROM app_setting WHERE key = ?1 AND scope = ?2',
  );
  const putSecret = db.query<never, [string, Uint8Array, number]>(
    `INSERT INTO app_secret (id, blob, updated_at) VALUES (?1, ?2, ?3)
ON CONFLICT(id) DO UPDATE SET blob = excluded.blob, updated_at = excluded.updated_at`,
  );
  const getSecret = db.query<{ blob: Uint8Array }, [string]>(
    'SELECT blob FROM app_secret WHERE id = ?1',
  );
  const listSecrets = db.query<{ id: string }, [string]>(
    'SELECT id FROM app_secret WHERE substr(id, 1, length(?1)) = ?1 ORDER BY id',
  );
  const dropSecret = db.query<never, [string]>('DELETE FROM app_secret WHERE id = ?1');
  const listDrafts = db.query<{ json: string }, [number]>(
    'SELECT json FROM new_session_draft ORDER BY updated_at DESC, id LIMIT ?1',
  );
  const putDraft = db.query<never, [string, string, number]>(
    `INSERT INTO new_session_draft (id, json, updated_at) VALUES (?1, ?2, ?3)
ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
  );
  const dropDraft = db.query<never, [string]>('DELETE FROM new_session_draft WHERE id = ?1');
  return {
    listDrafts: ({ limit }) => listDrafts.all(limit),
    putDraft({ id, json, updatedAt }) {
      putDraft.run(id, json, updatedAt);
      return null;
    },
    deleteDraft({ id }) {
      dropDraft.run(id);
      return null;
    },
    listSetting: ({ key }) => list.all(key),
    putSetting({ key, scope, json }) {
      if (json === null) drop.run(key, scope);
      else put.run(key, scope, json, now());
      return null;
    },
    putSecret({ id, blob }) {
      putSecret.run(id, blob, now());
      return null;
    },
    getSecret: ({ id }) => getSecret.get(id)?.blob ?? null,
    listSecrets: ({ prefix }) => listSecrets.all(prefix).map((row) => row.id),
    deleteSecrets({ ids }) {
      db.transaction(() => {
        for (const id of ids) dropSecret.run(id);
      })();
      return null;
    },
  };
}
