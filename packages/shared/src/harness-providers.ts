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
  {
    providerId: 'blackbox',
    displayName: 'Blackbox AI',
    baseUrl: 'https://api.blackbox.ai',
    modelsEndpoint: '/v1/models',
    useWith: 'blackbox',
    useWiths: ['blackbox'],
  },
];

/**
 * Accounts that sign in through their own harness and give out no key for it (`SUBSCRIPTION_HARNESS_ENTRIES`). On from
 * the start: an account that is off also stops its harness, which works without this entry.
 */
export const HARNESS_ACCOUNT_PROVIDERS = [
  { providerId: 'kiro', displayName: 'Kiro', baseUrl: 'https://kiro.dev', harness: 'kiro-cli' },
  { providerId: 'devin', displayName: 'Devin', baseUrl: 'https://devin.ai', harness: 'devin' },
  {
    providerId: 'augment',
    displayName: 'Augment Code',
    baseUrl: 'https://www.augmentcode.com',
    harness: 'auggie',
  },
  {
    providerId: 'perch',
    displayName: 'Perch AI',
    baseUrl: 'https://www.perchai.app',
    harness: 'perch',
  },
].map(({ harness, ...provider }) => ({
  ...provider,
  kind: 'builtin',
  compatibility: 'openai-compatible',
  modelsEndpoint: '/v1/models',
  accessMode: 'subscription',
  accountAlias: 'Official CLI OAuth',
  enabled: true,
  available: true,
  unavailableReason: null,
  apiStyle: 'openai',
  useWith: harness,
  useWiths: [harness],
  updatedAt: 0,
}));
