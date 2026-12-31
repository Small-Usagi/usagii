import type { CustomEndpointMapping, EndpointRecipe, ProviderApiStyle } from './acp-manifest';

const KEY = 'USAGII_ENDPOINT_API_KEY';

/** In a settings file a placeholder brings its own quotes. */
const quoted = (text: string): string => (text.startsWith('{') ? text : `"${text}"`);

type ByStyle = Partial<Record<ProviderApiStyle, EndpointRecipe>>;
const byStyle = (recipes: ByStyle) => ({
  styles: Object.keys(recipes) as ProviderApiStyle[],
  byStyle: recipes,
});

/** Pi's names for the formats. Oh My Pi, DeepSeek Harness and Step Code are built on the same library; Typo is a port of Pi. */
const piFormats = (recipe: (api: string, url: string) => EndpointRecipe) =>
  byStyle({
    openai: recipe('openai-completions', '{apiUrl}'),
    'openai-responses': recipe('openai-responses', '{apiUrl}'),
    anthropic: recipe('anthropic-messages', '{baseUrl}'),
    custom: recipe('{apiFormat}', '{apiUrl}'),
  });

const pi = (api: string, url: string): EndpointRecipe => ({
  // Its sessions stay in one place, so a chat goes on after a change of model.
  env: {
    [KEY]: '{apiKey}',
    PI_CODING_AGENT_DIR: '{folder}',
    PI_CODING_AGENT_SESSION_DIR: '{folder}/../sessions',
  },
  file: {
    name: 'models.json',
    content: `{"providers":{"usagii":{"baseUrl":${url},"api":${quoted(api)},"apiKey":"$${KEY}","models":[{"id":{model}}]}}}`,
  },
  modelOption: { configId: 'model', value: 'usagii/{model}' },
});

const ohMyPi = (api: string, url: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}' },
  args: ['--extension', '{file}'],
  file: {
    name: 'usagii.ts',
    content: `export default (pi: any) => pi.registerProvider("usagii", { baseUrl: ${url}, api: ${quoted(api)}, apiKey: "${KEY}", models: [{ id: {model}, name: {model}, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192 }] });\n`,
  },
  modelOption: { configId: 'model', value: 'usagii/{model}' },
});

/** Kilo and MiMo Code are built on OpenCode and read its older settings format. */
const openCodeFork = (configVariable: string): CustomEndpointMapping => {
  const recipe = (npm: string): EndpointRecipe => ({
    env: { [KEY]: '{apiKey}', [configVariable]: '{file}' },
    file: {
      name: 'usagii.json',
      content: `{"provider":{"usagii":{"name":"Usagii","npm":"${npm}","options":{"baseURL":{apiUrl},"apiKey":"{env:${KEY}}"},"models":{{model}:{"name":{model}}}}}}`,
    },
    modelOption: { configId: 'model', value: 'usagii/{model}' },
  });
  return byStyle({
    openai: recipe('@ai-sdk/openai-compatible'),
    'openai-responses': recipe('@ai-sdk/openai'),
    anthropic: recipe('@ai-sdk/anthropic'),
  });
};

/** Settings and data of its own, so neither the user's Crush sign-ins nor their small model are used. */
const crush = (type: string, url: string): EndpointRecipe => ({
  env: {
    [KEY]: '{apiKey}',
    CRUSH_GLOBAL_CONFIG: '{folder}',
    CRUSH_GLOBAL_DATA: '{folder}/data',
  },
  file: {
    name: 'crush.json',
    content: `{"providers":{"usagii":{"name":"Usagii","type":"${type}","base_url":${url},"api_key":"$${KEY}","models":[{"id":{model},"name":{model},"context_window":128000,"default_max_tokens":8192}]}},"models":{"large":{"provider":"usagii","model":{model}},"small":{"provider":"usagii","model":{model}}}}`,
  },
  modelOption: { configId: 'model', value: 'usagii/{model}' },
});

/**
 * Aider reads `.env` files over its own environment, a project's too. The last file wins, so ours hands it the key (by
 * name only), and `--set-env` comes after all of them.
 */
const aider = (prefix: string, name: string, address: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}' },
  args: [
    ...['--env-file', '{file}', '--model', `${prefix}/{model}`],
    ...['--set-env', `${name}_API_BASE=${address}`, '--set-env', `${name}_BASE_URL=${address}`],
  ],
  file: { name: 'aider.env', content: `${name}_API_KEY=\${${KEY}}\n` },
});

