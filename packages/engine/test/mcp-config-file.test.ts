import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_HARNESS_MANIFESTS, harnessSupportsMcpTools } from '@usagii/shared';
import { resolveProbedMcpTools } from '../src/acp/handshake';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { applyTurnMcpConfigFile, materializeTurnMcpConfigFile } from '../src/mcp/config-file';
import type { McpTurn } from '../src/mcp/service';

function manifestOf(harnessId: string) {
  const m = BUILTIN_HARNESS_MANIFESTS.find((entry) => entry.harnessId === harnessId);
  if (!m) throw new Error(`missing manifest ${harnessId}`);
  return m;
}

function fakeLaunch(
  harnessId: string,
  wsl?: { readonly distro: string; readonly engine: string },
): LaunchResolution {
  const manifest = manifestOf(harnessId);
  return {
    manifest,
    routeConfig: {
      kind: 'officialBinary',
      harnessId,
      binaryPath: `/usr/bin/${harnessId}`,
      loginOwner: 'vendor-cli',
    },
    binaryPath: `/usr/bin/${harnessId}`,
    args: [...manifest.acpArgs],
    envAllowlist: [...manifest.envAllowlist],
    ...(wsl ? { wsl } : {}),
  };
}

function registryManifest(registry: HarnessRegistry, harnessId: string) {
  const found = registry.list().find((entry) => entry.harnessId === harnessId);
  if (!found) throw new Error(`missing registry manifest ${harnessId}`);
  return found;
}

