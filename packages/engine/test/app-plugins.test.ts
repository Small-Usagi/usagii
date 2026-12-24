import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { attachCommands, CommandFileStore } from '../src/app/commands';
import {
  attachPlugins,
  manifestAddress,
  PluginStore,
  parsePluginManifest,
  readPluginContributions,
} from '../src/app/plugins';
import { AppError, AppRouter } from '../src/app/router';
import { attachSkills, SkillFileStore } from '../src/app/skills';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function expectCode(code: string, run: () => unknown): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function manifest(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'standup-notes',
    name: 'Standup notes',
    version: '0.4.1',
    description: 'Turns chats into a short update.',
    commands: [
      {
        name: 'standup',
        description: 'Writes the update.',
        prompt: 'Summarize yesterday in three points.',
      },
    ],
    skills: [
      {
        name: 'standup-summary',
        description: 'Writes a short team update.',
        instructions: 'Group changes into Done, Next and Blocked.',
      },
    ],
    ...extra,
  });
}

function writePlugin(folder: string, json: string): string {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'plugin.json'), json, 'utf8');
  return folder;
}

function eventOf(
  router: AppRouter,
  topic: string,
  predicate: (data: Record<string, unknown>) => boolean = () => true,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const stop = router.subscribe((message: Message) => {
      if (message.type !== 'app.event' || message.payload.topic !== topic) return;
      const data = message.payload.data as Record<string, unknown>;
      if (!predicate(data)) return;
      stop();
      resolve(data);
    });
  });
}

describe('plugin manifests', () => {
  test('reads inline and file contributions and marks unused parts', () => {
    const folder = tempDir('usagii-plugin-manifest-');
    mkdirSync(join(folder, 'commands'), { recursive: true });
    writeFileSync(
      join(folder, 'commands', 'ship.md'),
      '---\ndescription: Ship it.\n---\nShip now.\n',
    );
    const parsed = parsePluginManifest(
      JSON.stringify({
        id: 'builder',
        name: 'Builder',
        version: '1.0.0',
        commands: ['ship'],
        skills: [{ name: 'review', description: 'Reviews.', instructions: 'Look for bugs.' }],
        agents: { main: 'agent.md' },
      }),
      folder,
    );
    expect(parsed.item).toMatchObject({
      id: 'builder',
      name: 'Builder',
      version: '1.0.0',
      commands: [{ name: 'ship', description: 'Ship it.' }],
      skills: [{ name: 'review', description: 'Reviews.' }],
      unused: ['agents'],
    });
    expect(parsed.commands[0]?.prompt).toBe('Ship now.');
  });

  test('rejects invalid ids, contribution names and empty prompts', () => {
    expectCode('invalid_manifest', () => parsePluginManifest('not json'));
    expectCode('invalid_manifest', () => parsePluginManifest(manifest({ id: '../escape' })));
    expectCode('invalid_manifest', () =>
      parsePluginManifest(
        manifest({ commands: [{ name: 'Bad Name', description: '', prompt: 'Go.' }] }),
      ),
    );
    expectCode('invalid_manifest', () =>
      parsePluginManifest(manifest({ commands: [{ name: 'ok', description: '', prompt: '  ' }] })),
    );
  });

  test('turns GitHub pages into raw manifest links and refuses other protocols', () => {
    expect(manifestAddress('https://github.com/name/plugin')).toBe(
      'https://raw.githubusercontent.com/name/plugin/HEAD/plugin.json',
    );
    expect(manifestAddress('https://github.com/name/plugin/blob/main/plugin.json')).toBe(
      'https://raw.githubusercontent.com/name/plugin/main/plugin.json',
    );
    expect(manifestAddress('https://example.com/plugin.json')).toBe(
      'https://example.com/plugin.json',
    );
    expect(manifestAddress('http://github.com/name/plugin')).toBeNull();
    expect(manifestAddress('not a url')).toBeNull();
  });
});

