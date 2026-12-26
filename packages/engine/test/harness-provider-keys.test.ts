import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acceptsProvider,
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDERS,
  endpointReach,
  HARNESS_ONLY_PROVIDER_IDS,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { apiUrl, applyEndpoint } from '../src/providers/endpoint';

const KEY = 'sk-provider-secret-0001';
const folder = mkdtempSync(join(tmpdir(), 'usagii-keys-'));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const provider = (id: string): ProviderRecord => {
  const found = BUILTIN_PROVIDERS.find((p) => p.providerId === id);
  if (!found) throw new Error(id);
  return found;
};
const custom = (apiStyle: ProviderRecord['apiStyle'], baseUrl: string): ProviderRecord => ({
  ...provider('openkodo'),
  providerId: 'custom:acme',
  kind: 'custom',
  baseUrl,
  apiStyle,
});
const harness = (id: string) => {
  const found = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === id);
  if (!found) throw new Error(id);
  return found;
};
const launchOf = (id: string, wsl = false): LaunchResolution => ({
  manifest: harness(id),
  routeConfig: {} as LaunchResolution['routeConfig'],
  binaryPath: id,
  args: wsl ? ['PATH=/usr/bin', `/usr/bin/${id}`, ...harness(id).acpArgs] : harness(id).acpArgs,
  envAllowlist: [],
  ...(wsl ? { wsl: { engine: null } } : {}),
});
const point = (id: string, to: ProviderRecord, model = 'm1', wsl = false) => {
  const pointed = applyEndpoint(launchOf(id, wsl), to, KEY, model, null, folder);
  if (!pointed) throw new Error(`${id} refused ${to.providerId}`);
  return pointed;
};
const usable = (id: string): string[] =>
  BUILTIN_PROVIDERS.filter(
    (p) =>
      (p.accessMode === 'api_key' || p.accessMode === 'local') &&
      acceptsProvider(endpointReach(harness(id).customEndpoint), p),
  ).map((p) => p.providerId);

test('a key goes to every harness that can use it, and a vendor-only key to its own harness', () => {
  expect(usable('glm-acp-agent')).toEqual(['zai', 'zai-coding']);
  expect(usable('minimax-code')).toEqual(['minimax']);
  expect(usable('gitlab-duo')).toEqual(['gitlab']);
  expect(usable('bob')).toEqual(['bob']);
  expect(usable('autohand')).toEqual(['autohand']);
  expect(usable('stakpak')).toEqual(['anthropic', 'openai', 'stakpak']);
  expect(usable('deepagents')).toEqual(['anthropic', 'openai']);
  expect(usable('opencode')).toContain('zai');
  expect(usable('poolside')).toContain('poolside');
  expect(usable('vtcode')).not.toContain('xai');
  for (const id of HARNESS_ONLY_PROVIDER_IDS) {
    const takers = BUILTIN_HARNESS_MANIFESTS.filter((m) => usable(m.harnessId).includes(id));
    expect(takers.map((m) => m.harnessId)).toEqual([...providerBindingsOf(provider(id))]);
  }
});

test('the key is only ever in the environment', () => {
  for (const { harnessId } of BUILTIN_HARNESS_MANIFESTS) {
    for (const id of usable(harnessId)) {
      const { launch, env } = point(harnessId, provider(id));
      expect(JSON.stringify([launch.args, launch.sessionConfig ?? []])).not.toContain(KEY);
      const file = launch.args.find((arg) => /[\\/][a-f0-9]{12}(\/config\.toml)?$/.test(arg));
      if (file) {
        const path = file.endsWith('.toml') ? file : join(file, 'config.yaml');
        expect(readFileSync(path, 'utf8')).not.toContain(KEY);
      }
      if (provider(id).accessMode === 'api_key') expect(Object.values(env).join()).toContain(KEY);
    }
  }
});

