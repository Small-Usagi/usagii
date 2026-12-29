/**
 * Model services and keys of the companies that make a harness. The ones with `useWith` work in that harness only
 * (`HARNESS_ONLY_PROVIDER_IDS`): their address is the vendor's site and is never called.
 */
export const HARNESS_MAKER_PROVIDERS = [
  {
    // A Kilo Pass is spent through the same gateway.
    providerId: 'kilo',
    displayName: 'Kilo Gateway (Kilo Pass)',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    // The plan's models are only listed in its documentation.
    providerId: 'cline-pass',
    displayName: 'ClinePass',
    baseUrl: 'https://api.cline.bot/api/v1',
    modelsEndpoint: '/api/v1/models',
  },
  {
    providerId: 'commandcode',
    displayName: 'Command Code',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    modelsEndpoint: '/provider/v1/models',
  },
  {
    providerId: 'opencode-zen',
    displayName: 'OpenCode Zen',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    modelsEndpoint: '/inference/v1/models',
  },
  {
    providerId: 'xiaomi',
    displayName: 'Xiaomi MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    providerId: 'nous',
    displayName: 'Nous Portal',
    baseUrl: 'https://inference-api.nousresearch.com/v1',
    modelsEndpoint: '/v1/models',
  },
  {
    // WorkBuddy's command line is CodeBuddy Code, and its keys come from the CodeBuddy account.
    providerId: 'workbuddy',
    displayName: 'WorkBuddy',
    baseUrl: 'https://www.codebuddy.ai',
    modelsEndpoint: '/v1/models',
    useWith: 'codebuddy-code',
    useWiths: ['codebuddy-code'],
  },
  {
    providerId: 'workbuddy-cn',
    displayName: 'WorkBuddy (China)',
    baseUrl: 'https://copilot.tencent.com',
    modelsEndpoint: '/v1/models',
    useWith: 'codebuddy-code',
    useWiths: ['codebuddy-code'],
  },
  {
    providerId: 'factory',
    displayName: 'Factory',
    baseUrl: 'https://app.factory.ai',
    modelsEndpoint: '/v1/models',
    useWith: 'factory-droid',
    useWiths: ['factory-droid'],
  },
  {
    providerId: 'amp',
    displayName: 'Amp',
    baseUrl: 'https://ampcode.com',
    modelsEndpoint: '/v1/models',
    useWith: 'amp',
    useWiths: ['amp'],
  },
  {
    providerId: 'qoder',
    displayName: 'Qoder',
    baseUrl: 'https://qoder.com',
    modelsEndpoint: '/v1/models',
    useWith: 'qoder',
    useWiths: ['qoder'],
  },
  {
    providerId: 'junie',
    displayName: 'JetBrains Junie',
    baseUrl: 'https://junie.jetbrains.com',
    modelsEndpoint: '/v1/models',
    useWith: 'junie',
    useWiths: ['junie'],
  },
];
