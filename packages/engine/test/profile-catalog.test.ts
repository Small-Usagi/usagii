import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Message } from '@usagii/shared';
import { attachProfiles } from '../src/app/profiles';
import { AppRouter } from '../src/app/router';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ProfileCatalog } from '../src/profiles/profile-catalog';

const dirs: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-profiles-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const defaultDb = (dir: string) => join(dir, 'profiles', 'default', 'profile.db');
const work = { name: 'Work', icon: 'briefcase', color: 'sky' } as const;

function fill(dbPath: string, text = 'data'): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  writeFileSync(dbPath, text);
}

describe('ProfileCatalog', () => {
  test('an existing install opens unchanged as Default and nothing is written', () => {
    const dir = root();
    fill(defaultDb(dir));
    const catalog = new ProfileCatalog(defaultDb(dir));
    expect(catalog.openId).toBe('default');
    expect(catalog.dbPath('default')).toBe(defaultDb(dir));
    expect(catalog.sharedDir).toBe(dirname(defaultDb(dir)));
    expect(catalog.list().map(({ id, isDefault }) => [id, isDefault])).toEqual([['default', true]]);
    expect(readdirSync(dir)).toEqual(['profiles']);
    expect(readFileSync(defaultDb(dir), 'utf8')).toBe('data');
  });

  test('a new profile gets its own folder, and the chosen one opens at the next start', () => {
    const dir = root();
    const catalog = new ProfileCatalog(defaultDb(dir));
    const made = catalog.create(work);
    expect(made.id).toMatch(/^work-[0-9a-f]{8}$/);
    expect(catalog.dbPath(made.id)).toBe(join(dir, 'profiles', made.id, 'profile.db'));
    catalog.setActive(made.id);
    expect(catalog.openId).toBe('default');
    const next = new ProfileCatalog(defaultDb(dir));
    expect(next.openId).toBe(made.id);
    expect(next.list()).toEqual(catalog.list());
    expect(next.sharedDir).toBe(catalog.sharedDir);
  });

  test('a database chosen by hand keeps its profiles beside it', () => {
    const dir = root();
    const catalog = new ProfileCatalog(join(dir, 'profile.db'));
    const made = catalog.create({ ...work, name: '仕事' });
    expect(catalog.dbPath(made.id)).toBe(join(dir, 'profiles', made.id, 'profile.db'));
    expect(existsSync(join(dir, 'profiles.json'))).toBe(true);
  });

  test('an own image is kept with the icon and color, and can be removed', () => {
    const dir = root();
    const catalog = new ProfileCatalog(defaultDb(dir));
    const image = 'data:image/webp;base64,AAAA';
    const { id } = catalog.create({ ...work, image });
    catalog.update(id, { color: 'rose' });
    const saved = () => new ProfileCatalog(defaultDb(dir)).list().find((one) => one.id === id);
    expect(saved()).toMatchObject({ image, icon: 'briefcase', color: 'rose' });
    expect(() => catalog.update(id, { image: 'data:image/svg+xml;base64,AAAA' })).toThrow();
    expect(() => catalog.update(id, { image: 'https://example.com/a.png' })).toThrow();
    catalog.update(id, { image: null });
    expect(saved()?.image).toBeUndefined();
  });

  test('a damaged list is read from its copy, and is kept', () => {
    const dir = root();
    const made = new ProfileCatalog(defaultDb(dir)).create(work);
    writeFileSync(join(dir, 'profiles.json'), '{"version":1,');
    const catalog = new ProfileCatalog(defaultDb(dir));
    expect(catalog.list().map(({ id }) => id)).toEqual(['default', made.id]);
    catalog.update(made.id, { name: 'Office' });
    const kept = readdirSync(dir).find((name) => name.startsWith('profiles.json.damaged-'));
    expect(readFileSync(join(dir, kept ?? 'missing'), 'utf8')).toBe('{"version":1,');
    expect(new ProfileCatalog(defaultDb(dir)).list().find(({ id }) => id === made.id)?.name).toBe(
      'Office',
    );
  });

  test('without a readable list Default opens and no profile folder is touched', () => {
    const dir = root();
    const first = new ProfileCatalog(defaultDb(dir));
    const made = first.create(work);
    first.setActive(made.id);
    fill(first.dbPath(made.id), 'work data');
    for (const name of ['profiles.json', 'profiles.json.bak']) writeFileSync(join(dir, name), 'x');
    const catalog = new ProfileCatalog(defaultDb(dir));
    expect(catalog.openId).toBe('default');
    expect(readFileSync(first.dbPath(made.id), 'utf8')).toBe('work data');
  });

  test("refuses ids that would reach another profile's folder or leave the profiles folder", () => {
    for (const id of ['Default', '..', 'a/b', 'con']) {
      const dir = root();
      writeFileSync(
        join(dir, 'profiles.json'),
        JSON.stringify({
          version: 1,
          activeId: id,
          profiles: [{ ...work, id, isDefault: false, createdAt: 1 }],
        }),
      );
      const catalog = new ProfileCatalog(defaultDb(dir));
      expect(catalog.openId).toBe('default');
      expect(() => catalog.dbPath(id)).toThrow('not_found');
    }
  });

  test('deletes a profile with its folder, but never Default or the open one', async () => {
    const dir = root();
    const catalog = new ProfileCatalog(defaultDb(dir));
    const made = catalog.create(work);
    const other = catalog.create({ ...work, name: 'Client' });
    fill(catalog.dbPath(made.id));
    fill(catalog.dbPath(other.id));
    await expect(catalog.delete('default')).rejects.toThrow('default_profile');
    catalog.setActive(other.id);
    await expect(catalog.delete(other.id)).rejects.toThrow('profile_open');
    await expect(new ProfileCatalog(defaultDb(dir)).delete(other.id)).rejects.toThrow(
      'profile_open',
    );
    await catalog.delete(made.id);
    expect(readdirSync(join(dir, 'profiles'))).toEqual([other.id]);
    expect(catalog.list().map(({ id }) => id)).toEqual(['default', other.id]);
  });

  test('a profile that can not start is not tried twice', () => {
    const dir = root();
    const first = new ProfileCatalog(defaultDb(dir));
    first.beginStart();
    expect(existsSync(join(dir, 'profiles.json'))).toBe(false);
    const [good, bad] = [first.create(work), first.create({ ...work, name: 'Client' })];
    const start = () => {
      const catalog = new ProfileCatalog(defaultDb(dir));
      catalog.beginStart();
      return catalog;
    };
    first.setActive(good.id);
    const second = start();
    second.endStart(true);
    second.setActive(bad.id);
    // Engines that never got ready: back to the last one that worked, which gets two tries, then Default.
    const opened = [start(), start(), start()].map(({ openId }) => openId);
    expect(opened).toEqual([bad.id, good.id, good.id]);
    const last = start();
    expect([last.openId, last.activeId, last.failedId]).toEqual(['default', 'default', good.id]);
    last.endStart(true);
    expect(start().failedId).toBeUndefined();
  });

  test('stopping during a start is no failure', () => {
    const dir = root();
    const first = new ProfileCatalog(defaultDb(dir));
    const made = first.create(work);
    first.setActive(made.id);
    for (let n = 0; n < 2; n += 1) {
      const catalog = new ProfileCatalog(defaultDb(dir));
      catalog.beginStart();
      expect([catalog.openId, catalog.failedId]).toEqual([made.id, undefined]);
      catalog.endStart(false);
    }
  });

  test('finishes a deletion that was interrupted', async () => {
    const dir = root();
    fill(join(dir, 'profiles', '.deleted-work-1', 'profile.db'));
    fill(defaultDb(dir));
    await new ProfileCatalog(defaultDb(dir)).removeLeftovers();
    expect(readdirSync(join(dir, 'profiles'))).toEqual(['default']);
  });
});

