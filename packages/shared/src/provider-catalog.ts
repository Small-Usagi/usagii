import { CLOUD_PROVIDERS } from './cloud-providers';
import { HARNESS_ACCOUNT_PROVIDERS, HARNESS_MAKER_PROVIDERS } from './harness-providers';
import { keyProvider } from './key-provider';
import { MODELS_DEV_KEY_PROVIDERS, MODELS_DEV_PROVIDERS } from './models-dev-providers';

/** One provider's list, and what a refresh may add, change or retire: gateways offer several hundred models. */
export const MAX_LIST_MODELS = 4096;
/** The models of all providers together. */
export const MAX_MODEL_ROUTES = 32_768;

/**
 * Providers whose own address isn't asked for models: it has no list, or one that covers more than the key does. Their
 * lists come from elsewhere (`backupLists` in the engine) and start out with the models that ship with Usagii. GitLab
 * Duo, IBM Bob, Stakpak and Qoder pick the model themselves, so there is nothing to list.
 */
export const PROVIDERS_WITHOUT_MODEL_LIST: ReadonlySet<string> = new Set([
  'gitlab',
  'bob',
  'stakpak',
  'qoder',
  // Vercel lists every gateway model here, and the pass covers only a few of them.
  'vercel-token-pass',
  'zerogpu',
  'tencent-coding-plan',
  'tencent-token-plan',
  'agnes',
  'agentrouter',
  'alibaba-coding-plan',
  'alibaba-coding-plan-cn',
  'stepfun-step-plan',
  'stepfun-step-plan-cn',
  'cline-pass',
  'workbuddy',
  'workbuddy-cn',
  'factory',
  'amp',
  'junie',
]);

/** Asked at the usual address although their documentation has no model list; without an answer the shipped models stay. */
export const PROVIDERS_WITH_UNDOCUMENTED_LIST: ReadonlySet<string> = new Set([
  'deploy',
  'runware',
  'jatevo',
  'baidu',
  'open-design',
  'blackbox',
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
  'nvidia',
  'neuralwatt',
  'ollama-cloud',
  'huggingface',
  'deepinfra',
  'kilo',
  'synthetic',
  'commandcode',
  'opencode-zen',
  'nous',
  // No model list to ask.
  'agnes',
  'agentrouter',
  'alibaba-coding-plan',
  'alibaba-coding-plan-cn',
  'stepfun-step-plan',
  'stepfun-step-plan-cn',
  'runware',
  'jatevo',
  'baidu',
  'open-design',
  'cline-pass',
  'workbuddy',
  'workbuddy-cn',
  'factory',
  'amp',
  'qoder',
  'junie',
  'blackbox',
  // Nobody tried what theirs answers to a wrong key.
  ...MODELS_DEV_PROVIDERS.map(([providerId]) => providerId),
]);

