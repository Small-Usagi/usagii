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
  'zdr-router': ['hello', 'hello.ai', 'hellocloud', 'hello cloud', 'zdr'],
  orcarouter: ['orca router'],
  fireworks: ['fireworks ai'],
  zhipu: ['glm', 'bigmodel', 'zhipuai', 'z.ai', '智谱'],
  vercel: ['ai gateway'],
  'vercel-token-pass': ['ai gateway', 'token pass'],
  inferx: ['interx', 'infer x'],
  'xiaomi-token-plan-cn': ['mimo', 'xiaomi mimo'],
  'xiaomi-token-plan-sgp': ['mimo', 'xiaomi mimo'],
  nanogpt: ['nano gpt', 'nano-gpt'],
  zerogpu: ['zero gpu', 'hero gpu'],
  'tencent-tokenhub': ['hunyuan', 'token hub'],
  'tencent-coding-plan': ['hunyuan'],
  'tencent-token-plan': ['hunyuan', 'tokenhub'],
  fastrouter: ['fast router'],
  perplexity: ['pplx', 'sonar', 'orchestrator'],
  subq: ['subquadratic', 'sub q'],
  wafer: ['wafer.ai'],
  hyper: ['charm', 'crush', 'charmbracelet'],
  azure: ['microsoft', 'azure openai', 'foundry'],
  databricks: ['mosaic', 'dbrx'],
  bedrock: ['aws', 'amazon'],
  vertex: ['gcp', 'google cloud'],
});

/** Providers whose API has no model list: the models that ship with Usagii stay. */
export const PROVIDERS_WITHOUT_MODEL_LIST: ReadonlySet<string> = new Set([
  'gitlab',
  'bob',
  'stakpak',
  'deploy',
  // Vercel lists every gateway model here, and the pass covers only a few of them.
  'vercel-token-pass',
  'zerogpu',
  'tencent-coding-plan',
  'tencent-token-plan',
]);

/** Providers with no known address that says whether a key works; the first message shows it. */
export const PROVIDERS_WITHOUT_KEY_CHECK: ReadonlySet<string> = new Set([
  'bob',
  'stakpak',
  'deploy',
  'zerogpu',
  'tencent-coding-plan',
  'tencent-token-plan',
  // Their model list answers without a key too, so it says nothing about one.
  'vercel',
  'vercel-token-pass',
  'nanogpt',
  'fastrouter',
  'wafer',
  'hyper',
]);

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
  {
    providerId: 'zdr-router',
    displayName: 'ZDR Router',
    baseUrl: 'https://api.router.hello.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'orcarouter',
    displayName: 'OrcaRouter',
    baseUrl: 'https://api.orcarouter.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // The models that run without a deployment of the user's own; the list sits outside the inference path.
    providerId: 'fireworks',
    displayName: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    modelsEndpoint: '/v1/serverless/models',
  },
  {
    // Mainland China; `zai` is its service for other countries. Its Responses API has another address.
    providerId: 'zhipu',
    displayName: 'Zhipu AI',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelsEndpoint: '/api/paas/v4/models',
  },
  {
    providerId: 'vercel',
    displayName: 'Vercel AI Gateway',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // The gateway's own address and keys; only the models in `GATEWAY_MODELS` count against the pass.
    providerId: 'vercel-token-pass',
    displayName: 'Vercel Token Pass',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'inferx',
    displayName: 'InferX',
    baseUrl: 'https://model.inferx.net/endpoints/v1',
    modelsEndpoint: '/endpoints/v1/models',
  },
  {
    providerId: 'xiaomi-token-plan-cn',
    displayName: 'Xiaomi Token Plan (China)',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'xiaomi-token-plan-sgp',
    displayName: 'Xiaomi Token Plan (Singapore)',
    baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'nanogpt',
    displayName: 'NanoGPT',
    baseUrl: 'https://api.nano-gpt.com/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    // ZeroGPU's name since late 2026. It documents no model list.
    providerId: 'zerogpu',
    displayName: 'Herogpu (ZeroGPU)',
    baseUrl: 'https://api.herogpu.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'tencent-tokenhub',
    displayName: 'Tencent TokenHub',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // Tencent sells the Token Plan instead now; this is for keys that still run. It documents no model list.
    providerId: 'tencent-coding-plan',
    displayName: 'Tencent Coding Plan (China)',
    baseUrl: 'https://api.lkeap.cloud.tencent.com/coding/v3',
    modelsEndpoint: '/coding/v3/models',
  },
  {
    // For AI tools only, by Tencent's terms. It documents no model list.
    providerId: 'tencent-token-plan',
    displayName: 'Tencent Token Plan',
    baseUrl: 'https://tokenhub.tencentmaas.com/plan/v3',
    modelsEndpoint: '/plan/v3/models',
  },
  {
    providerId: 'fastrouter',
    displayName: 'FastRouter',
    baseUrl: 'https://api.fastrouter.ai/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    // The Orchestrator API: chat completions with tools, which the Sonar API has no room for.
    providerId: 'perplexity',
    displayName: 'Perplexity',
    baseUrl: 'https://api.perplexity.ai/orchestrator/v1',
    modelsEndpoint: '/orchestrator/v1/models',
  },
  {
    providerId: 'subq',
    displayName: 'SubQ',
    baseUrl: 'https://api.subq.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'wafer',
    displayName: 'Wafer',
    baseUrl: 'https://pass.wafer.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'hyper',
    displayName: 'Charm Hyper',
    baseUrl: 'https://hyper.charm.land/v1',
    modelsEndpoint: '/v1/models',
  },
].map((provider) => keyProvider({ ...provider, accountAlias: `${provider.displayName} API` }));

