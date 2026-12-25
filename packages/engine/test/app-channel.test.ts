import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { AppSettingKey, Message } from '@usagii/shared';
import { APP_SETTINGS, appSettingDef } from '@usagii/shared';
import { HostBridge } from '../src/app/host';
import { AppError, AppRouter } from '../src/app/router';
import { EngineSecretStore, memoryKeychain } from '../src/app/secrets';
import { AppSettingsService, type AppStoreWorker, projectScope } from '../src/app/settings';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';
import { m0042NewSessionDrafts } from '../src/db/migrations/0042-new-session-drafts';

function memoryWorker(): { worker: AppStoreWorker; db: Database } {
  const db = new Database(':memory:');
  m0040AppSettings.up(db);
  m0042NewSessionDrafts.up(db);
  const store = createAppStore(db);
  return {
    db,
    worker: {
      async appOp<T>(method: string, input?: unknown): Promise<T> {
        return store[method as keyof AppStore](input as never) as T;
      },
    },
  };
}

describe('app router', () => {
  test('refuses unknown methods and bad params with stable codes', async () => {
    const router = new AppRouter();
    new HostBridge(router);
    const send = (method: string, params: Record<string, unknown>) =>
      router.handleMessage({ v: 1, id: 'm1', type: 'app.call', payload: { method, params } });
    expect(await send('nope.nope', {})).toMatchObject({
      type: 'error',
      payload: { code: 'unknown_method' },
    });
    expect(await send('host.reply', { requestId: 1 })).toMatchObject({
      type: 'error',
      payload: { code: 'invalid_params' },
    });
  });

  test('hides the text of unexpected failures and times out a stuck handler', async () => {
    const router = new AppRouter(20);
    router.handle('host.reply', () => {
      throw new Error('C:\\secret\\path');
    });
    router.handle('host.notice', () => new Promise(() => undefined));
    const failed = await router.handleMessage({
      v: 1,
      id: 'm1',
      type: 'app.call',
      payload: { method: 'host.reply', params: { requestId: 'r', ok: true } },
    });
    expect(failed).toMatchObject({ type: 'error', payload: { code: 'failed', message: '' } });
    await expect(router.call('host.notice', { kind: 'x', data: {} })).rejects.toThrow('timeout');
  });
});

describe('host bridge', () => {
  test('resolves with the answer, rejects with the host code, and times out', async () => {
    const router = new AppRouter();
    const host = new HostBridge(router);
    const seen: Message[] = [];
    router.subscribe((msg) => seen.push(msg));
    const answer = (index: number, reply: object) => {
      const msg = seen[index] as Extract<Message, { type: 'app.event' }>;
      const { requestId } = msg.payload.data as { requestId: string };
      return router.call('host.reply', { requestId, ...reply });
    };
    const first = host.request('host.ping');
    await answer(0, { ok: true, value: { pong: true } });
    expect(await first).toEqual({ pong: true });
    const second = host.request('host.ping');
    second.catch(() => undefined);
    await answer(1, { ok: false, code: 'denied' });
    await expect(second).rejects.toThrow('host_denied');
    await expect(host.request('host.ping', {}, { timeoutMs: 5 })).rejects.toThrow('host_timeout');
  });
});

describe('app settings', () => {
  test('rejects an unknown key', async () => {
    const router = new AppRouter();
    new AppSettingsService(memoryWorker().worker, router);
    await expect(router.call('settings.get', { key: 'nothingHere' })).rejects.toBeInstanceOf(
      AppError,
    );
  });

  test('every document parses its own defaults and names real project fields', () => {
    for (const name of Object.keys(APP_SETTINGS)) {
      const def = appSettingDef(name as AppSettingKey);
      const parsed = def.schema.safeParse(def.defaults);
      expect({ name, ok: parsed.success }).toEqual({ name, ok: true });
      for (const field of def.projectFields)
        expect(Object.keys(def.defaults as object)).toContain(field);
    }
  });

  test('project roots match without case or trailing slash on Windows', () => {
    const stored = { value: {}, projects: { 'C:\\Repo': {} } };
    expect(projectScope('c:/repo/', stored)).toBe('C:\\Repo');
    expect(projectScope('/home/A', { value: {}, projects: { '/home/a': {} } })).toBe('/home/A');
  });
});

describe('secret store', () => {
  test('stores ciphertext only, bound to its id', async () => {
    const { worker, db } = memoryWorker();
    const chain = memoryKeychain();
    const store = new EngineSecretStore(worker, chain);
    await store.set('mcp:a:KEY', 'hunter2-hunter2');
    expect(await store.get('mcp:a:KEY')).toBe('hunter2-hunter2');
    const row = db.query<{ blob: Uint8Array }, []>('SELECT blob FROM app_secret').get();
    expect(Buffer.from(row?.blob ?? []).toString('latin1')).not.toContain('hunter2');
    db.run("UPDATE app_secret SET id = 'mcp:b:KEY'");
    expect(await store.get('mcp:b:KEY')).toBeNull();
    // Another computer (no key) can't read it either.
    const elsewhere = new EngineSecretStore(worker, memoryKeychain());
    expect(await elsewhere.get('mcp:b:KEY')).toBeNull();
  });

  test('removes everything under an owner and fails closed without a key store', async () => {
    const { worker } = memoryWorker();
    const store = new EngineSecretStore(worker, memoryKeychain());
    await store.set('mcp:a:ONE', '1');
    await store.set('mcp:a:TWO', '2');
    await store.set('mcp:ab:ONE', '3');
    await store.deleteAll('mcp:a:');
    expect(await store.ids('mcp:')).toEqual(['mcp:ab:ONE']);
    const broken = new EngineSecretStore(worker, {
      ...memoryKeychain(),
      get: () => Promise.reject(new Error('locked')),
    });
    await expect(broken.set('mcp:a:ONE', '1')).rejects.toThrow('secret_store_unavailable');
  });
});
