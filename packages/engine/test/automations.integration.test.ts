import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AutomationAction, defaultAutomationTarget } from '@usagii/shared';
import { AutomationExecutor, type ExecutionInput } from '../src/automations/automation-executor';
import type { TemplateValues } from '../src/automations/template';
import { createRunWorktrees } from '../src/automations/worktrees';
import { WorktreeManager } from '../src/git/worktree-manager';
import { createProcessRunnerExec } from '../src/orchestrator/auto-verify';
import { createPsychoscriptVm } from '../src/script/vm';

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'usagii-automations-'));
});
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

const unused = async (): Promise<never> => {
  throw new Error('not used');
};

function run(action: AutomationAction, values: TemplateValues = {}) {
  const executor = new AutomationExecutor({
    chat: {
      handleCommand: unused,
      observeLifecycle: () => () => undefined,
      isTurnActive: () => false,
      cancelQueuedTurn: () => false,
      subscribeQueueEvents: () => () => undefined,
    },
    worktrees: { create: unused, removeUnchanged: unused },
    targets: { plan: unused },
    exec: createProcessRunnerExec(undefined, { ...process.env, MY_API_KEY: 'engine-secret-value' }),
    vm: createPsychoscriptVm,
    projectEnv: async () => ({}),
    saveOrigin: unused,
  });
  const input: ExecutionInput = {
    name: 'Check',
    action,
    target: defaultAutomationTarget({ kind: 'schedule' }, 'p1'),
    origin: { automationId: crypto.randomUUID(), runId: crypto.randomUUID(), depth: 1 },
    project: {
      projectId: 'p1',
      name: 'Copy',
      rootPath: root,
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
      createdAt: 1,
      updatedAt: 1,
    },
    values,
    signal: new AbortController().signal,
    onThread: () => undefined,
    onTarget: () => undefined,
    onWaiting: () => undefined,
  };
  return executor.execute(input);
}

const windows = test.skipIf(process.platform !== 'win32');

windows('cmd.exe: fills a plain value, refuses one that would run, hides engine keys', async () => {
  const command = 'echo [{{git.branch}}] [%MY_API_KEY%]';
  const shell = { type: 'shell', command } as const;
  expect(await run(shell, { 'git.branch': 'feat/x' })).toEqual({
    status: 'succeeded',
    reason: null,
    output: '[feat/x] [%MY_API_KEY%]',
  });
  expect(await run(shell, { 'git.branch': 'x&echo pwned' })).toMatchObject({
    status: 'failed',
    reason: 'unsafe_value',
    output: null,
  });
  expect(await run({ type: 'shell', command: 'exit 3' })).toMatchObject({ reason: 'exit_3' });
});

windows(
  'a command that takes too long is stopped',
  async () => {
    const command = 'ping -n 20 127.0.0.1';
    const started = Date.now();
    expect(await run({ type: 'shell', command, timeoutMs: 1_000 })).toMatchObject({
      status: 'failed',
      reason: 'timeout',
    });
    expect(Date.now() - started).toBeLessThan(12_000);
  },
  20_000,
);

test('git: an unused worktree goes with its branch, one with work in it stays', async () => {
  const repo = join(root, 'repo');
  const git = (cwd: string, ...args: string[]) => {
    const done = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd },
    );
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString().trim();
  };
  await Bun.write(join(repo, 'a.txt'), 'a');
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'first');
  const headOid = git(repo, 'rev-parse', 'HEAD');
  const project = {
    projectId: 'p1',
    name: 'Repo',
    rootPath: repo,
    envKind: 'windows',
    distro: null,
    defaultBranch: 'main',
    createdAt: 1,
    updatedAt: 1,
  } as const;
  const worktrees = createRunWorktrees({ handleCommand: unused }, new WorktreeManager());
  const add = (name: string) => {
    const path = join(root, name);
    git(repo, 'worktree', 'add', '-qb', `usagii/${name}`, path);
    return { path, branch: `usagii/${name}`, headOid };
  };

  const unchanged = add('unchanged');
  expect(await worktrees.removeUnchanged(project, unchanged)).toBe(true);
  expect(existsSync(unchanged.path)).toBe(false);

  const edited = add('edited');
  await Bun.write(join(edited.path, 'new.txt'), 'n');
  expect(await worktrees.removeUnchanged(project, edited)).toBe(false);
  const committed = add('committed');
  git(committed.path, 'commit', '--allow-empty', '-qm', 'second');
  expect(await worktrees.removeUnchanged(project, committed)).toBe(false);
  expect(existsSync(join(edited.path, 'new.txt'))).toBe(true);
  expect(
    git(repo, 'branch', '--list', 'usagii/*', '--format=%(refname:short)').split('\n'),
  ).toEqual(['usagii/committed', 'usagii/edited']);
}, 30_000);

test('a script sees its input and nothing else', async () => {
  const branch = await run(
    { type: 'script', code: "return JSON.parse(input)['git.branch'];" },
    { 'git.branch': 'main' },
  );
  expect(branch).toEqual({ status: 'succeeded', reason: null, output: 'main' });
  for (const code of [
    'return process.env;',
    'return Bun.version;',
    "return fetch('https://example.invalid');",
    "return require('node:fs');",
    "return await import('node:child_process');",
    'return globalThis;',
  ]) {
    expect(await run({ type: 'script', code })).toMatchObject({
      status: 'failed',
      reason: 'script',
    });
  }
}, 20_000);