/** Provider id, model id, name and context window of the models a gateway without a model list ships with. */
export const GATEWAY_MODELS: readonly (readonly [string, string, string, number])[] = [
  ['deploy', 'deepseek-ai/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1_000_000],
  ['deploy', 'deepseek-ai/deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017', 1_000_000],
  ['deploy', 'zai-org/glm-5.3-flash', 'GLM 5.3 Flash', 1_000_000],
  ['vercel-token-pass', 'moonshotai/kimi-k3', 'Kimi K3', 1_000_000],
  ['vercel-token-pass', 'moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro', 1_000_000],
  ['vercel-token-pass', 'zai/glm-5.3', 'GLM 5.3', 1_000_000],
  ['vercel-token-pass', 'zai/glm-5.3-flash', 'GLM 5.3 Flash', 1_000_000],
  ['vercel-token-pass', 'zai/glm-5.4', 'GLM 5.4', 1_048_576],
  ['vercel-token-pass', 'deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1_048_576],
  ['vercel-token-pass', 'deepseek/deepseek-v4.1-flash-1017', 'DeepSeek V4.1 Flash 1017', 1_048_576],
  ['vercel-token-pass', 'deepseek/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1_048_576],
  ['vercel-token-pass', 'amazon/ergo-1.0', 'Amazon Ergo 1.0', 1_048_576],
  ['zerogpu', 'deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1_048_576],
  ['zerogpu', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1_048_576],
  ['zerogpu', 'glm-5.3-flash', 'GLM 5.3 Flash', 1_048_576],
  ['zerogpu', 'mimo-v2.6-flash', 'MiMo V2.6 Flash', 1_048_576],
  ['zerogpu', 'inkling-2-mini', 'Inkling 2 Mini', 1_048_576],
  ['zerogpu', 'gpt-6-luna', 'GPT-6 Luna', 272_000],
  ['zerogpu', 'gpt-5.6-luna', 'GPT-5.6 Luna', 272_000],
  ['zerogpu', 'gpt-5.4-nano', 'GPT-5.4 nano', 400_000],
  ['zerogpu', 'gpt-4.1-mini', 'GPT-4.1 mini', 1_047_576],
  ['zerogpu', 'gemma-4-31b-it', 'Gemma 4 31B', 262_144],
  ['zerogpu', 'gpt-oss-120b', 'GPT OSS 120B', 131_072],
  ['tencent-coding-plan', 'tc-code-latest', 'Auto', 131_072],
  ['tencent-token-plan', 'hy4', 'Hy4', 1_048_576],
  ['tencent-token-plan', 'hy4-flash', 'Hy4.1 Flash', 1_048_576],
  ['tencent-token-plan', 'deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash 1214', 1_000_000],
  ['tencent-token-plan', 'deepseek-v4-pro-0813', 'DeepSeek V4 Pro 0813', 1_000_000],
  ['tencent-token-plan', 'glm-5.4', 'GLM 5.4', 1_000_000],
  ['tencent-token-plan', 'glm-5.3', 'GLM 5.3', 1_000_000],
  ['tencent-token-plan', 'glm-5.3-flash', 'GLM 5.3 Flash', 1_000_000],
  ['tencent-token-plan', 'kimi-k3.1-pro', 'Kimi K3.1 Pro', 1_048_576],
  ['tencent-token-plan', 'kimi-k3', 'Kimi K3', 1_048_576],
  ['tencent-token-plan', 'kimi-k2.8-preview', 'Kimi K2.8 Preview', 1_048_576],
  ['tencent-token-plan', 'minimax-m4', 'MiniMax M4', 1_000_000],
  ['tencent-token-plan', 'minimax-m4-highspeed', 'MiniMax M4 Highspeed', 1_000_000],
  ['tencent-token-plan', 'minimax-m3.1-flash', 'MiniMax M3.1 Flash', 1_000_000],
  ['tencent-token-plan', 'mimo-v2.6-flash', 'MiMo V2.6 Flash', 1_048_576],
  ['tencent-token-plan', 'step-5', 'Step 5', 1_000_000],
];

/**
 * Cloud providers with an address and credentials of the user's own. OpenCode connects to them
 * (`cloudHarness`), so Usagii keeps no key and calls none of these addresses.
 */
export const CLOUD_PROVIDERS = [
  { providerId: 'azure', displayName: 'Azure', baseUrl: 'https://azure.microsoft.com' },
  { providerId: 'databricks', displayName: 'Databricks', baseUrl: 'https://www.databricks.com' },
  {
    providerId: 'bedrock',
    displayName: 'Amazon Bedrock',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
  },
  {
    providerId: 'vertex',
    displayName: 'Google Vertex AI',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com',
  },
].map((provider) => ({
  ...provider,
  kind: 'builtin',
  compatibility: 'cloud-iam',
  modelsEndpoint: '/v1/models',
  accessMode: 'subscription',
  accountAlias: 'OpenCode',
  enabled: false,
  available: true,
  unavailableReason: null,
  apiStyle: 'openai',
  useWith: 'opencode',
  useWiths: ['opencode'],
  updatedAt: 0,
}));