describe('materializeTurnMcpConfigFile', () => {
  test('returns launch and servers untouched when manifest has no mcpConfigFlag', () => {
    const launch = fakeLaunch('claude-code');
    const servers = [{ name: 'usagii-subagents', command: 'engine', args: ['--mcp-spawn-bridge'] }];
    const result = materializeTurnMcpConfigFile({ launch, servers });
    expect(result.filePath).toBeNull();
    expect(result.launch).toBe(launch);
    expect(result.mcpServers).toBe(servers);
  });

  test('returns launch untouched when servers list is empty', () => {
    const launch = fakeLaunch('auggie');
    const result = materializeTurnMcpConfigFile({ launch, servers: [] });
    expect(result.filePath).toBeNull();
    expect(result.launch).toBe(launch);
    expect(result.mcpServers).toEqual([]);
  });

  test('removes files a crash left behind, but not a recent one or other settings', () => {
    const folder = mkdtempSync(join(tmpdir(), 'usagii-mcp-cfg-test-'));
    try {
      const old = join(folder, 'mcp-00000000-0000-0000-0000-000000000001.json');
      const recent = join(folder, 'mcp-00000000-0000-0000-0000-000000000002.json');
      const other = join(folder, 'endpoint.json');
      for (const path of [old, recent, other]) writeFileSync(path, '{}');
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      utimesSync(old, twoDaysAgo, twoDaysAgo);
      utimesSync(other, twoDaysAgo, twoDaysAgo);
      const servers = [{ name: 'a', command: 'engine', args: [] }];
      materializeTurnMcpConfigFile({ launch: fakeLaunch('auggie'), servers, folder }).cleanup();
      expect([old, recent, other].map((path) => existsSync(path))).toEqual([false, true, true]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('writes turn-scoped JSON config for auggie, appends --mcp-config, clears wire servers, and cleans up', () => {
    const folder = mkdtempSync(join(tmpdir(), 'usagii-mcp-cfg-test-'));
    try {
      const launch = fakeLaunch('auggie');
      const servers = [
        {
          name: 'usagii-subagents',
          command: '/opt/usagii/engine',
          args: ['--mcp-spawn-bridge'],
          env: { USAGII_TOKEN: 'turn-token-1' },
        },
        {
          name: 'github',
          command: '/opt/usagii/engine',
          args: ['--mcp-relay'],
        },
      ];
      const toolTurns: McpTurn[] = [];
      const applied = applyTurnMcpConfigFile({ launch, servers, toolTurns, folder });

      expect(applied.mcpServers).toEqual([]);
      expect(applied.launch.args.slice(-2)[0]).toBe('--mcp-config');
      const configPath = applied.launch.args.at(-1) as string;
      expect(existsSync(configPath)).toBe(true);

      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as {
        mcpServers: Record<
          string,
          { command: string; args: string[]; env?: Record<string, string> }
        >;
      };
      expect(parsed.mcpServers['usagii-subagents']).toEqual({
        command: '/opt/usagii/engine',
        args: ['--mcp-spawn-bridge'],
        env: { USAGII_TOKEN: 'turn-token-1' },
      });
      expect(parsed.mcpServers.github).toEqual({
        command: '/opt/usagii/engine',
        args: ['--mcp-relay'],
      });
      expect(toolTurns).toHaveLength(1);
      toolTurns[0]?.close();
      expect(existsSync(configPath)).toBe(false);
      // Cleanup is idempotent.
      toolTurns[0]?.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test('translates Windows drive paths to /mnt/<drive> for WSL launches', () => {
    const folder = mkdtempSync(join(tmpdir(), 'usagii-mcp-wsl-test-'));
    try {
      const launch = fakeLaunch('auggie', { distro: 'Ubuntu', engine: '/mnt/c/usagii/engine.exe' });
      const result = materializeTurnMcpConfigFile({
        launch,
        servers: [{ name: 'relay', command: '/mnt/c/usagii/engine.exe', args: ['--mcp-relay'] }],
        folder,
      });
      expect(result.filePath).not.toBeNull();
      const argPath = result.launch.args.at(-1) as string;
      expect(argPath).not.toContain('\\');
      result.cleanup();
      expect(existsSync(result.filePath as string)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('dynamic probed mcpTools capability resolution', () => {
  test('upgrades static mcpTools: false when initialize advertises mcpCapabilities', () => {
    const registry = new HarnessRegistry();
    expect(harnessSupportsMcpTools(registryManifest(registry, 'devin'))).toBe(false);

    const probed = resolveProbedMcpTools(
      manifestOf('devin'),
      { version: '3000.20.0', agentName: 'devin', mcpCapabilities: { http: true } },
      '3000.20.0',
    );
    expect(probed).toBe(true);
    registry.setProbedCapabilities('devin', { mcpTools: probed });
    expect(harnessSupportsMcpTools(registryManifest(registry, 'devin'))).toBe(true);

    // Clearing override restores static default.
    registry.setProbedCapabilities('devin', null);
    expect(harnessSupportsMcpTools(registryManifest(registry, 'devin'))).toBe(false);
  });

  test('downgrades legacy svkozak/pi-acp 0.0.x builds without mcpCapabilities to mcpTools: false', () => {
    const registry = new HarnessRegistry();
    expect(harnessSupportsMcpTools(registryManifest(registry, 'pi'))).toBe(true);

    const legacy = resolveProbedMcpTools(
      manifestOf('pi'),
      { version: '0.0.36', agentName: 'pi-acp', mcpCapabilities: null },
      '0.0.36',
    );
    expect(legacy).toBe(false);
    registry.setProbedCapabilities('pi', { mcpTools: legacy });
    expect(harnessSupportsMcpTools(registryManifest(registry, 'pi'))).toBe(false);

    // Upgraded @spacering/pi-acp 1.0.0 or @openma/pi-acp keeps mcpTools: true.
    expect(
      resolveProbedMcpTools(
        manifestOf('pi'),
        { version: '1.0.0', agentName: 'pi-acp', mcpCapabilities: null },
        '1.0.0',
      ),
    ).toBeUndefined();
    expect(
      resolveProbedMcpTools(
        manifestOf('pi'),
        { version: '0.1.9', agentName: '@openma/pi-acp', mcpCapabilities: { http: true } },
        '0.1.9',
      ),
    ).toBe(true);
  });

  test('jouzu defaults to mcpTools: false and upgrades dynamically when initialize advertises mcpCapabilities', () => {
    const registry = new HarnessRegistry();
    expect(harnessSupportsMcpTools(registryManifest(registry, 'jouzu'))).toBe(false);

    const probed = resolveProbedMcpTools(
      manifestOf('jouzu'),
      { version: '0.4.0', agentName: 'jouzu', mcpCapabilities: { http: true } },
      '0.4.0',
    );
    expect(probed).toBe(true);
    registry.setProbedCapabilities('jouzu', { mcpTools: probed, mcpHttp: true });
    const upgraded = registryManifest(registry, 'jouzu');
    expect(harnessSupportsMcpTools(upgraded)).toBe(true);
    expect(upgraded.capabilities.mcpHttp).toBe(true);
  });
});
