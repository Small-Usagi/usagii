import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  decodeMessage,
  encodeMessage,
  type FetchModelsDiff,
  MAX_LIST_MODELS,
  type ModelRouteRecord,
  makeModelRouteId,
  PROTOCOL_VERSION,
  PROVIDERS_WITHOUT_MODEL_LIST,
  type ProviderRecord,
  providerRecordSchema,
} from '@usagii/shared';
import { LocalCache, type LocalCacheBackend } from '../src/cache/local-cache';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProviderStore } from '../src/db/provider-store';
import { AgentModels, type AgentModelsOptions } from '../src/providers/agent-models';
import { type BackupList, backupLists } from '../src/providers/backup-lists';
import { fetchProviderModels } from '../src/providers/discovery';
import { type ListedModel, ModelFacts } from '../src/providers/model-facts';
import { ModelLists } from '../src/providers/model-lists';
import { ModelListRefresher } from '../src/providers/model-refresh';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'usagii-lists-'));
  roots.push(root);
  return root;
};
const provider = (id: string): ProviderRecord => {
  const found = BUILTIN_PROVIDERS.find((entry) => entry.providerId === id);
  if (!found) throw new Error(id);
  return found;
};
const shipped = (id: string): ModelRouteRecord[] =>
  BUILTIN_PROVIDER_MODELS.filter((model) => model.providerId === id);
const listed = (modelId: string, contextWindow: number | null = 8_000): ListedModel => ({
  modelId,
  displayName: modelId.toUpperCase(),
  contextWindow,
  capabilities: {
    images: 'supported',
    tools: 'supported',
    reasoningEffort: 'unknown',
    cacheControl: 'unknown',
  },
});
const saved = (
  providerId: string,
  modelId: string,
  over: Partial<ModelRouteRecord> = {},
): ModelRouteRecord => ({
  ...listed(modelId),
  routeId: makeModelRouteId('direct-api', providerId, modelId),
  harnessId: 'direct-api',
  providerId,
  hidden: false,
  favorite: false,
  lastUsedAt: null,
  retired: false,
  provenance: 'discovered',
  ...over,
});
const live = (models: readonly ModelRouteRecord[]) =>
  models.filter((model) => !model.retired).map((model) => model.modelId);