test('each harness gets the provider the way it reads it', () => {
  expect(point('glm-acp-agent', provider('zai-coding'), 'glm-5.4').env).toEqual({
    Z_AI_API_KEY: KEY,
    ACP_GLM_BASE_URL: 'https://api.z.ai/api/coding/paas/v4',
    ACP_GLM_MODEL: 'glm-5.4',
  });
  const vtcode = point('vtcode', provider('google'), 'gemini-2.5-pro');
  expect(vtcode.env).toEqual({ GEMINI_API_KEY: KEY });
  expect(vtcode.launch.args).toEqual(['acp', '--provider', 'gemini', '--model', 'gemini-2.5-pro']);
  expect(point('poolside', provider('openai')).env.POOLSIDE_STANDALONE_BASE_URL).toBe(
    'https://api.openai.com/v1',
  );
  // DeepAgents adds `/v1` itself.
  expect(
    point('deepagents', custom('anthropic', 'https://x.example/v1')).env.ANTHROPIC_BASE_URL,
  ).toBe('https://x.example');
  const minimax = point('minimax-code', provider('minimax'), 'MiniMax-M3').launch;
  expect(minimax.sessionConfig).toEqual([{ configId: 'model', value: 'minimax/MiniMax-M3' }]);
  expect(minimax.manifest.savedLoginMethod).toBe('minimax-code-api-key-global');
});

test('settings files name the model, and the arguments point at them, also inside WSL', () => {
  const crow = point('crow-cli', custom('openai', 'http://127.0.0.1:8000'), 'vendor/m:free').launch;
  const home = crow.args[2] ?? '';
  expect(crow.args).toEqual(['acp', '--config-dir', home, '--model', 'vendor/m:free']);
  expect(JSON.parse(readFileSync(join(home, 'config.yaml'), 'utf8'))).toMatchObject({
    providers: { usagii: { base_url: 'http://127.0.0.1:8000/v1' } },
    models: { 'vendor/m:free': { provider: 'usagii', model: 'vendor/m:free' } },
  });
  const stakpak = point('stakpak', provider('anthropic'), 'claude-x').launch.args;
  expect(stakpak).toEqual(['--config', stakpak[1] ?? '', 'acp']);
  expect(Bun.TOML.parse(readFileSync(stakpak[1] ?? '', 'utf8'))).toMatchObject({
    profiles: {
      default: {
        model: 'claude-x',
        providers: { anthropic: { api_endpoint: 'https://api.anthropic.com/v1' } },
      },
    },
  });
  const inWsl = point('stakpak', provider('anthropic'), 'claude-x', true).launch.args;
  expect(inWsl.slice(0, 3)).toEqual(['PATH=/usr/bin', '/usr/bin/stakpak', '--config']);
  if (process.platform === 'win32') expect(inWsl[3]).toStartWith('/mnt/');
  expect(inWsl[4]).toBe('acp');
  expect(existsSync(stakpak[1] ?? '')).toBe(true);
});

test('a bare server address gets the path its API lives under', () => {
  expect(apiUrl(provider('openai'))).toBe('https://api.openai.com/v1');
  expect(apiUrl(provider('anthropic'))).toBe('https://api.anthropic.com/v1');
  expect(apiUrl(provider('google'))).toBe(
    'https://generativelanguage.googleapis.com/v1beta/openai',
  );
  expect(apiUrl(provider('zai'))).toBe('https://api.z.ai/api/paas/v4');
  const content = point('opencode', provider('xai')).env.OPENCODE_CONFIG_CONTENT ?? '';
  expect(content).toContain('"baseURL":"https://api.x.ai/v1"');
});

test('without a login of its own, an installed harness is listed but starts only with a provider', async () => {
  const registry = new HarnessRegistry();
  await probeInstalledHarnesses(registry, {
    resolveBinary: (candidate, id) =>
      id === 'vtcode' || id === 'autohand' ? `C:\\bin\\${candidate}` : null,
    runVersion: async () => '1.2.3',
  });
  expect(registry.isEndpointOnly('vtcode')).toBe(true);
  expect(() => registry.resolveLaunchable('vtcode')).toThrow();
  expect(() => registry.resolveLaunchable('vtcode', undefined, provider('groq'))).toThrow();
  expect(registry.resolveLaunchable('vtcode', undefined, provider('openai')).args).toEqual(['acp']);
  // Autohand has a sign-in of its own, so a key is optional.
  expect(registry.resolveLaunchable('autohand').args).toEqual(['--acp']);
});
