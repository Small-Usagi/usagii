import type { CustomEndpointMapping, EndpointRecipe } from './acp-manifest';

const KEY = 'USAGII_ENDPOINT_API_KEY';

const bothStyles = (openai: EndpointRecipe, anthropic: EndpointRecipe): CustomEndpointMapping => ({
  styles: ['openai', 'anthropic'],
  byStyle: { openai, anthropic },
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
    content: `{"providers":{"usagii":{"baseUrl":${url},"api":"${api}","apiKey":"$${KEY}","models":[{"id":{model}}]}}}`,
  },
  modelOption: { configId: 'model', value: 'usagii/{model}' },
});

const ohMyPi = (api: string, url: string): EndpointRecipe => ({
  env: { [KEY]: '{apiKey}' },
  args: ['--extension', '{file}'],
  file: {
    name: 'usagii.ts',
    content: `export default (pi: any) => pi.registerProvider("usagii", { baseUrl: ${url}, api: "${api}", apiKey: "${KEY}", models: [{ id: {model}, name: {model}, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192 }] });\n`,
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
  return bothStyles(recipe('@ai-sdk/openai-compatible'), recipe('@ai-sdk/anthropic'));
};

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

const copilot = (type: string, url: string): EndpointRecipe => ({
  env: {
    COPILOT_PROVIDER_TYPE: type,
    COPILOT_PROVIDER_BASE_URL: url,
    COPILOT_PROVIDER_API_KEY: '{apiKey}',
    COPILOT_MODEL: '{model}',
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

/**
 * @primitive HARNESS_KEY_RECIPES
 * @invariants How harnesses with a sign-in of their own are pointed at a provider's key. The key is an extra: without a
 * provider they start as before. Each recipe was run with the real program and a stand-in API. A harness that sends an
 * Anthropic key in a way `api.anthropic.com` refuses (`Authorization: Bearer`) only gets the OpenAI style.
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
  pi: bothStyles(pi('openai-completions', '{apiUrl}'), pi('anthropic-messages', '{baseUrl}')),
  'oh-my-pi': bothStyles(
    ohMyPi('openai-completions', '{apiUrl}'),
    ohMyPi('anthropic-messages', '{baseUrl}'),
  ),
  hermes: {
    styles: ['openai'],
    byStyle: {
      openai: {
        env: { [KEY]: '{apiKey}', HERMES_HOME: '{folder}' },
        file: {
          name: 'config.yaml',
          content: `{"model":{"provider":"custom","default":{model},"base_url":{apiUrl},"key_env":"${KEY}","api_mode":"chat_completions"}}`,
        },
      },
    },
  },
  'copilot-cli': bothStyles(copilot('openai', '{apiUrl}'), copilot('anthropic', '{baseUrl}')),
  'grok-build': {
    styles: [],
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
  'kimi-code': {
    ...bothStyles(kimi('openai', '{apiUrl}'), kimi('anthropic', '{baseUrl}')),
    providers: { 'kimi-coding': kimi('openai', '{apiUrl}') },
  },
  'qwen-code': {
    styles: ['openai'],
    byStyle: {
      openai: {
        env: {
          OPENAI_API_KEY: '{apiKey}',
          OPENAI_BASE_URL: '{apiUrl}',
          OPENAI_MODEL: '{model}',
        },
        args: ['--auth-type', 'openai', '--model', '{model}'],
      },
    },
  },
  goose: bothStyles(
    {
      env: {
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: '{model}',
        OPENAI_API_KEY: '{apiKey}',
        OPENAI_HOST: '{apiUrl}',
        OPENAI_BASE_PATH: 'chat/completions',
      },
    },
    {
      env: {
        GOOSE_PROVIDER: 'anthropic',
        GOOSE_MODEL: '{model}',
        ANTHROPIC_API_KEY: '{apiKey}',
        ANTHROPIC_HOST: '{baseUrl}',
      },
    },
  ),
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
  },
  'mistral-vibe': bothStyles(vibe('openai', '{apiUrl}'), vibe('anthropic', '{baseUrl}')),
  kilo: openCodeFork('KILO_CONFIG'),
  cline: bothStyles(cline('openai-compatible'), cline('anthropic')),
  junie: {
    styles: ['openai'],
    byStyle: {
      openai: {
        env: { [KEY]: '{apiKey}' },
        args: ['--model-location={folder}', '--model=custom:usagii'],
        file: {
          name: 'usagii.json',
          content: `{"baseUrl":{chatUrl},"id":{model},"apiType":"OpenAICompletion","apiKey":"\${${KEY}}"}`,
        },
      },
    },
  },
  'deepseek-harness': {
    styles: [],
    providers: {
      deepseek: {
        env: { DEEPSEEK_API_KEY: '{apiKey}' },
        modelOption: { configId: 'model', value: '["deepseek-official","{model}"]' },
      },
    },
  },
  'mimo-code': openCodeFork('MIMOCODE_CONFIG'),
  'muse-code': {
    styles: [],
    providers: { muse: { env: { META_API_KEY: '{apiKey}', MUSE_MODEL: '{model}' } } },
  },
} satisfies Record<string, CustomEndpointMapping>;
