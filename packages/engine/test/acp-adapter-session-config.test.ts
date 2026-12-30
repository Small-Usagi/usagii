import { afterEach, describe, expect, test } from 'bun:test';
import { type SpawnOptions, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessManifest, HarnessSessionConfigEntry } from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import type { LaunchResolution } from '../src/acp/registry';
import { supportedEffort } from '../src/adapters/acp/acp-adapter';
import { useHarnessAccounts, wslAccounts } from '../src/profiles/harness-accounts';
import { makeRecorderLaunch } from './helpers/launch';
import { cleanupTempDirs } from './helpers/temp-dir';

const tempDirs: string[] = [];

afterEach(() => {
  useHarnessAccounts('default', '');
  cleanupTempDirs(tempDirs);
});

function makeLaunch(
  sessionConfig: readonly HarnessSessionConfigEntry[],
  manifest: Partial<HarnessManifest> = {},
): LaunchResolution {
  const launch = makeRecorderLaunch({
    envAllowlist: [
      'MOCK_ACP_RECORD_FILE',
      'MOCK_ACP_REFUSE_CONFIG',
      'MOCK_ACP_LOGIN',
      'MOCK_ACP_LOGIN_FAILS',
      'MOCK_ACP_OPTIONS',
      'MOCK_ACP_RECORD_ENV',
    ],
    sessionConfig,
  });
  return { ...launch, manifest: { ...launch.manifest, ...manifest } };
}

function makeAdapter(
  dir: string,
  sessionConfig: readonly HarnessSessionConfigEntry[],
  refuse = false,
  manifest: Partial<HarnessManifest> = {},
  extraEnv: Readonly<Record<string, string>> = {},
) {
  const env = {
    ...process.env,
    MOCK_ACP_RECORD_FILE: join(dir, 'record.ndjson'),
    MOCK_ACP_REFUSE_CONFIG: refuse ? '1' : '0',
    ...extraEnv,
  };
  // Exercise the ACP peer on this host even though the production path classifier is Windows/WSL.
  const spawnImpl = ((command: string, args: readonly string[], options: SpawnOptions) =>
    spawn(command, args, { ...options, cwd: dir })) as typeof spawn;
  return new AcpAdapter({
    launch: makeLaunch(sessionConfig, manifest),
    dialect: OPENCODE_ACP_DIALECT,
    worktreeRoot: 'C:\\fixture',
    spawnImpl,
    threadId: 'thread-session-config',
    approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
    baseEnv: env,
  });
}