const answer =
  (body: unknown, status = 200) =>
  async () => ({
    ok: status < 400,
    status,
    bodyText: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
const backup =
  (complete: boolean, ...models: ListedModel[]) =>
  async (): Promise<BackupList> => ({
    models,
    complete,
    failed: models.length === 0,
  });
const read = (
  id: string,
  fetchFn: ReturnType<typeof answer>,
  existingModels: readonly ModelRouteRecord[] = [],
  from = backup(false, listed('from-backup')),
) =>
  fetchProviderModels(provider(id), {
    fetchFn,
    existingModels,
    backup: from,
    getCredential: () => 'key',
  });

describe('the list of one provider', () => {
  test('every shape a provider answers in is read', async () => {
    const entries = [{ id: 'a' }, { id: 'b' }];
    for (const body of [entries, { data: entries }, { models: entries }]) {
      const { diff, models } = await read('groq', answer(body));
      expect(diff).toMatchObject({ ok: true, added: ['a', 'b'] });
      expect(live(models)).toEqual(['a', 'b']);
    }
  });

  test('its own list wins, and models.dev only fills in what it leaves open', async () => {
    const { models } = await read(
      'groq',
      answer({ data: [{ id: 'a' }] }),
      [],
      backup(false, listed('a', 131_072), listed('not-for-this-key')),
    );
    expect(live(models)).toEqual(['a']);
    expect(models[0]).toMatchObject({
      displayName: 'A',
      contextWindow: 131_072,
      provenance: 'discovered',
      capabilities: { tools: 'supported' },
    });
  });

  test('a list that fails is made up for once, and replaced by the real one later', async () => {
    for (const failed of [
      answer('', 404),
      answer('', 500),
      answer('<html>'),
      answer({ data: [] }),
    ]) {
      const first = await read('groq', failed);
      expect(first.diff).toMatchObject({ ok: true, added: ['from-backup'] });
      // Only an address without a list is left alone for the full six hours.
      expect(first.diff.errorCode === null).toBe((await failed()).status === 404);
      const later = await read('groq', answer({ data: [{ id: 'real' }] }), first.models);
      expect(live(later.models)).toEqual(['real']);
      // The provider has answered before, so its list stays through a failure.
      const down = await read('groq', failed, later.models);
      expect(down.diff.ok).toBe(false);
      expect(live(down.models)).toEqual(['real']);
    }
  });

  test('a refused key says so and shows no models it could not use', async () => {
    const { diff, models } = await read('groq', answer('', 401));
    expect(diff).toMatchObject({ ok: false, errorCode: 'auth_failed' });
    expect(models).toEqual([]);
  });

  test('a custom endpoint is asked at the usual addresses, on its own host only', async () => {
    const custom = (baseUrl: string, modelsEndpoint: string): ProviderRecord => ({
      ...provider('openkodo'),
      providerId: 'custom:mine',
      kind: 'custom',
      baseUrl,
      modelsEndpoint,
    });
    const at = async (target: ProviderRecord, answers: Record<string, unknown>) => {
      const asked: string[] = [];
      const { diff } = await fetchProviderModels(target, {
        getCredential: () => 'key',
        fetchFn: async (url) => {
          asked.push(url);
          const body = answers[new URL(url).pathname];
          const status = typeof body === 'number' ? body : body === undefined ? 404 : 200;
          return answer(status === 200 ? body : '', status)();
        },
      });
      for (const url of asked) expect(new URL(url).host).toBe(new URL(target.baseUrl).host);
      return { diff, asked };
    };
    const versioned = custom('https://ai.example.com/api/v3', '/api/v3/v1/models');
    const found = await at(versioned, { '/api/v3/models': { data: [{ id: 'a' }] } });
    expect(found.diff).toMatchObject({ ok: true, added: ['a'] });
    expect(found.asked).toHaveLength(2);

    const plain = custom('https://ai.example.com', '/v1/models');
    for (const [path, body] of [
      ['/models', ['a']],
      ['/openai/v1/models', [{ id: 'a' }]],
      ['/api/tags', { models: [{ name: 'a', model: 'a' }] }],
    ] as const) {
      // A website answers every address with a page.
      const site = { '/v1/models': '<html>', [path]: body };
      expect((await at(plain, site)).diff, path).toMatchObject({ ok: true, added: ['a'] });
    }

    const none = await at(plain, {});
    expect(none.diff).toMatchObject({ ok: false, errorCode: 'no_list' });
    expect(new Set(none.asked).size).toBe(none.asked.length);
    // A refused key or a server that is down is the same at every address.
    for (const [status, errorCode] of [
      [401, 'auth_failed'],
      [500, 'fetch_failed'],
    ] as const) {
      const failed = await at(plain, { '/v1/models': status });
      expect(failed.diff).toMatchObject({ ok: false, errorCode });
      expect(failed.asked).toHaveLength(1);
    }
    // A doubled slash would make "//other.example/models" of it, which is another host.
    const doubled = await at(custom('https://ai.example.com//other.example', '/v1/models'), {});
    expect(doubled.asked.length).toBeGreaterThan(1);
    // An address that is no list doesn't hide that the key is refused at the next.
    const refused = await at(plain, { '/v1/models': '<html>', '/models': 401 });
    expect(refused.diff.errorCode).toBe('auth_failed');
    // A provider with a documented address is asked there only.
    expect((await at({ ...provider('groq') }, {})).asked).toHaveLength(1);
  });

  test('before a key is saved nothing is asked for', async () => {
    const asked = () => Promise.reject(new Error('asked'));
    for (const id of ['groq', 'openrouter', 'alibaba-coding-plan', 'factory', 'deploy']) {
      const { diff, models } = await fetchProviderModels(provider(id), {
        fetchFn: asked,
        backup: asked,
        getCredential: () => undefined,
      });
      expect(diff, id).toMatchObject({ ok: false, errorCode: 'key_required' });
      expect(models, id).toEqual([]);
    }
  });

  test('without any list the reason comes back', async () => {
    const { diff } = await read('groq', answer({ data: [] }), [], backup(false));
    expect(diff).toMatchObject({ ok: false, errorCode: 'empty_list' });
  });

  test('a model the user added or hid stays as it is', async () => {
    const mine = saved('groq', 'mine', { provenance: 'user_override' });
    const hidden = saved('groq', 'a', { hidden: true });
    const { models } = await read('groq', answer({ data: [{ id: 'a' }] }), [mine, hidden]);
    expect(live(models)).toEqual(['a', 'mine']);
    expect(models.find((model) => model.modelId === 'a')?.hidden).toBe(true);
  });

  test('what is known by now replaces what was unknown, and counts as a change', async () => {
    const unknown = { ...listed('a').capabilities, images: 'unknown', tools: 'unknown' } as const;
    const list = answer({ data: [{ id: 'a' }] });
    const known = {
      ...listed('a'),
      capabilities: { ...listed('a').capabilities, maxOutputTokens: 9 },
    };
    const prior = saved('groq', 'a', { capabilities: unknown });
    const first = await read('groq', list, [prior], backup(false, known));
    expect(first.diff.changed).toEqual(['a']);
    expect(first.models[0]?.capabilities).toEqual(known.capabilities);
    const again = await read('groq', list, first.models, backup(false, known));
    expect(again.diff.changed).toEqual([]);
    const mine = saved('groq', 'a', { capabilities: unknown, provenance: 'user_override' });
    const kept = await read('groq', list, [mine], backup(false, known));
    expect(kept.models[0]?.capabilities).toMatchObject({ images: 'unknown', tools: 'unknown' });
  });

  test('a provider without a list says so when the place it comes from fails', async () => {
    const at = (from: () => Promise<BackupList>) => read('factory', answer([]), [], from);
    expect((await at(backup(true))).diff).toMatchObject({ ok: false, errorCode: 'no_list' });
    const none = async (): Promise<BackupList> => ({ models: [], complete: true, failed: false });
    expect((await at(none)).diff).toMatchObject({ ok: true, errorCode: null });
  });

  test('a saved model stays while nothing is known about it but its name', async () => {
    const prior = ['kept', 'gone'].map((id) =>
      saved('vercel-token-pass', id, { provenance: 'catalog' }),
    );
    const { diff } = await read('vercel-token-pass', answer([]), prior, async () => ({
      models: [listed('new')],
      complete: true,
      unread: new Set(['kept']),
      failed: false,
    }));
    expect(diff).toMatchObject({ added: ['new'], retired: ['gone'] });
  });

  test('one odd entry does not spoil the rest', async () => {
    const { models } = await read(
      'groq',
      answer({ data: [{ id: 'x'.repeat(5_000) }, null, { id: 'a', name: 'n'.repeat(500) }] }),
    );
    expect(live(models)).toEqual(['a']);
    expect(models[0]?.displayName).toHaveLength(128);
  });

  test('a provider without a list of its own is never asked and gets the newer models', async () => {
    const id = 'alibaba-coding-plan';
    expect(PROVIDERS_WITHOUT_MODEL_LIST.has(id)).toBe(true);
    const asked = () => Promise.reject(new Error('asked'));
    const { diff, models } = await read(id, asked, shipped(id));
    expect(diff).toMatchObject({ ok: true, errorCode: null, added: ['from-backup'], retired: [] });
    expect(live(models)).toEqual(expect.arrayContaining(shipped(id).map((m) => m.modelId)));
    // models.dev dropped it again.
    const next = await read(id, asked, models, backup(false, listed('newer')));
    expect(next.diff).toMatchObject({ added: ['newer'], retired: ['from-backup'] });
  });

  test('a list that was cut off retires nothing', async () => {
    const page = (count: number) =>
      answer({ data: Array.from({ length: count }, (_, at) => ({ id: `m-${at}` })) });
    const old = [saved('groq', 'gone')];
    expect((await read('groq', page(MAX_LIST_MODELS), old)).diff.retired).toEqual(['gone']);
    const { diff } = await read('groq', page(MAX_LIST_MODELS + 1), old);
    expect(diff.ok).toBe(true);
    expect(diff.retired).toEqual([]);
  });

  test('a complete list retires the shipped models that are not on it', async () => {
    const old = shipped('vercel-token-pass');
    const { diff } = await read(
      'vercel-token-pass',
      () => Promise.reject(new Error('asked')),
      old,
      backup(true, listed('new/model')),
    );
    expect(diff.added).toEqual(['new/model']);
    expect(diff.retired).toEqual(old.map((model) => model.modelId));
  });
});

describe('where the other lists come from', () => {
  const nobody = { list: async () => [] };

  test('models.dev is downloaded once and says which chat models a provider offers', async () => {
    const clock = { now: 1 };
    const requests: Record<string, string>[] = [];
    const model = (id: string, over: object = {}) => ({
      id,
      name: id,
      limit: { context: 1_000, output: 100 },
      modalities: { input: ['text'], output: ['text'] },
      ...over,
    });
    const facts = new ModelFacts({
      file: join(newRoot(), 'facts.json'),
      now: () => clock.now,
      fetchFn: async (_url, init) => {
        requests.push(init.headers);
        if (init.headers['If-None-Match']) return new Response(null, { status: 304 });
        return Response.json(
          {
            moonshotai: {
              models: {
                a: model('kimi'),
                b: model('old', { status: 'deprecated' }),
                c: model('picture', { modalities: { input: ['text'], output: ['image'] } }),
                d: model('vectors', { type: 'embedding' }),
              },
            },
            'someone-else': { models: { a: model('x') } },
          },
          { headers: { etag: '"1"' } },
        );
      },
    });
    const ids = async (id: string) => (await facts.list(id)).map((entry) => entry.modelId);
    expect(await ids('moonshot')).toEqual(['kimi']);
    expect(await ids('someone-else')).toEqual([]);
    expect(requests).toHaveLength(1);
    clock.now += 6 * 60 * 60_000;
    await facts.refresh();
    expect(requests).toEqual([{}, { 'If-None-Match': '"1"' }]);
    expect(await ids('moonshot')).toEqual(['kimi']);
  });

  test("Vercel's page says which gateway models a Token Pass covers", async () => {
    const page = [
      '| Model | ID | Billing |',
      '| --- | --- | --- |',
      '| One | `lab/one` | `token-pass` |',
      '| Two | `lab/two` | `credits` |',
    ].join('\n');
    const facts = { list: async () => [listed('lab/one'), listed('lab/two')] };
    const from = (reply: () => Promise<Response>) =>
      backupLists({ facts, agents: nobody, fetchFn: reply })(provider('vercel-token-pass'));
    expect(await from(async () => new Response(page))).toEqual({
      models: [listed('lab/one')],
      complete: true,
      unread: new Set(),
      failed: false,
    });
    expect(await from(() => Promise.reject(new Error('offline')))).toEqual({
      models: [],
      complete: false,
      failed: true,
    });
  });

  test('a key that only works in its own harness gets the models that harness names', async () => {
    const asked: Parameters<NonNullable<AgentModelsOptions['ask']>>[] = [];
    let silent = false;
    const root = newRoot();
    const manifest = (id: string) =>
      BUILTIN_HARNESS_MANIFESTS.find((entry) => entry.harnessId === id);
    const agents = new AgentModels({
      registry: {
        checked: async () => undefined,
        getManifest: manifest,
        resolveLaunchable: (id: string) => ({
          manifest: manifest(id),
          routeConfig: {},
          binaryPath: id,
          args: [],
          envAllowlist: [],
        }),
      } as unknown as AgentModelsOptions['registry'],
      getCredential: () => 'the-key',
      folder: root,
      cwd: join(root, 'empty'),
      ask: async (...args) => {
        asked.push(args);
        if (silent) return null;
        return {
          current: 'default',
          choices: [
            { value: 'default', name: 'Default' },
            { value: 'big', name: 'Big' },
          ],
        };
      },
    });
    const from = backupLists({ facts: nobody, agents });
    for (const id of ['factory', 'amp', 'junie', 'workbuddy', 'workbuddy-cn']) {
      const list = await from(provider(id));
      expect(list.complete, id).toBe(true);
      expect(
        list.models.map((entry) => entry.modelId),
        id,
      ).toEqual(['big']);
      expect(Object.values(asked.at(-1)?.[0].env ?? {}), id).toContain('the-key');
    }
    silent = true;
    expect(await from(provider('amp'))).toMatchObject({ models: [], failed: true });
    // This one picks its model itself.
    expect(await from(provider('bob'))).toMatchObject({ models: [], failed: false });
  });
});

test('what the user did to a model while its list was on its way stays', () => {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  const store = createProviderStore(db, () => 2);
  store.seedDefaults();
  const diff: FetchModelsDiff = {
    providerId: 'groq',
    fetchedAt: 1,
    ok: true,
    errorCode: null,
    added: ['a'],
    changed: [],
    retired: [],
    preservedWorkingList: false,
  };
  const apply = (models: ModelRouteRecord[]) =>
    store.applyDiscoveredModels({
      providerId: 'groq',
      models,
      diff,
      updateConfigModels: false,
      upsertRouteModels: true,
    });
  apply([saved('groq', 'a')]);
  store.updateModelFlags({ routeId: saved('groq', 'a').routeId, hidden: true, favorite: true });
  apply([saved('groq', 'a', { contextWindow: 9_000 }), saved('groq', 'b')]);
  const groq = store.listModels().filter((model) => model.providerId === 'groq');
  expect(groq.find((model) => model.modelId === 'a')).toMatchObject({
    hidden: true,
    favorite: true,
  });
  expect(live(groq)).toContain('b');
  // Read before the user changed the model, and without it.
  const { routeId } = saved('groq', 'a');
  db.run("UPDATE provider_model SET provenance = 'user_override' WHERE route_id = ?", [routeId]);
  apply([saved('groq', 'a', { retired: true }), saved('groq', 'b')]);
  expect(live(store.listModels().filter((model) => model.providerId === 'groq'))).toContain('a');
  // One row that can't be read costs that model, not the whole list.
  db.run("UPDATE provider_model SET display_name = '' WHERE model_id = 'b'");
  const left = live(store.listModels().filter((model) => model.providerId === 'groq'));
  expect(left).toContain('a');
  expect(left).not.toContain('b');
});

test('a list as long as the one of OpenRouter gets through to the window, again and again', async () => {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  const store = createProviderStore(db, () => 2);
  store.seedDefaults();
  const ops: Record<string, (input: never) => unknown> = {
    listModels: () => store.listModels(),
    applyDiscoveredModels: (input) => store.applyDiscoveredModels(input),
  };
  const ids = Array.from({ length: 1_500 }, (_, index) => `vendor-${index % 60}/model-${index}`);
  const lists = new ModelLists({
    worker: { providerOp: async (op: string, input: never) => ops[op]?.(input) } as never,
    providers: async () => store.listProviders(),
    getCredential: () => 'key',
    fetchFn: answer({
      data: ids.map((id) => ({
        id,
        name: `Vendor: ${id}\u0007`,
        context_length: 200_000,
        description: 'x'.repeat(3_000),
      })),
    }),
  });
  for (const id of ['openrouter', 'nanogpt', 'vercel', 'openrouter']) {
    const { diff, models } = await lists.fetch(id);
    expect(diff, id).toMatchObject({ ok: true, errorCode: null });
    const sent = decodeMessage(
      encodeMessage({
        v: PROTOCOL_VERSION,
        id: 'request-1',
        type: 'provider.models.fetch.result',
        payload: { diff, models },
      }),
    );
    if (sent.type !== 'provider.models.fetch.result') throw new Error(sent.type);
    const received = sent.payload.models.filter((model) => model.providerId === id);
    expect(live(received), id).toEqual(expect.arrayContaining(ids));
  }
  // What the window reads at its next start.
  expect(live(store.listModels()).length).toBeGreaterThanOrEqual(3 * ids.length);
  for (const saved of store.listProviders()) providerRecordSchema.parse(saved);
});

test('a list is remembered for the key it was read with only', async () => {
  const rows = new Map<string, string>();
  const localCache = new LocalCache({
    backend: {
      cacheGet: async ({ cacheKey }: { cacheKey: string }) => {
        const valueJson = rows.get(cacheKey);
        return valueJson === undefined ? null : { valueJson };
      },
      cacheSet: async (input: { cacheKey: string; valueJson: string }) => {
        rows.set(input.cacheKey, input.valueJson);
      },
    } as unknown as LocalCacheBackend,
  });
  let key = 'first-key';
  let asked = 0;
  const lists = new ModelLists({
    worker: {
      providerOp: async (op: string, input: unknown) => (op === 'listModels' ? [] : input),
    } as never,
    providers: async () => [provider('groq')],
    getCredential: () => key,
    localCache,
    fetchFn: async () => {
      asked += 1;
      return answer({ data: [{ id: key }] })();
    },
  });
  expect((await lists.fetch('groq')).diff.added).toEqual(['first-key']);
  await lists.fetch('groq');
  expect(asked).toBe(1);
  key = 'second-key';
  expect((await lists.fetch('groq')).diff.added).toEqual(['second-key']);
  expect(asked).toBe(2);
  expect([...rows.keys()].join()).not.toContain('-key');
});

test('a list whose key changed on the way is read again, not saved', async () => {
  let key = 'old';
  const applied: string[][] = [];
  const lists = new ModelLists({
    worker: {
      providerOp: async (op: string, input: { diff: FetchModelsDiff }) => {
        if (op === 'listModels') return [];
        applied.push([...input.diff.added]);
        return input;
      },
    } as never,
    providers: async () => [provider('groq')],
    getCredential: () => key,
    fetchFn: async () => {
      const id = key;
      key = 'new';
      return answer({ data: [{ id }] })();
    },
  });
  expect((await lists.fetch('groq')).diff.added).toEqual(['new']);
  expect(applied).toEqual([['new']]);
});

describe('the background refresh', () => {
  const HOUR = 60 * 60_000;
  const setup = (providers: ProviderRecord[], ok = true) => {
    const clock = { now: 1 };
    const state = {
      ok,
      changed: 0,
      added: ['a'],
      errorCode: null as string | null,
      onAsk: (): void => undefined,
    };
    const asked: string[] = [];
    const refresher = new ModelListRefresher({
      lists: {
        providers: async () => providers,
        fetch: async (providerId) => {
          asked.push(providerId);
          state.onAsk();
          return {
            diff: {
              providerId,
              fetchedAt: 1,
              ok: state.ok,
              errorCode: state.ok ? state.errorCode : 'timeout',
              added: state.ok ? state.added : [],
              changed: [],
              retired: [],
              preservedWorkingList: false,
            },
            models: [],
          };
        },
      },
      onChange: () => {
        state.changed += 1;
      },
      now: () => clock.now,
      settleMs: 60_000,
    });
    const at = async (now: number) => {
      clock.now = now;
      asked.length = 0;
      await refresher.refresh();
      return [...asked];
    };
    return { refresher, state, at };
  };
  const on = (id: string, over: Partial<ProviderRecord> = {}): ProviderRecord => ({
    ...provider(id),
    enabled: true,
    hasKey: true,
    ...over,
  });

  test('asks every connected provider at start and again after six hours', async () => {
    const { refresher, state, at } = setup([
      on('groq'),
      on('mistral'),
      on('deepseek', { hasKey: false }),
      on('xai', { enabled: false }),
    ]);
    try {
      expect(await at(1)).toEqual(['groq', 'mistral']);
      expect(state.changed).toBe(1);
      expect(await at(5 * HOUR)).toEqual([]);
      state.added = [];
      expect(await at(1 + 6 * HOUR)).toEqual(['groq', 'mistral']);
      // Nothing new, so nobody has to read the lists again.
      expect(state.changed).toBe(1);
      refresher.keyArrived('groq');
      expect(await at(2 + 6 * HOUR)).toEqual(['groq']);
    } finally {
      refresher.dispose();
    }
  });

  test('a new key counts, also while the list for the old one is on its way', async () => {
    const { refresher, state, at } = setup([on('groq')]);
    try {
      for (const ok of [true, false]) {
        state.ok = ok;
        refresher.keyArrived('groq');
        state.onAsk = () => {
          state.onAsk = () => undefined;
          refresher.keyArrived('groq');
        };
        expect(await at(1)).toEqual(['groq']);
        expect(await at(1)).toEqual(['groq']);
        expect(await at(1)).toEqual([]);
      }
    } finally {
      refresher.dispose();
    }
  });

  test('downloads nothing until a provider is connected', async () => {
    let connected = false;
    let downloads = 0;
    const refresher = new ModelListRefresher({
      lists: {
        providers: async () => [
          on('groq', { hasKey: connected }),
          on('ollama', { hasKey: false, useWiths: [] }),
        ],
        fetch: () => Promise.reject(new Error('offline')),
      },
      facts: {
        refresh: async () => {
          downloads += 1;
        },
      },
      onChange: () => undefined,
      settleMs: 60_000,
    });
    try {
      await refresher.refresh();
      expect(downloads).toBe(0);
      connected = true;
      await refresher.refresh();
      expect(downloads).toBe(1);
    } finally {
      refresher.dispose();
    }
  });

  test('tries a failed list again sooner, and less often each time', async () => {
    const { refresher, state, at } = setup([on('groq')], false);
    try {
      expect(await at(0)).toEqual(['groq']);
      expect(await at(HOUR / 4 - 1)).toEqual([]);
      expect(await at(HOUR / 4)).toEqual(['groq']);
      expect(await at(HOUR / 2)).toEqual([]);
      state.ok = true;
      // Another list stood in for it, and its models count.
      state.errorCode = 'timeout';
      expect(await at((3 * HOUR) / 4)).toEqual(['groq']);
      expect(state.changed).toBe(1);
      state.errorCode = null;
      expect(await at((7 * HOUR) / 4)).toEqual(['groq']);
      expect(await at(6 * HOUR)).toEqual([]);
    } finally {
      refresher.dispose();
    }
    expect(await at(99 * HOUR)).toEqual([]);
  });
});
