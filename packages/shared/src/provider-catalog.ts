/** Hidden search terms per built-in provider. */
export const PROVIDER_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  anthropic: ['claude', 'claude api', 'claude subscription', 'claude code'],
  'claude-subscription': ['anthropic', 'anthropic subscription', 'claude code'],
  openai: ['chatgpt', 'chatgpt subscription', 'gpt', 'codex'],
  'chatgpt-subscription': ['openai', 'openai subscription', 'codex', 'gpt'],
  google: ['gemini', 'gemini api', 'gemini ai plan', 'antigravity'],
  'gemini-subscription': ['google', 'google subscription', 'gemini subscription', 'antigravity'],
  xai: ['grok', 'grok api', 'grok subscription', 'grok build'],
  'grok-subscription': ['xai', 'xai subscription', 'grok build'],
  muse: [
    'meta',
    'meta model api',
    'muse api',
    'muse spark',
    'muse wonder',
    'muse ember',
    'muse code',
  ],
  'muse-subscription': ['meta', 'meta subscription', 'muse', 'muse code', 'muse spark'],
  'github-copilot': ['copilot', 'copilot subscription', 'github'],
  'opencode-go': ['opencode', 'opencode subscription'],
  tokenharbor: ['token harbor'],
  openkodo: ['open kodo'],
  'experiential-labs': ['experiential', 'experiential labs', 'explabs', 'xplabs'],
  zai: ['z.ai', 'glm', 'zhipu', 'glm agent'],
  'zai-coding': ['z.ai', 'glm', 'zhipu', 'glm agent', 'coding plan'],
  minimax: ['minimax code', 'mcode'],
  poolside: ['pool'],
  gitlab: ['duo', 'gitlab duo'],
  bob: ['ibm', 'ibm bob', 'bob shell'],
  autohand: ['autohand code', 'fantail'],
  moonshot: ['kimi', 'kimi api', 'moonshot'],
  'kimi-coding': ['moonshot', 'kimi code', 'coding plan'],
  alibaba: ['qwen', 'dashscope', 'model studio', 'bailian', 'qwen code'],
  shisa: ['jouzu', 'shisa.ai'],
  bynara: ['bynara', 'nara router'],
  ccode: ['ccode.si'],
  deeprelay: ['deep relay'],
  unorouter: ['uno router'],
  anyrouter: ['any router'],
  deploy: ['deploy.com', 'hive', 'thehive'],
  bedrock: ['aws', 'amazon'],
  vertex: ['gcp', 'google cloud'],
});

const keyProvider = <T extends object>(provider: T) => ({
  ...provider,
  kind: 'builtin',
  compatibility: 'openai-compatible',
  accessMode: 'api_key',
  enabled: false,
  available: true,
  unavailableReason: null,
  apiStyle: 'openai',
  updatedAt: 0,
});

/** Key providers of the Kimi and Qwen makers; `BUILTIN_PROVIDERS` parses them with the rest. */
export const KIMI_AND_QWEN_PROVIDERS = [
  {
    providerId: 'moonshot',
    displayName: 'Moonshot AI',
    baseUrl: 'https://api.moonshot.ai/v1',
    modelsEndpoint: '/v1/models',
    accountAlias: 'Moonshot AI API',
    useWith: 'kimi-code',
  },
  {
    providerId: 'kimi-coding',
    displayName: 'Kimi Coding Plan',
    baseUrl: 'https://api.kimi.ai/coding/v1',
    modelsEndpoint: '/coding/v1/models',
    accountAlias: 'Kimi Coding Plan API',
    useWith: 'kimi-code',
  },
  {
    providerId: 'alibaba',
    displayName: 'Alibaba Qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    modelsEndpoint: '/compatible-mode/v1/models',
    accountAlias: 'Alibaba Cloud Model Studio API',
    useWith: 'qwen-code',
  },
].map((provider) => keyProvider({ ...provider, useWiths: [provider.useWith] }));

/** Key providers that serve other makers' models; `BUILTIN_PROVIDERS` parses them with the rest. */
export const GATEWAY_PROVIDERS = [
  {
    providerId: 'shisa',
    displayName: 'Shisa AI',
    baseUrl: 'https://api.shisa.ai/openai/v1',
    modelsEndpoint: '/openai/v1/models',
  },
  {
    providerId: 'bynara',
    displayName: 'NaraRouter',
    baseUrl: 'https://router.bynara.id/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // Only keys of a paid plan work outside CCode's own app.
    providerId: 'ccode',
    displayName: 'CCode',
    baseUrl: 'https://api.ccode.si/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'apmix',
    displayName: 'APMix',
    baseUrl: 'https://api.apmix.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'deeprelay',
    displayName: 'Deeprelay',
    baseUrl: 'https://api.deeprelay.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'unorouter',
    displayName: 'UnoRouter',
    baseUrl: 'https://api.unorouter.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'anyrouter',
    displayName: 'AnyRouter',
    baseUrl: 'https://anyrouter.dev/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    // It documents no model list, so nothing asks this address (`PROVIDERS_WITHOUT_MODEL_LIST`).
    providerId: 'deploy',
    displayName: 'Deploy',
    baseUrl: 'https://api.deploy.com/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    providerId: 'entrim',
    displayName: 'Entrim',
    baseUrl: 'https://api.entrim.ai/v1',
    modelsEndpoint: '/v1/models',
  },
].map((provider) => keyProvider({ ...provider, accountAlias: `${provider.displayName} API` }));

/** Provider id, model id, name and context window of the models a gateway without a model list ships with. */
export const GATEWAY_MODELS: readonly (readonly [string, string, string, number])[] = [
  ['deploy', 'deepseek-ai/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1_000_000],
  ['deploy', 'deepseek-ai/deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017', 1_000_000],
  ['deploy', 'zai-org/glm-5.3-flash', 'GLM 5.3 Flash', 1_000_000],
];
