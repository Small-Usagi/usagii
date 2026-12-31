import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acceptsProvider,
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDERS,
  endpointReach,
  HARNESS_ONLY_PROVIDER_IDS,
  MAX_LIST_MODELS,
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
  expect(usable('deepagents')).toEqual([
    'anthropic',
    'openai',
    'freemodel',
    'minimax-cn',
    'rayline',
    'subconscious',
    'thinkingmachines',
  ]);
  expect(usable('opencode')).toContain('zai');
  expect(usable('poolside')).toContain('poolside');
  expect(usable('vtcode')).not.toContain('xai');
  expect(usable('gemini-cli')).toEqual(['google']);
  // Muse Code and Codex only speak the Responses API, which Z.ai does not document.
  expect(usable('muse-code')).toEqual(expect.arrayContaining(['muse', 'openai', 'openrouter']));
  expect(usable('muse-code')).not.toContain('zai');
  expect(usable('codex')).toEqual(expect.arrayContaining(['openai', 'openrouter', 'xai']));
  expect(usable('codex')).not.toContain('zai');
  // The same holds for the gateways: only the ones that document the Responses API.
  const responses = [
    'bynara',
    'apmix',
    'deeprelay',
    'unorouter',
    'anyrouter',
    'zdr-router',
    'orcarouter',
    'fireworks',
    'vercel',
    'vercel-token-pass',
    'xiaomi-token-plan-cn',
    'xiaomi-token-plan-sgp',
    'nanogpt',
    'zerogpu',
    'tencent-tokenhub',
    'tencent-token-plan',
    'fastrouter',
    'perplexity',
    'subq',
    'wafer',
    'hyper',
    'agnes',
    'alibaba-cn',
    'alibaba-hk',
    'coralbricks',
    'digitalocean',
    'modal',
    'deepinfra',
    'martllm',
    'baidu',
    'routerplus',
    'open-design',
    'kilo',
    'commandcode',
    'opencode-zen',
    'xiaomi',
  ];
  const chatOnly = [
    'shisa',
    'ccode',
    'deploy',
    'entrim',
    'zhipu',
    'inferx',
    'tencent-coding-plan',
    'nvidia',
    'agentrouter',
    'alibaba-us',
    'alibaba-coding-plan',
    'alibaba-coding-plan-cn',
    'longcat',
    'neuralwatt',
    'ollama-cloud',
    'stepfun',
    'stepfun-cn',
    'stepfun-step-plan',
    'stepfun-step-plan-cn',
    'huggingface',
    'runware',
    'baidu-cn',
    'jatevo',
    'synthetic',
    'numes',
    'cline-pass',
    'nous',
  ];
  expect(usable('codex')).toEqual(expect.arrayContaining(responses));
  for (const id of chatOnly) expect(usable('codex')).not.toContain(id);
  expect(usable('opencode')).toEqual(expect.arrayContaining([...responses, ...chatOnly]));
  for (const id of [
    'goose',
    'deepseek-harness',
    'grok-build',
    'qwen-code',
    'junie',
    'hermes',
    'crush',
    'step-code',
    'typo',
  ]) {
    expect(usable(id)).toEqual(expect.arrayContaining(['anthropic', 'openai', 'xai', 'deepseek']));
  }
  // These run on their own account only.
  for (const id of ['cursor-agent', 'auggie', 'kiro-cli', 'devin']) expect(usable(id)).toEqual([]);
  // Command Code's key also works in other harnesses.
  expect(usable('command-code')).toEqual(['commandcode']);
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
      if (provider(id).accessMode === 'api_key') expect(Object.values(env).join()).toContain(KEY);
    }
  }
  const files = (readdirSync(folder, { recursive: true }) as string[])
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile());
  expect(files.length).toBeGreaterThan(10);
  for (const path of files) expect(readFileSync(path, 'utf8')).not.toContain(KEY);
});

