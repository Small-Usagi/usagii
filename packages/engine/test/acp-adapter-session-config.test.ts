import { afterEach, describe, expect, test } from 'bun:test';
import { type SpawnOptions, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessSessionConfigEntry } from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import type { LaunchResolution } from '../src/acp/registry';
import { supportedEffort } from '../src/adapters/acp/acp-adapter';
import { makeRecorderLaunch } from './helpers/launch';
import { cleanupTempDirs } from './helpers/temp-dir';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

function makeLaunch(sessionConfig: readonly HarnessSessionConfigEntry[]): LaunchResolution {
  return makeRecorderLaunch({
    envAllowlist: ['MOCK_ACP_RECORD_FILE', 'MOCK_ACP_REFUSE_CONFIG'],
    sessionConfig,
  });
}

function makeAdapter(
  dir: string,
  sessionConfig: readonly HarnessSessionConfigEntry[],
  refuse = false,
) {
  const env = {
    ...process.env,
    MOCK_ACP_RECORD_FILE: join(dir, 'record.ndjson'),
    MOCK_ACP_REFUSE_CONFIG: refuse ? '1' : '0',
  };
  // Exercise the ACP peer on this host even though the production path classifier is Windows/WSL.
  const spawnImpl = ((command: string, args: readonly string[], options: SpawnOptions) =>
    spawn(command, args, { ...options, cwd: dir })) as typeof spawn;
  return new AcpAdapter({
    launch: makeLaunch(sessionConfig),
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