async function runTurn(adapter: AcpAdapter): Promise<{ text: string; errors: string[] }> {
  let text = '';
  const errors: string[] = [];
  try {
    for await (const ev of adapter.start(
      { turnId: 't', prompt: 'hi', seed: 1 },
      { mode: 'build' },
    )) {
      if (ev.kind === 'text') text += ev.text;
    }
    await adapter.settle();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  return { text, errors };
}

function readRecords(dir: string): Array<{ method: string; params: Record<string, unknown> }> {
  const file = join(dir, 'record.ndjson');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
}

describe('AcpAdapter session config options (model / effort / read-only)', () => {
  test('applies each session config entry after session/new and before the prompt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-session-config-'));
    tempDirs.push(dir);
    const adapter = makeAdapter(dir, [
      { configId: 'model', value: 'gpt-5' },
      { configId: 'reasoning_effort', value: 'high' },
    ]);
    try {
      const { text, errors } = await runTurn(adapter);
      expect(errors).toEqual([]);
      expect(text).toContain('MockReply:');
    } finally {
      await adapter.dispose();
    }
    const records = readRecords(dir);
    expect(records.map((r) => r.method)).toEqual([
      'session/new',
      'session/set_config_option',
      'session/set_config_option',
    ]);
    expect(records[1]?.params).toEqual({
      sessionId: 'rec-sess-new',
      configId: 'model',
      value: 'gpt-5',
    });
    expect(records[2]?.params).toEqual({
      sessionId: 'rec-sess-new',
      configId: 'reasoning_effort',
      value: 'high',
    });
  });

  test('sends no config requests when the launch carries none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-session-config-'));
    tempDirs.push(dir);
    const adapter = makeAdapter(dir, []);
    try {
      const { errors } = await runTurn(adapter);
      expect(errors).toEqual([]);
    } finally {
      await adapter.dispose();
    }
    expect(readRecords(dir).map((r) => r.method)).toEqual(['session/new']);
  });

  test('a refused config option fails the turn instead of running on the wrong model', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-session-config-'));
    tempDirs.push(dir);
    const adapter = makeAdapter(dir, [{ configId: 'model', value: 'gpt-5' }], true);
    try {
      const { text, errors } = await runTurn(adapter);
      expect(text).not.toContain('MockReply:');
      expect(errors.join('\n')).toContain('refused session config model=gpt-5');
    } finally {
      await adapter.dispose();
    }
  });

  const recordTurn = async (
    sessionConfig: readonly HarnessSessionConfigEntry[],
    manifest: Partial<HarnessManifest>,
    env: Readonly<Record<string, string>>,
  ) => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-session-config-'));
    tempDirs.push(dir);
    const adapter = makeAdapter(dir, sessionConfig, false, manifest, env);
    let result: Awaited<ReturnType<typeof runTurn>>;
    try {
      result = await runTurn(adapter);
    } finally {
      await adapter.dispose();
    }
    return { ...result, records: readRecords(dir) };
  };

  test('effort alone follows what the agent listed when the session opened', async () => {
    const { errors, records } = await recordTurn(
      [{ configId: 'thinking', value: 'max' }],
      {
        sessionConfig: {
          effort: { configId: 'thinking', values: { low: 'low', high: 'high', max: 'max' } },
        },
      },
      {
        MOCK_ACP_OPTIONS: JSON.stringify([
          { id: 'thinking', options: [{ value: 'off' }, { value: 'low' }, { value: 'high' }] },
        ]),
      },
    );
    expect(errors).toEqual([]);
    expect(records.at(-1)?.params).toMatchObject({ configId: 'thinking', value: 'high' });
  });

  test('a session mode goes out as session/set_mode, and a refusal fails the turn', async () => {
    const mode = [{ configId: 'mode', value: 'default', sessionMode: true }] as const;
    const { errors, records } = await recordTurn(mode, {}, {});
    expect(errors).toEqual([]);
    expect(records.at(-1)?.method).toBe('session/set_mode');
    expect(records.at(-1)?.params).toMatchObject({ modeId: 'default' });

    const refused = await recordTurn(mode, {}, { MOCK_ACP_REFUSE_CONFIG: '1' });
    expect(refused.errors.join('\n')).toContain('mode=default');
  });

  test('uses a saved login only when the agent offers it, and says so when it no longer works', async () => {
    const manifest = { savedLoginMethod: 'cached_token' };
    const signedIn = await recordTurn([], manifest, { MOCK_ACP_LOGIN: 'cached_token' });
    expect(signedIn.records.map((r) => r.method)).toEqual(['authenticate', 'session/new']);
    expect(signedIn.records[0]?.params).toEqual({ methodId: 'cached_token' });

    const other = await recordTurn([], manifest, { MOCK_ACP_LOGIN: 'browser' });
    expect(other.records.map((r) => r.method)).toEqual(['session/new']);

    const expired = await recordTurn([], manifest, {
      MOCK_ACP_LOGIN: 'cached_token',
      MOCK_ACP_LOGIN_FAILS: '1',
    });
    expect(expired.records.map((r) => r.method)).toEqual(['authenticate']);
    expect(expired.errors.join('\n')).toMatch(/authentication required/i);
  });

  test("the user's own variable can't switch the approvals off, but replaces a default", async () => {
    const value = async (manifest: Partial<HarnessManifest>) => {
      const { records } = await recordTurn([], manifest, {
        MOCK_ACP_RECORD_ENV: 'DSH_PERMISSION_MODE',
        DSH_PERMISSION_MODE: 'danger-full-access',
      });
      return records.find((r) => r.method === 'env')?.params.value;
    };
    expect(await value({ approvalEnv: { DSH_PERMISSION_MODE: 'read-only' } })).toBe('read-only');
    expect(await value({ defaultEnv: { DSH_PERMISSION_MODE: 'read-only' } })).toBe(
      'danger-full-access',
    );
  });

  test('a harness inside WSL gets the variables that make it ask', async () => {
    let seen: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv } | undefined;
    const spawnImpl = ((command: string, args: readonly string[], options: SpawnOptions) => {
      seen = { command, args, env: options.env ?? {} };
      throw new Error('not started');
    }) as unknown as typeof spawn;
    const adapter = new AcpAdapter({
      launch: makeLaunch([], { approvalEnv: { FX_PERMISSION_MODE: 'ask' } }),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
      spawnImpl,
      threadId: 'thread-wsl',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      // The user's own entry only goes from WSL to Windows.
      baseEnv: { WSLENV: 'GOPATH/p:FX_PERMISSION_MODE/w', FX_PERMISSION_MODE: 'full-access' },
    });
    const { errors } = await runTurn(adapter);
    await adapter.dispose();
    expect(errors).toEqual(['not started']);
    expect(seen?.command).toBe('wsl.exe');
    expect(seen?.args.slice(0, 4)).toEqual(['-d', 'Ubuntu', '--cd', '/home/me/app']);
    expect(seen?.env.FX_PERMISSION_MODE).toBe('ask');
    expect(seen?.env.WSLENV).toBe('GOPATH/p:FX_PERMISSION_MODE/u');
  });

  test("a picked key's settings folder wins over the open profile's, on Windows and inside WSL", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-key-profile-'));
    tempDirs.push(dir);
    useHarnessAccounts('work', dir, { USERPROFILE: dir, APPDATA: dir });
    const start = async (
      harnessId: string,
      endpointEnv: Readonly<Record<string, string>> | undefined,
      wsl: boolean,
    ) => {
      let seen: { args: readonly string[]; env: NodeJS.ProcessEnv } | undefined;
      const launch = makeLaunch([], { harnessId });
      const account = wslAccounts('/home/me')?.env(harnessId) ?? {};
      const inDistro = {
        binaryPath: '/usr/bin/env',
        args: [
          ...Object.entries({ PATH: '/usr/bin', ...account }).map((pair) => pair.join('=')),
          '/usr/bin/harness',
          // Looks like a variable, but belongs to the harness.
          'TYPO_AGENT_DIR=argument',
        ],
        wsl: { engine: null },
      };
      const adapter = new AcpAdapter({
        launch: { ...launch, ...(wsl ? inDistro : {}) },
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: wsl ? '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' : 'C:\\fixture',
        spawnImpl: ((_command: string, args: readonly string[], options: SpawnOptions) => {
          seen = { args, env: options.env ?? {} };
          throw new Error('not started');
        }) as unknown as typeof spawn,
        threadId: 'thread-key-profile',
        approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
        baseEnv: {},
        ...(endpointEnv ? { endpointEnv } : {}),
      });
      expect((await runTurn(adapter)).errors).toEqual(['not started']);
      await adapter.dispose();
      if (!seen) throw new Error('nothing started');
      return seen;
    };
    for (const [harnessId, name] of [
      ['typo', 'TYPO_AGENT_DIR'],
      ['step-code', 'STEP_CODING_AGENT_DIR'],
      ['pi', 'PI_CODING_AGENT_DIR'],
      ['hermes', 'HERMES_HOME'],
      ['crush', 'CRUSH_GLOBAL_CONFIG'],
    ] as const) {
      const key = { [name]: '/key/folder' };
      const windows = await start(harnessId, key, false);
      expect(windows.env[name]).toBe('/key/folder');
      // The rest of the profile's place stays.
      if (harnessId !== 'pi') expect(windows.env.HOME?.startsWith(dir)).toBe(true);
      const linux = await start(harnessId, key, true);
      expect(linux.env[name]).toBe('/key/folder');
      expect(linux.env.WSLENV).toContain(`${name}/u`);
      const program = linux.args.indexOf('/usr/bin/harness');
      expect(linux.args.slice(0, program).some((arg) => arg.startsWith(`${name}=`))).toBe(false);
      expect(linux.args).toContain('PATH=/usr/bin');
      expect(linux.args.at(-1)).toBe('TYPO_AGENT_DIR=argument');
      // Without a key the harness runs on the profile's own sign-in.
      expect((await start(harnessId, undefined, false)).env[name]?.startsWith(dir)).toBe(true);
      const own = (await start(harnessId, undefined, true)).args;
      expect(own.some((arg) => arg.startsWith(`${name}=/home/me/.usagii/accounts/work/`))).toBe(
        true,
      );
    }
  });

  test('effort follows what the chosen model offers', () => {
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    const offers = (...values: string[]) => [
      { id: 'model', options: [] },
      { id: 'effort', options: ['default', ...values].map((value) => ({ value })) },
    ];
    expect(supportedEffort('max', levels, offers(...levels), 'effort')).toBe('max');
    // Opus 4.6 has no xhigh; Haiku 4.5 has no effort at all.
    expect(supportedEffort('xhigh', levels, offers('low', 'medium', 'high', 'max'), 'effort')).toBe(
      'high',
    );
    expect(supportedEffort('high', levels, [{ id: 'model' }], 'effort')).toBeNull();
    expect(supportedEffort('high', levels, undefined, 'effort')).toBe('high');
  });
});