const cline = (provider: string): EndpointRecipe => ({
  env: {
    CLINE_API_KEY: '{apiKey}',
    CLINE_PROVIDER: provider,
    CLINE_MODEL: '{model}',
    CLINE_PROVIDER_SETTINGS_PATH: '{file}',
  },
  file: {
    name: 'providers.json',
    content: `{"version":1,"lastUsedProvider":"${provider}","modes":{},"providers":{"${provider}":{"settings":{"provider":"${provider}","model":{model},"baseUrl":{apiUrl}},"updatedAt":"2026-01-01T00:00:00.000Z","tokenSource":"manual"}}}`,
  },
  modelOption: { configId: 'model', value: '{model}' },
});

const kimi = (type: string, url: string): EndpointRecipe => ({
  env: {
    KIMI_MODEL_NAME: '{model}',
    KIMI_MODEL_API_KEY: '{apiKey}',
    KIMI_MODEL_BASE_URL: url,
    KIMI_MODEL_PROVIDER_TYPE: type,
  },
});

const copilot = (type: string, url: string, format?: string): EndpointRecipe => ({
  env: {
    COPILOT_PROVIDER_TYPE: type,
    COPILOT_PROVIDER_BASE_URL: url,
    COPILOT_PROVIDER_API_KEY: '{apiKey}',
    COPILOT_MODEL: '{model}',
    ...(format ? { COPILOT_PROVIDER_WIRE_API: format } : {}),
  },
});

const vibe = (style: string, url: string): EndpointRecipe => ({
  env: {
    [KEY]: '{apiKey}',
    VIBE_ACTIVE_MODEL: '{model}',
    VIBE_PROVIDERS: `[{"name":"usagii","api_base":"${url}","api_key_env_var":"${KEY}","api_style":"${style}"}]`,
    VIBE_MODELS: '[{"name":"{model}","provider":"usagii","alias":"{model}"}]',
  },
});

const hermes = (mode: string, url: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}', HERMES_HOME: '{folder}' },
  file: {
    name: 'config.yaml',
    content: `{"model":{"provider":"custom:usagii","default":{model}},"custom_providers":[{"name":"usagii","base_url":${url},"key_env":"${KEY}","api_mode":"${mode}"}]}`,
  },
});

const qwen = (type: 'openai' | 'anthropic', url: string): EndpointRecipe => {
  const name = type === 'openai' ? 'OPENAI' : 'ANTHROPIC';
  return {
    env: {
      [`${name}_API_KEY`]: '{apiKey}',
      [`${name}_BASE_URL`]: url,
      [`${name}_MODEL`]: '{model}',
    },
    args: ['--auth-type', type, '--model', '{model}'],
  };
};

/** `more`: Junie and Grok send every key as `Bearer`; Anthropic's own header goes along. */
const junie = (type: string, url: string, more = ''): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}' },
  args: ['--model-location={folder}', '--model=custom:usagii'],
  file: {
    name: 'usagii.json',
    content: `{"baseUrl":${url},"id":{model},"apiType":"${type}","apiKey":"\${${KEY}}"${more}}`,
  },
});

const grok = (backend: string, more = ''): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}', GROK_HOME: '{folder}' },
  file: {
    name: 'config.toml',
    // Without `session_summary` it asks the provider for a Grok model to name the chat.
    content: `[models]
default = "usagii"
session_summary = "usagii"

[model.usagii]
model = {model}
name = {model}
base_url = {apiUrl}
env_key = "${KEY}"
api_backend = "${backend}"
context_window = 128000
${more}`,
  },
  modelOption: { configId: 'model', value: 'usagii' },
});

const deepSeekHarness = (api: string, url: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}', DSH_HOME: '{folder}' },
  file: {
    name: 'cordis.patch.yml',
    content: `[{"insert":[{"id":"llm-usagii","name":"@deepseek-ai/dsh-llm-pi-ai/provider","config":{"provider":"usagii","displayName":"Usagii","apiKeyEnv":"${KEY}","api":${quoted(api)},"baseURL":${url},"models":[{"id":{model}}]}}]}]`,
  },
  modelOption: { configId: 'model', value: '["usagii","{model}"]' },
});

/** Its settings sit beside the agent folder, not in it. Over ACP its chats always stay under that folder. */
const stepCode = (api: string, url: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}', STEP_CODING_AGENT_DIR: '{folder}/agent' },
  file: {
    name: 'models.json',
    content: `{"providers":{"usagii":{"name":"Usagii","baseUrl":${url},"api":${quoted(api)},"apiKey":"$${KEY}","models":[{"id":{model}}]}}}`,
  },
  modelOption: { configId: 'model', value: '["usagii","{model}"]' },
});