/** Key providers of the Kimi and Qwen makers; `BUILTIN_PROVIDERS` parses them with the rest. */
const KIMI_AND_QWEN_PROVIDERS = [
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
const GATEWAY_PROVIDERS = [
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
    // It documents no model list (`PROVIDERS_WITH_UNDOCUMENTED_LIST`).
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
  {
    providerId: 'nvidia',
    displayName: 'NVIDIA',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // It documents no model list.
    providerId: 'agnes',
    displayName: 'Agnes AI',
    baseUrl: 'https://apihub.agnes-ai.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // It accepts only coding tools that it has approved, such as OpenCode. Its own docs could not be read.
    providerId: 'agentrouter',
    displayName: 'AgentRouter',
    baseUrl: 'https://agentrouter.org/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // `alibaba` is Singapore. A key works in its own region only. Frankfurt and Tokyo have no shared address, only one per workspace.
    providerId: 'alibaba-cn',
    displayName: 'Alibaba Qwen (China)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelsEndpoint: '/compatible-mode/v1/models',
  },
  {
    providerId: 'alibaba-us',
    displayName: 'Alibaba Qwen (US)',
    baseUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
    modelsEndpoint: '/compatible-mode/v1/models',
  },
  {
    providerId: 'alibaba-hk',
    displayName: 'Alibaba Qwen (Hong Kong)',
    baseUrl: 'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1',
    modelsEndpoint: '/compatible-mode/v1/models',
  },
  {
    // For coding tools only, by Alibaba's terms. It documents no model list.
    providerId: 'alibaba-coding-plan',
    displayName: 'Alibaba Coding Plan',
    baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'alibaba-coding-plan-cn',
    displayName: 'Alibaba Coding Plan (China)',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'coralbricks',
    displayName: 'CoralBricks',
    baseUrl: 'https://inference.coralbricks.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'digitalocean',
    displayName: 'DigitalOcean',
    baseUrl: 'https://inference.do-ai.run/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'longcat',
    displayName: 'LongCat',
    baseUrl: 'https://api.longcat.chat/openai/v1',
    modelsEndpoint: '/openai/v1/models',
  },
  {
    // Modal's shared models. The key is a proxy token: its id, a period and its secret.
    providerId: 'modal',
    displayName: 'Modal',
    baseUrl: 'https://inference.us-west.modal.direct/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'neuralwatt',
    displayName: 'Neuralwatt',
    baseUrl: 'https://api.neuralwatt.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'ollama-cloud',
    displayName: 'Ollama Cloud',
    baseUrl: 'https://ollama.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'stepfun',
    displayName: 'StepFun',
    baseUrl: 'https://api.stepfun.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'stepfun-cn',
    displayName: 'StepFun (China)',
    baseUrl: 'https://api.stepfun.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // The plan documents no model list.
    providerId: 'stepfun-step-plan',
    displayName: 'StepFun Step Plan',
    baseUrl: 'https://api.stepfun.ai/step_plan/v1',
    modelsEndpoint: '/step_plan/v1/models',
  },
  {
    providerId: 'stepfun-step-plan-cn',
    displayName: 'StepFun Step Plan (China)',
    baseUrl: 'https://api.stepfun.com/step_plan/v1',
    modelsEndpoint: '/step_plan/v1/models',
  },
  {
    providerId: 'huggingface',
    displayName: 'Hugging Face',
    baseUrl: 'https://router.huggingface.co/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // It documents no model list. OpenAI's models are left out: they take tools only on its Responses address.
    providerId: 'runware',
    displayName: 'Runware',
    baseUrl: 'https://api.runware.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'deepinfra',
    displayName: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    modelsEndpoint: '/v1/models',
  },
  {
    // A marketplace: third-party sellers and providers answer the requests.
    providerId: 'martllm',
    displayName: 'MartLLM',
    baseUrl: 'https://api.martllm.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // It passes requests on to other inference providers. Its docs show no model list.
    providerId: 'jatevo',
    displayName: 'Jatevo',
    baseUrl: 'https://jatevo.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // Outside China; it documents no model list there.
    providerId: 'baidu',
    displayName: 'Baidu Qianfan',
    baseUrl: 'https://api.baiduqianfan.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'baidu-cn',
    displayName: 'Baidu Qianfan (China)',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    modelsEndpoint: '/v2/models',
  },
  {
    providerId: 'routerplus',
    displayName: 'RouterPlus',
    baseUrl: 'https://api.routerplus.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // It documents no model list.
    providerId: 'open-design',
    displayName: 'OpenDesign',
    baseUrl: 'https://amr-link.open-design.ai/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'synthetic',
    displayName: 'Synthetic',
    baseUrl: 'https://api.synthetic.new/openai/v1',
    modelsEndpoint: '/openai/v1/models',
  },
  {
    providerId: 'numes',
    displayName: 'Numes',
    baseUrl: 'https://api.numes.ai/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  ...HARNESS_MAKER_PROVIDERS,
].map((provider) => keyProvider({ ...provider, accountAlias: `${provider.displayName} API` }));

/** The built-in providers after the ones in `m6-protocol.ts`, in the order they are listed. */
export const CATALOG_PROVIDERS = [
  ...KIMI_AND_QWEN_PROVIDERS,
  ...GATEWAY_PROVIDERS,
  ...HARNESS_ACCOUNT_PROVIDERS,
  ...CLOUD_PROVIDERS,
  ...MODELS_DEV_KEY_PROVIDERS,
];
