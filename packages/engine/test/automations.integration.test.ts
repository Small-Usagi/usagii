import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AutomationAction } from '@usagii/shared';
import { AutomationExecutor, type ExecutionInput } from '../src/automations/automation-executor';
import type { TemplateValues } from '../src/automations/template';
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
    },
    workspace: { handleCommand: unused },
    exec: createProcessRunnerExec(undefined, { ...process.env, MY_API_KEY: 'engine-secret-value' }),
    vm: createPsychoscriptVm,
    defaultHarnessId: () => undefined,
    projectEnv: async () => ({}),
    saveOrigin: unused,
  });
  const input: ExecutionInput = {
    name: 'Check',
    action,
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