test('a harness with a sign-in of its own is pointed at the key for that launch only', () => {
  const kimi = point('kimi-code', provider('kimi-coding'), 'k');
  expect(kimi.env.KIMI_MODEL_BASE_URL).toBe('https://api.kimi.ai/coding/v1');
  const grok = point('grok-build', provider('xai'), 'grok-4').launch;
  expect(grok.manifest.savedLoginMethod).toBe('xai.api_key');
  expect(harness('grok-build').savedLoginMethod).toBe('cached_token');

  // Any other provider goes in as a model of its own, away from the saved sign-in.
  const other = point('grok-build', provider('anthropic'), 'claude-x');
  const toml = readFileSync(join(other.env.GROK_HOME ?? '', 'config.toml'), 'utf8');
  expect(Bun.TOML.parse(toml)).toMatchObject({
    model: { usagii: { model: 'claude-x', base_url: 'https://api.anthropic.com/v1' } },
  });
  expect(other.launch.sessionConfig).toEqual([{ configId: 'model', value: 'usagii' }]);
  const dsh = point('deepseek-harness', provider('zai'), 'glm-5');
  const patch = readFileSync(join(dsh.env.DSH_HOME ?? '', 'cordis.patch.yml'), 'utf8');
  expect(JSON.parse(patch)[0].insert[0].config).toMatchObject({
    api: 'openai-completions',
    baseURL: 'https://api.z.ai/api/paas/v4',
    models: [{ id: 'glm-5' }],
  });
  expect(point('muse-code', provider('openrouter')).launch.args).toContain(
    'endpoint_transport.base_url="https://openrouter.ai/api/v1"',
  );

  const junie = point('junie', provider('google'), 'vendor/m:free');
  const folderArg = junie.launch.args.find((arg) => arg.startsWith('--model-location=')) ?? '';
  const profile = join(folderArg.slice('--model-location='.length), 'usagii.json');
  expect(JSON.parse(readFileSync(profile, 'utf8'))).toMatchObject({
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    id: 'vendor/m:free',
  });
  for (const id of ['kilo', 'mimo-code']) {
    const path = Object.values(point(id, provider('openai'), 'm"1').env).find((v) =>
      v.endsWith('usagii.json'),
    );
    expect(JSON.parse(readFileSync(path ?? '', 'utf8')).provider.usagii.models).toEqual({
      'm"1': { name: 'm"1' },
    });
  }
});

