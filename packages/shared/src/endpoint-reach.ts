import type { CustomEndpointMapping, HarnessManifest, ProviderApiStyle } from './acp-manifest';

/** Built-in providers whose key only works in the vendor's own harness, whatever API style it speaks. */
export const HARNESS_ONLY_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'gitlab',
  'bob',
  'stakpak',
  'autohand',
  'workbuddy',
  'workbuddy-cn',
  'factory',
  'amp',
  'qoder',
  'junie',
  'blackbox',
]);

/** Built-in providers whose documentation offers OpenAI's Responses API next to Chat Completions, at the same address. */
const RESPONSES_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'openai',
  'openrouter',
  'xai',
  'groq',
  'deepseek',
  'moonshot',
  'kimi-coding',
  'minimax',
  'alibaba',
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
  'ollama',
  'lmstudio',
  // By models.dev, for all or nearly all of their models.
  'abliteratedllm',
  'alibaba-token-plan',
  'alibaba-token-plan-cn',
  'baseten',
  'isoquant',
  'kimi-code-plan-cn',
  'modelscope',
  'moonshotai-cn',
  'munito',
  'munito-eu',
  'nebius',
  'nodecode',
  'primalabs',
  'refuseless',
  'sakana',
  'venice',
  'xiaomi-token-plan-ams',
  'zhipuai-coding-plan',
]);

/** Which providers a harness can use: every one that speaks `styles`, and the ones named in `providers`. */
export interface EndpointReach {
  readonly styles: readonly ProviderApiStyle[];
  readonly providers: readonly string[];
}

export const endpointReach = (mapping: CustomEndpointMapping | undefined): EndpointReach => ({
  styles: mapping?.styles ?? [],
  providers: mapping && 'providers' in mapping ? Object.keys(mapping.providers ?? {}) : [],
});

/** The style a harness and a provider talk in: the provider's own when possible. Null when they share none. */
export function sharedApiStyle(
  reach: Pick<EndpointReach, 'styles'>,
  provider: { readonly providerId: string; readonly apiStyle: ProviderApiStyle },
): ProviderApiStyle | null {
  if (reach.styles.includes(provider.apiStyle)) return provider.apiStyle;
  return provider.apiStyle === 'openai' &&
    RESPONSES_PROVIDER_IDS.has(provider.providerId) &&
    reach.styles.includes('openai-responses')
    ? 'openai-responses'
    : null;
}

/**
 * @primitive acceptsProvider
 * @invariants The only rule for "can this harness use this provider's key"; the engine's binding and launch checks and
 * the pickers all ask it. A key that only works in its vendor's own harness needs a recipe of its own.
 * @consumers `providers/endpoint.ts`, `HarnessRegistry`, `ProviderSession.bindingTargets`, `modelCatalog`
 */
export function acceptsProvider(
  reach: EndpointReach,
  provider: { readonly providerId: string; readonly apiStyle: ProviderApiStyle },
): boolean {
  return (
    reach.providers.includes(provider.providerId) ||
    (sharedApiStyle(reach, provider) !== null &&
      !HARNESS_ONLY_PROVIDER_IDS.has(provider.providerId))
  );
}

/** Whether a harness has nothing but keys to run on. One with a sign-in of its own takes a key as an extra. */
export const runsOnKeysOnly = (
  manifest: Pick<HarnessManifest, 'customEndpoint' | 'models' | 'requiresVendorLogin'>,
): boolean =>
  manifest.customEndpoint !== undefined &&
  !manifest.models?.length &&
  (manifest.requiresVendorLogin === true || 'configContent' in manifest.customEndpoint);

/** The compatibility stored next to an endpoint's API style. */
export const compatibilityOf = (style: ProviderApiStyle) =>
  style === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible';