/** `--model` keeps it on this key from the start. In a folder of its own it finds no Freepi sign-in either. */
const typo = (api: string, url: string): EndpointRecipe => ({
  env: {
    [KEY]: '{apiKey}',
    TYPO_AGENT_DIR: '{folder}',
    TYPO_SESSION_DIR: '{folder}/../sessions',
  },
  args: ['--model', 'usagii/{model}'],
  file: {
    name: 'models.json',
    content: `{"providers":{"usagii":{"name":"Usagii","baseUrl":${url},"api":${quoted(api)},"apiKey":"$${KEY}","models":[{"id":{model}}]}}}`,
  },
  modelOption: { configId: 'model', value: 'usagii/{model}' },
});

const MUSE_ELSEWHERE: EndpointRecipe = {
  env: { META_API_KEY: '{apiKey}', MUSE_MODEL: '{model}' },
  args: ['-c', 'endpoint_transport.base_url="{apiUrl}"', '-c', 'endpoint_transport.auth="bearer"'],
};

/** The vendor's own key, for a harness that picks the model itself. */
const ownKey = (
  providerId: string,
  env: EndpointRecipe['env'],
  more: Pick<EndpointRecipe, 'modelOption'> = {},
): CustomEndpointMapping => ({
  styles: [],
  providers: { [providerId]: { env, ...more } },
});

/** The same option its own sign-in uses; "default" leaves the choice to the harness. */
const ACP_MODEL = { modelOption: { configId: 'model', value: '{model}' } } as const;

/** A key of the CodeBuddy account, which WorkBuddy shares. Unlike another vendor's key it needs no address. */
const codeBuddyAccount = (site: Record<string, string> = {}): EndpointRecipe => ({
  env: { CODEBUDDY_API_KEY: '{apiKey}', ...site },
  args: ['--model', '{model}'],
});

/**
 * @primitive HARNESS_KEY_RECIPES
 * @invariants How harnesses with a sign-in of their own are pointed at a provider's key. The key is an extra: without a
 * provider they start as before. Each recipe was run with the real program and a stand-in API, except the vendors' own
 * keys for CodeBuddy, Junie, Command Code, Factory Droid, Amp, Qoder and Blackbox: those come from their documentation.
 * @consumers `BUILTIN_HARNESS_MANIFESTS`
 */
