import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppMethodName,
  type AppMethodParams,
  type AppMethodResult,
  DEFAULT_CONTEXT_SETTINGS,
  type Message,
  type ProjectRecord,
} from '@usagii/shared';
import { attachProject } from '../src/app/project';
import { mainCheckoutOf, ProjectOverridesService } from '../src/app/project-overrides';
import { AppRouter } from '../src/app/router';
import { EngineSecretStore, memoryKeychain } from '../src/app/secrets';
import { AppSettingsService } from '../src/app/settings';
import { addProjectEnv } from '../src/process/project-env';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usagii-project-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup() {
  const settings = new Map<string, string>();
  const blobs = new Map<string, Uint8Array>();
  const worker = {
    async appOp<T>(method: string, input?: unknown): Promise<T> {
      const arg = input as Record<string, unknown>;
      switch (method) {
        case 'listSetting':
          return [...settings]
            .filter(([id]) => id.startsWith(`${String(arg.key)}|`))
            .map(([id, json]) => ({ scope: id.split('|')[1] ?? '', json })) as T;
        case 'putSetting':
          if (arg.json === null) settings.delete(`${String(arg.key)}|${String(arg.scope)}`);
          else settings.set(`${String(arg.key)}|${String(arg.scope)}`, String(arg.json));
          return undefined as T;
        case 'putSecret':
          blobs.set(String(arg.id), arg.blob as Uint8Array);
          return undefined as T;
        case 'getSecret':
          return (blobs.get(String(arg.id)) ?? null) as T;
        case 'deleteSecrets':
          for (const id of arg.ids as string[]) blobs.delete(id);
          return undefined as T;
        default:
          throw new Error(method);
      }
    },
  };
  const router = new AppRouter();
  const chats = new Map<string, string>();
  const app = new AppSettingsService(worker, router);
  const root = join(dir, 'repo');
  mkdirSync(root);
  const projects = [{ rootPath: root, distro: null }] as unknown as ProjectRecord[];
  const overrides = new ProjectOverridesService({
    settings: app,
    secrets: new EngineSecretStore(worker, memoryKeychain()),
    projects: async () => projects,
  });
  attachProject({
    router,
    chat: {
      chatRoot: async ({ threadId }) => chats.get(threadId ?? '') ?? null,
      previewContext: async (_chat, { ref }) =>
        ref === '!file:long.txt' ? { text: 'a'.repeat(5_000), tokens: 625, secrets: 1 } : null,
    },
    projects: async () => projects,
    overrides,
  });
  const call = async <M extends AppMethodName>(
    method: M,
    params: AppMethodParams<M>,
  ): Promise<AppMethodResult<M>> => {
    const reply = await router.handleMessage({
      v: 1,
      id: 'x',
      type: 'app.call',
      payload: { method, params },
    } as Extract<Message, { type: 'app.call' }>);
    if (reply.type !== 'app.result') throw new Error((reply.payload as { code: string }).code);
    return reply.payload.result as AppMethodResult<M>;
  };
  return { app, call, overrides, root, blobs, chats };
}

test('a chip preview carries the size and only the start of the text', async () => {
  const { call } = setup();
  const { context } = await call('project.context', {
    chat: {},
    ref: '!file:long.txt',
    kind: 'file',
  });
  expect(context).toMatchObject({ tokens: 625, secrets: 1, truncated: true });
  expect(context?.text).toHaveLength(2_000);
  const none = await call('project.context', { chat: {}, ref: '!file:gone.txt', kind: 'file' });
  expect(none.context).toBeNull();
});