describe('PluginStore', () => {
  test('looks up a folder, installs a copy, lists it and removes it', async () => {
    const home = tempDir('usagii-plugin-home-');
    const source = writePlugin(tempDir('usagii-plugin-source-'), manifest());
    const store = new PluginStore(home);
    let found: Record<string, unknown> | undefined;
    const id = store.lookUp({ folder: source }, (result) => {
      found = result as Record<string, unknown>;
    });
    expect(id.length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(found).toMatchObject({
      plugin: { id: 'standup-notes', name: 'Standup notes', version: '0.4.1' },
    });
    expect(store.install(id)).toBe('standup-notes');
    expect(store.list().map((plugin) => plugin.id)).toEqual(['standup-notes']);
    expect(existsSync(join(home, '.usagii', 'plugins', 'standup-notes', 'plugin.json'))).toBe(true);
    expectCode('lookup_expired', () => store.install(id));
    store.remove('standup-notes');
    expect(store.list()).toEqual([]);
    expectCode('not_found', () => store.remove('standup-notes'));
  });

  test('fetches a web manifest and reports failures as codes', async () => {
    const home = tempDir('usagii-plugin-web-');
    const seen: string[] = [];
    const good = new PluginStore(home, {
      fetchText: async (url) => {
        seen.push(url);
        return manifest({ id: 'web-plugin', name: 'Web plugin' });
      },
    });
    const found: Record<string, unknown>[] = [];
    const id = good.lookUp({ address: 'https://github.com/name/plugin' }, (result) => {
      found.push(result as Record<string, unknown>);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual(['https://raw.githubusercontent.com/name/plugin/HEAD/plugin.json']);
    expect(found[0]?.plugin).toMatchObject({ id: 'web-plugin', name: 'Web plugin' });
    expect(good.install(id)).toBe('web-plugin');
    expect(
      readFileSync(join(home, '.usagii', 'plugins', 'web-plugin', 'plugin.json'), 'utf8'),
    ).toContain('web-plugin');

    const bad = new PluginStore(home, {
      fetchText: async () => {
        throw new AppError('network');
      },
    });
    const codes: string[] = [];
    bad.lookUp({ address: 'https://example.com/plugin.json' }, (result) => {
      codes.push((result as { code?: string }).code ?? '');
    });
    bad.lookUp({ address: 'http://example.com/plugin.json' }, (result) => {
      codes.push((result as { code?: string }).code ?? '');
    });
    bad.lookUp({ folder: join(home, 'missing') }, (result) => {
      codes.push((result as { code?: string }).code ?? '');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(codes.sort()).toEqual(['invalid_address', 'network', 'not_found']);
  });
});

describe('plugins on the app channel', () => {
  test('announces install and remove to plugins, commands and skills', async () => {
    const home = tempDir('usagii-plugin-router-');
    const source = writePlugin(tempDir('usagii-plugin-router-source-'), manifest());
    const router = new AppRouter();
    let opened = 0;
    attachPlugins({
      router,
      store: new PluginStore(home),
      openFolder: async () => {
        opened += 1;
      },
    });
    const events: string[] = [];
    router.subscribe((message) => {
      if (message.type === 'app.event') events.push(message.payload.topic);
    });

    const foundPromise = eventOf(router, 'plugins.found');
    const { lookupId } = await router.call('plugins.lookUp', { folder: source });
    const found = await foundPromise;
    expect(found).toMatchObject({
      lookupId,
      plugin: { id: 'standup-notes', version: '0.4.1' },
    });
    const { id } = await router.call('plugins.install', { lookupId });
    expect(id).toBe('standup-notes');
    expect((await router.call('plugins.list', {})).plugins.map((plugin) => plugin.id)).toEqual([
      'standup-notes',
    ]);
    await router.call('plugins.openFolder', {});
    expect(opened).toBe(1);
    await router.call('plugins.remove', { id });
    expect((await router.call('plugins.list', {})).plugins).toEqual([]);
    expect(events.filter((topic) => topic === 'plugins.changed')).toHaveLength(2);
    expect(events.filter((topic) => topic === 'commands.changed')).toHaveLength(2);
    expect(events.filter((topic) => topic === 'skills.changed')).toHaveLength(2);
  });

  test('plugin commands and skills show in the / menu list and skills list', async () => {
    const home = tempDir('usagii-plugin-contrib-');
    const source = writePlugin(tempDir('usagii-plugin-contrib-source-'), manifest());
    const store = new PluginStore(home);
    const lookupId = store.lookUp({ folder: source }, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.install(lookupId);

    const router = new AppRouter();
    attachCommands(
      router,
      new CommandFileStore(home),
      () => readPluginContributions(home).commands,
    );
    attachSkills({
      router,
      store: new SkillFileStore(home),
      settings: {
        get: async () => ({ enabled: {}, projectEnabled: {}, instructed: {}, groups: {} }),
        patch: async () => ({ value: {}, projects: {} }),
      } as unknown as Parameters<typeof attachSkills>[0]['settings'],
      openFolder: async () => undefined,
      pluginSkills: () => readPluginContributions(home).skills,
    });
    await router.call('commands.create', { name: 'mine', description: '', prompt: 'Mine.' });
    const commands = await router.call('commands.list', {});
    expect(commands.commands.map((command) => [command.name, command.origin])).toEqual([
      ['mine', 'own'],
      ['standup', 'plugin'],
    ]);
    expect(commands.commands[1]).toMatchObject({
      template: 'Summarize yesterday in three points.',
      description: 'Writes the update.',
    });

    const skills = await router.call('skills.list', {});
    expect(
      skills.skills
        .filter((skill) => skill.scope !== 'builtin')
        .map((skill) => [skill.name, skill.scope, skill.pluginName]),
    ).toEqual([['standup-summary', 'plugin', 'Standup notes']]);
    expect(readPluginContributions(home, () => false)).toEqual({ commands: [], skills: [] });
  });
});