export const HARNESS_KEY_RECIPES = {
  // Its own home folder: a saved Google sign-in would win over the key otherwise.
  'gemini-cli': {
    styles: [],
    providers: {
      google: {
        env: {
          GEMINI_API_KEY: '{apiKey}',
          GOOGLE_GEMINI_BASE_URL: '{baseUrl}',
          GEMINI_DEFAULT_AUTH_TYPE: 'gemini-api-key',
          GEMINI_CLI_HOME: '{folder}',
          GEMINI_MODEL: '{model}',
        },
        file: { name: 'usagii.json', content: '{}' },
      },
    },
  },
  pi: piFormats(pi),
  'oh-my-pi': piFormats(ohMyPi),
  // Installs its Anthropic package on first use; that first message fails.
  hermes: byStyle({
    openai: hermes('chat_completions', '{apiUrl}'),
    anthropic: hermes('anthropic_messages', '{baseUrl}'),
  }),
  'copilot-cli': byStyle({
    openai: copilot('openai', '{apiUrl}'),
    'openai-responses': copilot('openai', '{apiUrl}', 'responses'),
    anthropic: copilot('anthropic', '{baseUrl}'),
  }),
  'grok-build': {
    ...byStyle({
      openai: grok('chat_completions'),
      'openai-responses': grok('responses'),
      anthropic: grok('messages', `env_http_headers = { "x-api-key" = "${KEY}" }\n`),
    }),
    providers: {
      xai: {
        env: {
          XAI_API_KEY: '{apiKey}',
          GROK_XAI_API_BASE_URL: '{apiUrl}',
          GROK_MODELS_BASE_URL: '{apiUrl}',
        },
        loginMethod: 'xai.api_key',
        modelOption: { configId: 'model', value: '{model}' },
      },
    },
  },
  'kimi-code': byStyle({
    openai: kimi('openai', '{apiUrl}'),
    'openai-responses': kimi('openai_responses', '{apiUrl}'),
    anthropic: kimi('anthropic', '{baseUrl}'),
  }),
  'qwen-code': byStyle({
    openai: qwen('openai', '{apiUrl}'),
    anthropic: qwen('anthropic', '{baseUrl}'),
  }),
  goose: byStyle({
    openai: {
      env: {
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: '{model}',
        OPENAI_API_KEY: '{apiKey}',
        OPENAI_HOST: '{apiUrl}',
        OPENAI_BASE_PATH: 'chat/completions',
      },
    },
    anthropic: {
      env: {
        GOOSE_PROVIDER: 'anthropic',
        GOOSE_MODEL: '{model}',
        ANTHROPIC_API_KEY: '{apiKey}',
        ANTHROPIC_HOST: '{baseUrl}',
      },
    },
  }),
  'codebuddy-code': {
    styles: ['openai'],
    byStyle: {
      openai: {
        env: {
          CODEBUDDY_API_KEY: '{apiKey}',
          CODEBUDDY_BASE_URL: '{apiUrl}',
          CODEBUDDY_MODEL: '{model}',
        },
        args: ['--model', '{model}'],
      },
    },
    providers: {
      workbuddy: codeBuddyAccount(),
      'workbuddy-cn': codeBuddyAccount({ CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' }),
    },
  },
  'mistral-vibe': byStyle({
    openai: vibe('openai', '{apiUrl}'),
    'openai-responses': vibe('openai-responses', '{apiUrl}'),
    anthropic: vibe('anthropic', '{baseUrl}'),
  }),
  aider: byStyle({
    openai: aider('openai', 'OPENAI', '{apiUrl}'),
    anthropic: aider('anthropic', 'ANTHROPIC', '{baseUrl}'),
  }),
  crush: byStyle({
    openai: crush('completions', '{apiUrl}'),
    'openai-responses': crush('responses', '{apiUrl}'),
    // It adds `/v1` itself (1.2.1), unlike its documentation.
    anthropic: crush('messages', '{baseUrl}'),
  }),
  kilo: openCodeFork('KILO_CONFIG'),
  cline: byStyle({ openai: cline('openai-compatible'), anthropic: cline('anthropic') }),
  junie: {
    ...byStyle({
      openai: junie('OpenAICompletion', '{chatUrl}'),
      'openai-responses': junie('OpenAIResponses', '{responsesUrl}'),
      anthropic: junie('Anthropic', '{messagesUrl}', `,"extraHeaders":{"x-api-key":"\${${KEY}}"}`),
    }),
    providers: { junie: { env: { JUNIE_API_KEY: '{apiKey}' }, ...ACP_MODEL } },
  },
  'deepseek-harness': {
    ...piFormats(deepSeekHarness),
    providers: {
      deepseek: {
        env: { DEEPSEEK_API_KEY: '{apiKey}' },
        modelOption: { configId: 'model', value: '["deepseek-official","{model}"]' },
      },
    },
  },
  'step-code': piFormats(stepCode),
  typo: piFormats(typo),
  'mimo-code': openCodeFork('MIMOCODE_CONFIG'),
  'muse-code': {
    ...byStyle({ 'openai-responses': MUSE_ELSEWHERE }),
    providers: { muse: { env: { META_API_KEY: '{apiKey}', MUSE_MODEL: '{model}' } } },
  },
  // GitLab checks the token itself; Duo picks the model.
  'gitlab-duo': ownKey('gitlab', {
    GITLAB_TOKEN: '{apiKey}',
    GITLAB_BASE_URL: '{baseUrl}',
    GITLAB_URL: '{baseUrl}',
  }),
  // Command Code's API and its harness take the same key and the same model names.
  'command-code': {
    styles: [],
    providers: {
      commandcode: {
        env: { COMMAND_CODE_API_KEY: '{apiKey}' },
        modelOption: { configId: 'model', value: '{model}' },
      },
    },
  },
  'factory-droid': ownKey('factory', { FACTORY_API_KEY: '{apiKey}' }, ACP_MODEL),
  // The address is set too: a project's `.env` could name another one. The file wins over the user's own choice.
  blackbox: {
    styles: [],
    providers: {
      blackbox: {
        env: {
          BLACKBOX_API_KEY: '{apiKey}',
          BLACKBOX_API_BASE_URL: '{baseUrl}',
          BLACKBOX_CODE_SYSTEM_SETTINGS_PATH: '{file}',
        },
        args: ['--model', '{model}'],
        file: {
          name: 'settings.json',
          content:
            '{"security":{"auth":{"selectedType":"blackbox-api","selectedProvider":"blackbox"}}}',
        },
      },
    },
  },
  amp: ownKey('amp', { AMP_API_KEY: '{apiKey}' }, ACP_MODEL),
  qoder: ownKey('qoder', { QODER_PERSONAL_ACCESS_TOKEN: '{apiKey}' }),
} satisfies Record<string, CustomEndpointMapping>;