test("a recipe's own model name replaces the plain one, and other session options stay", () => {
  const mode = { configId: 'mode', value: 'plan' };
  const options = (id: string) =>
    applyEndpoint(
      { ...launchOf(id), sessionConfig: [{ configId: 'model', value: 'm1' }, mode] },
      provider('openai'),
      KEY,
      'm1',
      null,
      folder,
    )?.launch.sessionConfig;
  expect(options('kilo')).toEqual([{ configId: 'model', value: 'usagii/m1' }, mode]);
  expect(options('kimi-code')).toEqual([mode]);
  expect(options('codex')).toEqual([{ configId: 'model', value: 'm1' }, mode]);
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
  // So does Claude Code.
  expect(point('claude-code', provider('minimax-cn')).env.ANTHROPIC_BASE_URL).toBe(
    'https://api.minimax.cn/anthropic',
  );
  // Aider reads the project's `.env` over its environment: our file and `--set-env` come after it.
  const aider = point('aider', custom('anthropic', 'https://x.example/v1'), 'claude-x');
  const [, file = ''] = aider.launch.args;
  expect(aider.launch.args).toEqual([
    ...['--env-file', file, '--model', 'anthropic/claude-x'],
    ...['--set-env', 'ANTHROPIC_API_BASE=https://x.example'],
    ...['--set-env', 'ANTHROPIC_BASE_URL=https://x.example'],
  ]);
  expect(readFileSync(file, 'utf8')).toBe('ANTHROPIC_API_KEY=${USAGII_ENDPOINT_API_KEY}\n');
  expect(aider.env).toEqual({ USAGII_ENDPOINT_API_KEY: KEY });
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

test('an endpoint is used in the format it was given', () => {
  const url = 'https://x.example/v1';
  const gemini = { ...custom('custom', 'https://x.example/v1beta'), apiFormat: 'google-genai-x' };
  const takers = (to: ProviderRecord) =>
    BUILTIN_HARNESS_MANIFESTS.filter((m) =>
      acceptsProvider(endpointReach(m.customEndpoint), to),
    ).map((m) => m.harnessId);
  expect(takers(custom('openai', url))).not.toContain('codex');
  expect(takers(custom('openai-responses', url))).toEqual(
    expect.arrayContaining(['codex', 'muse-code', 'opencode', 'pi', 'kimi-code', 'junie']),
  );
  expect(takers(gemini).sort()).toEqual([
    'deepseek-harness',
    'oh-my-pi',
    'pi',
    'step-code',
    'typo',
  ]);

  const dsh = (to: ProviderRecord) =>
    JSON.parse(
      readFileSync(
        join(point('deepseek-harness', to).env.DSH_HOME ?? '', 'cordis.patch.yml'),
        'utf8',
      ),
    )[0].insert[0].config;
  expect(dsh(gemini)).toMatchObject({
    api: 'google-genai-x',
    baseURL: 'https://x.example/v1beta',
  });
  expect(dsh(custom('openai-responses', url)).api).toBe('openai-responses');
  expect(point('copilot-cli', custom('openai-responses', url)).env.COPILOT_PROVIDER_WIRE_API).toBe(
    'responses',
  );
  expect(point('opencode', custom('openai-responses', url)).env.OPENCODE_CONFIG_CONTENT).toContain(
    '@opencode/ai/providers/openai"',
  );
});

test('a model name with quotes stays valid JSON in variables and session options', () => {
  const model = 'm"1\\x';
  const vibe = point('mistral-vibe', provider('openai'), model).env;
  expect(JSON.parse(vibe.VIBE_MODELS ?? '')).toEqual([
    { name: model, provider: 'usagii', alias: model },
  ]);
  expect(JSON.parse(vibe.VIBE_PROVIDERS ?? '')[0].api_base).toBe('https://api.openai.com/v1');
  expect(vibe.VIBE_ACTIVE_MODEL).toBe(model);
  for (const [id, name] of [
    ['openai', 'usagii'],
    ['deepseek', 'deepseek-official'],
  ] as const) {
    const option = point('deepseek-harness', provider(id), model).launch.sessionConfig?.[0];
    expect(JSON.parse(String(option?.value))).toEqual([name, model]);
  }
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

test('Crush gets settings of its own, and adds the /v1 of an Anthropic address itself', () => {
  const settings = (to: string) => {
    const { env } = point('crush', provider(to), 'some/model');
    expect(env.CRUSH_GLOBAL_DATA).toBe(`${env.CRUSH_GLOBAL_CONFIG}/data`);
    return JSON.parse(readFileSync(join(env.CRUSH_GLOBAL_CONFIG ?? '', 'crush.json'), 'utf8'));
  };
  const hyper = settings('hyper');
  expect(hyper.providers.usagii).toMatchObject({
    type: 'completions',
    base_url: 'https://hyper.charm.land/v1',
    api_key: '$USAGII_ENDPOINT_API_KEY',
    models: [{ id: 'some/model' }],
  });
  // Titles and summaries go to the same key, not to another provider of the user's.
  expect(hyper.models.small).toEqual({ provider: 'usagii', model: 'some/model' });
  expect(settings('anthropic').providers.usagii).toMatchObject({
    type: 'messages',
    base_url: 'https://api.anthropic.com',
  });
});

test('Step Code reads its settings beside its agent folder, never the ones the user saved', () => {
  const { env } = point('step-code', provider('stepfun'), 'some/model');
  const folder = (env.STEP_CODING_AGENT_DIR ?? '').replace(/[\\/]agent$/, '');
  expect(folder).not.toBe(env.STEP_CODING_AGENT_DIR);
  expect(JSON.parse(readFileSync(join(folder, 'models.json'), 'utf8')).providers.usagii).toEqual({
    name: 'Usagii',
    baseUrl: 'https://api.stepfun.ai/v1',
    api: 'openai-completions',
    apiKey: '$USAGII_ENDPOINT_API_KEY',
    models: [{ id: 'some/model' }],
  });
});

test('Typo runs on the key alone, in a folder without the sign-ins the user has in it', () => {
  const { launch, env } = point('typo', provider('anthropic'), 'some/model');
  const folder = env.TYPO_AGENT_DIR ?? '';
  expect(JSON.parse(readFileSync(join(folder, 'models.json'), 'utf8')).providers).toEqual({
    usagii: {
      name: 'Usagii',
      baseUrl: 'https://api.anthropic.com',
      api: 'anthropic-messages',
      apiKey: '$USAGII_ENDPOINT_API_KEY',
      models: [{ id: 'some/model' }],
    },
  });
  // Without it the first request could go to another provider.
  expect(launch.args).toEqual(['acp', '--permission-mode', 'ask', '--model', 'usagii/some/model']);
  expect(env.TYPO_SESSION_DIR).not.toStartWith(folder + '/s');
});

test('Blackbox takes its own key, at its own address and whatever provider was picked in it', () => {
  expect(usable('blackbox')).toEqual(['blackbox']);
  const { launch, env } = point('blackbox', provider('blackbox'), 'blackboxai/some/model');
  expect(env.BLACKBOX_API_KEY).toBe(KEY);
  expect(env.BLACKBOX_API_BASE_URL).toBe('https://api.blackbox.ai');
  expect(launch.args).toEqual([
    '--experimental-acp',
    '--approval-mode',
    'default',
    '--model',
    'blackboxai/some/model',
  ]);
  const settings = JSON.parse(readFileSync(env.BLACKBOX_CODE_SYSTEM_SETTINGS_PATH ?? '', 'utf8'));
  expect(settings.security.auth).toEqual({
    selectedType: 'blackbox-api',
    selectedProvider: 'blackbox',
  });
});

test('OpenCode starts with the longest list there can be, and gets the picked model of it', () => {
  const models = Array.from({ length: MAX_LIST_MODELS }, (_, at) => ({
    modelId: `some-vendor/some-model-with-a-long-name-${at}`,
  }));
  const picked = models.at(-1)?.modelId ?? '';
  const { env } = point(
    'opencode',
    { ...custom('openai', 'https://x.example/v1'), models },
    picked,
  );
  const content = env.OPENCODE_CONFIG_CONTENT ?? '';
  // What Windows takes in one variable.
  expect(content.length).toBeLessThan(32_767);
  const config = JSON.parse(content);
  expect(config.model).toBe(`usagii-custom-acme/${picked}`);
  const sent = Object.keys(config.providers['usagii-custom-acme'].models);
  expect(sent[0]).toBe(picked);
  expect(sent.length).toBeGreaterThan(200);
});

test('"default" is a model like any other at a custom endpoint', () => {
  const at = (to: ProviderRecord) => point('kilo', to, 'default').launch.sessionConfig ?? [];
  expect(JSON.stringify(at(custom('openai', 'https://x.example/v1')))).toContain('default');
});