describe('project overrides', () => {
  test('a project changes only what it sets and can follow the app again', async () => {
    const { app, overrides, root } = setup();
    await app.patch(
      'project',
      { compactLimit: { tokens: 90_000 }, switchReplayMode: 'full', subagents: false },
      root,
    );
    const appContext = { ...DEFAULT_CONTEXT_SETTINGS, autoCompactThreshold: 0.6 };
    expect(await overrides.contextSettings(appContext, root)).toEqual({
      ...DEFAULT_CONTEXT_SETTINGS,
      compactionThresholdTokens: 90_000,
      switchReplayMode: 'full',
    });
    expect((await overrides.get(root))?.subagents).toBe(false);
    await app.reset('project', root);
    expect(await overrides.contextSettings(appContext, root)).toEqual(appContext);
    expect(await overrides.get(null)).toBeNull();
  });

  test("a worktree of a project uses that project's settings", async () => {
    const { app, call, chats, overrides, root } = setup();
    const linked = join(dir, 'repo-fix');
    mkdirSync(linked);
    writeFileSync(join(linked, '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'fix')}\n`);
    expect(mainCheckoutOf(linked)).toBe(root);
    const [a, b, c] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    chats.set(a, linked);
    chats.set(b, root.replaceAll('\\', '/'));
    chats.set(c, dir);
    const place = (threadId: string) => call('project.ofChat', { chat: { threadId } });
    expect(await place(a)).toEqual({ project: root, folder: linked });
    expect(await place(b)).toEqual({ project: root, folder: root });
    expect(await place(c)).toEqual({ project: null, folder: null });
    await app.patch('project', { notifications: false }, root);
    expect((await overrides.get(linked))?.notifications).toBe(false);
    expect((await overrides.get(join(dir, 'other')))?.notifications).toBeNull();
  });
});

describe('project environment variables', () => {
  test('are stored encrypted, reach programs, and only their names come back', async () => {
    const { call, overrides, root, blobs } = setup();
    expect(
      await call('project.setEnv', { project: root, name: 'API_TOKEN', value: 's3cret' }),
    ).toEqual({ names: ['API_TOKEN'], missing: [] });
    expect(Buffer.concat([...blobs.values()]).includes('s3cret')).toBe(false);
    await call('project.setEnv', { project: root, name: 'MODE', value: 'dev' });
    expect(
      await call('project.setEnv', { project: root, from: 'API_TOKEN', name: 'TOKEN' }),
    ).toEqual({
      names: ['TOKEN', 'MODE'],
      missing: [],
    });
    expect(await overrides.env(root)).toEqual({ TOKEN: 's3cret', MODE: 'dev' });
    await call('project.removeEnv', { project: root, name: 'TOKEN' });
    expect(await call('project.env', { project: root })).toEqual({ names: ['MODE'], missing: [] });
  });

  test('refuses names that would redirect sign-ins, keys or programs, and unknown projects', async () => {
    const { call, root } = setup();
    for (const name of ['Path', 'openai_api_key', 'USERPROFILE', 'USAGII_X']) {
      await expect(call('project.setEnv', { project: root, name, value: 'x' })).rejects.toThrow(
        'invalid_name',
      );
    }
    await call('project.setEnv', { project: root, name: 'A', value: '1' });
    await call('project.setEnv', { project: root, name: 'B', value: '2' });
    await expect(call('project.setEnv', { project: root, from: 'A', name: 'b' })).rejects.toThrow(
      'name_taken',
    );
    await expect(call('project.setEnv', { project: root, name: 'C' })).rejects.toThrow(
      'missing_value',
    );
    await expect(call('project.env', { project: dir })).rejects.toThrow('unknown_project');
  });

  test('replace an inherited name that differs only in case and are forwarded into WSL', () => {
    const env: Record<string, string> = { Mode: 'old', KEEP: '1' };
    addProjectEnv(env, { MODE: 'new' }, '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo');
    expect(env).toEqual({ KEEP: '1', MODE: 'new', WSLENV: 'MODE/u' });
  });
});

describe('project rules', () => {
  test('are created, keep their line endings, and never overwrite a newer file', async () => {
    const { call, root } = setup();
    const file = join(root, 'AGENTS.md');
    const none = await call('project.rules', { project: root });
    expect(none.text).toBeNull();
    const first = await call('project.saveRules', {
      project: root,
      text: '# Rules\n',
      revision: none.revision,
    });
    expect(readFileSync(file, 'utf8')).toBe('# Rules\n');
    writeFileSync(file, '# Rules\r\n- One\r\n');
    await expect(
      call('project.saveRules', { project: root, text: 'mine', revision: first.revision }),
    ).rejects.toThrow('changed_on_disk');
    const read = await call('project.rules', { project: root });
    expect(read.text).toBe('# Rules\n- One\n');
    await call('project.saveRules', {
      project: root,
      text: '# Rules\n- Two\n',
      revision: read.revision,
    });
    expect(readFileSync(file, 'utf8')).toBe('# Rules\r\n- Two\r\n');
  });
});