describe('profiles.* methods', () => {
  test('create, rename and delete report the new list; a name is used once', async () => {
    const router = new AppRouter();
    const events: Message[] = [];
    router.subscribe((message) => events.push(message));
    attachProfiles(router, new ProfileCatalog(defaultDb(root())), {
      shared: {
        own: undefined,
        projects: undefined,
        open: async () => undefined,
        setOwn: async () => undefined,
        setProject: async () => undefined,
      },
      envNames: async () => [],
      onSharedAgain: async () => undefined,
      work: () => ({ chats: [], terminals: 0 }),
      restart: async () => undefined,
      forget: async () => undefined,
    });
    const { profile } = await router.call('profiles.create', work);
    await expect(router.call('profiles.create', { ...work, name: ' WORK ' })).rejects.toThrow(
      'name_taken',
    );
    const renamed = await router.call('profiles.update', { id: profile.id, name: 'work' });
    expect(renamed.profile).toEqual({ ...profile, name: 'work' });
    await router.call('profiles.delete', { id: profile.id });
    expect((await router.call('profiles.list', {})).profiles).toHaveLength(1);
    expect(events).toHaveLength(3);
  });
});

test('two profiles never see the projects of each other', async () => {
  const catalog = new ProfileCatalog(defaultDb(root()));
  const ids = ['default', catalog.create(work).id];
  const open = async <T>(id: string, run: (worker: SqliteWorkerClient) => Promise<T>) => {
    mkdirSync(dirname(catalog.dbPath(id)), { recursive: true });
    const worker = new SqliteWorkerClient();
    try {
      await worker.open(catalog.dbPath(id));
      return await run(worker);
    } finally {
      await worker.close();
    }
  };
  for (const id of ids) {
    await open(id, (worker) =>
      worker.projectOp('upsertProject', {
        projectId: crypto.randomUUID(),
        name: id,
        rootPath: `C:\\${id}`,
        envKind: 'windows',
        distro: null,
        defaultBranch: 'main',
      }),
    );
  }
  for (const id of ids) {
    const seen = await open(id, (worker) =>
      worker.projectOp<{ name: string }[]>('listProjects', undefined),
    );
    expect(seen.map(({ name }) => name)).toEqual([id]);
  }
});
