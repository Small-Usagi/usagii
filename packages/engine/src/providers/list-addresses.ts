import { PROVIDERS_WITH_UNDOCUMENTED_LIST, type ProviderRecord } from '@usagii/shared';

/** What servers use besides `<base>/models`; Ollama's own list comes last. */
const COMMON_PATHS = [
  '/v1/models',
  '/models',
  '/api/v1/models',
  '/openai/v1/models',
  '/api/models',
  '/api/tags',
];

/**
 * Where a provider's model list may be, most likely first. A custom endpoint, or a provider that documents no list, is
 * asked at the usual addresses too. All of them are on the provider's own host, because the key goes along.
 */
export function listAddresses(provider: ProviderRecord): readonly [string, ...string[]] {
  const url = (path: string): string => new URL(path, provider.baseUrl).toString();
  const own = url(provider.modelsEndpoint);
  if (provider.kind !== 'custom' && !PROVIDERS_WITH_UNDOCUMENTED_LIST.has(provider.providerId)) {
    return [own];
  }
  const base = new URL(provider.baseUrl).pathname.replace(/\/+$/, '').replace(/\/models$/, '');
  const parent = base.replace(/\/v\d+[a-z]*$/, '');
  const paths = [`${base}/models`, `${base}/v1/models`, `${parent}/v1/models`, ...COMMON_PATHS];
  const { origin } = new URL(provider.baseUrl);
  // A doubled slash in the base address would make the next word a host of its own.
  const usual = paths.map(url).filter((address) => new URL(address).origin === origin);
  return [own, ...new Set(usual.filter((address) => address !== own))];
}
