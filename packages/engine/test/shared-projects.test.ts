import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectRecord } from '@usagii/shared';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { SharedSettings } from '../src/profiles/shared-settings';

const dirs: string[] = [];
const workers: SqliteWorkerClient[] = [];
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.close();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function computer() {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-shared-projects-'));
  dirs.push(dir);
  /** Opens a profile as the engine does. The one before it has to be closed. */
  return async (name: string, how: 'take' | 'restart' = 'take') => {
    const worker = new SqliteWorkerClient();
    workers.push(worker);
    await worker.open(join(dir, `${name}.db`));
    const shared = new SharedSettings({
      worker,
      path: join(dir, 'shared-settings.db'),
      isDefault: name === 'default',
      sessions: () => ({
        me: name,
        profiles: ['default', 'work'],
        blobsDir: join(dir, name, 'blobs'),
        sharedBlobsDir: join(dir, 'shared-blobs'),
      }),
    });
    await shared.open(how);
    return {
      shared,
      add: (id: string, rootPath: string) =>
        worker.projectOp('upsertProject', {
          projectId: id,
          name: id,
          rootPath,
          envKind: 'windows',
          distro: null,
          defaultBranch: 'main',
        }),
      remove: (projectId: string) => worker.projectOp('removeProject', { projectId }),
      projects: async () =>
        (await worker.projectOp<ProjectRecord[]>('listProjects', undefined))
          .map((item) => item.projectId)
          .sort(),
      chatIn: (rootPath: string) =>
        worker.acpOp('setThreadWorktree', {
          threadId: 'chat-1',
          rootPath,
          envKind: 'windows',
          distro: null,
        }),
      close: () => worker.close(),
    };
  };
}

describe('shared projects', () => {
  test('only a shared project reaches the other profiles', async () => {
    const open = computer();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.add('private', 'C:\\code\\private');
    await first.shared.setProject('site', 'project', []);
    expect(first.shared.projects?.projects).toEqual(['site']);
    await first.close();

    const work = await open('work');
    expect(await work.projects()).toEqual(['site']);
    expect(work.shared.projects?.projects).toEqual(['site']);
  });

  test('removed from one profile it stays away there, and stays in the others', async () => {
    const open = computer();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.shared.setProject('site', 'project', []);
    await first.close();

    const work = await open('work');
    await work.remove('site');
    await work.close();
    const again = await open('work');
    expect(await again.projects()).toEqual([]);
    // Added by hand it is back for good.
    await again.add('site', 'C:\\code\\site');
    await again.close();
    expect(await (await open('work')).projects()).toEqual(['site']);
    await workers.at(-1)?.close();
    expect(await (await open('default')).projects()).toEqual(['site']);
  });

  test('made private it leaves the profiles that only borrowed it', async () => {
    const open = computer();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.add('shop', 'C:\\code\\shop');
    await first.add('tree', 'C:\\other\\tree');
    for (const id of ['site', 'shop', 'tree']) await first.shared.setProject(id, 'project', []);
    await first.close();

    const work = await open('work');
    await work.chatIn('c:/code/SHOP/');
    await work.close();

    const again = await open('default');
    for (const id of ['site', 'shop', 'tree']) await again.shared.setProject(id, 'nothing', []);
    expect(again.shared.projects?.projects).toEqual([]);
    expect(await again.projects()).toEqual(['shop', 'site', 'tree']);
    await again.close();

    const later = await open('work');
    expect(await later.projects()).toEqual(['shop']);
    await later.close();
    // It belongs to that profile now, whatever happens to its chats.
    expect(await (await open('work')).projects()).toEqual(['shop']);
  });

  test('a worktree chat keeps the project too, and the profile it came from never loses it', async () => {
    const open = computer();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.shared.setProject('site', 'project', []);
    await first.close();

    const work = await open('work');
    await work.chatIn('C:\\code\\usagii-worktree-1234');
    await work.shared.setProject('site', 'nothing', []);
    await work.close();
    expect(await (await open('default')).projects()).toEqual(['site']);
    await workers.at(-1)?.close();
    expect(await (await open('work')).projects()).toEqual(['site']);
  });

  test('a folder both profiles added themselves is one project, however it is spelled', async () => {
    const open = computer();
    const work = await open('work');
    await work.add('mine', 'c:\\CODE\\site');
    await work.close();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.shared.setProject('site', 'project', []);
    await first.close();

    const again = await open('work');
    expect(await again.projects()).toEqual(['mine']);
    expect(again.shared.projects?.projects).toContain('mine');
    await again.shared.setProject('mine', 'nothing', []);
    expect(again.shared.projects?.projects).toEqual([]);
  });

  test('names of missing variables cross over, and removing one stops asking for it', async () => {
    const open = computer();
    const path = 'C:\\code\\site';
    const first = await open('default', 'restart');
    await first.add('site', path);
    await first.shared.noteEnv(path, { add: 'BEFORE' });
    await first.shared.setProject('site', 'project', ['TOKEN', 'URL']);
    await first.shared.noteEnv(path, { add: 'ADDRESS', remove: 'URL' });
    await first.close();

    const work = await open('work');
    expect(await work.shared.missingEnv(path, ['address'])).toEqual(['TOKEN']);
    await work.shared.noteEnv(path, { remove: 'TOKEN' });
    expect(await work.shared.missingEnv(path, [])).toEqual(['ADDRESS']);
  });

  test('starting over with a new second profile shares no project from before', async () => {
    const open = computer();
    const first = await open('default', 'restart');
    await first.add('site', 'C:\\code\\site');
    await first.shared.setProject('site', 'project', ['TOKEN']);
    await first.shared.open('restart');
    expect(first.shared.projects?.projects).toEqual([]);
    expect(await first.projects()).toEqual(['site']);
    await first.close();
    expect(await (await open('fresh')).projects()).toEqual([]);
  });
});
