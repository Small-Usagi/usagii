import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  acceptsProvider,
  type EndpointRecipe,
  endpointReach,
  type HarnessManifest,
  PROVIDER_USE_WITH_DIRECT,
  type ProviderRecord,
  type ReasoningEffort,
  sharedApiStyle,
} from '@usagii/shared';
import type { LaunchResolution } from '../acp/registry';
import { compatibleReasoningEffort, openRouterReasoning } from '../adapters/openrouter/adapter';
import { OPENROUTER_PROVIDER_ID } from './key-store';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** `https`, or `http` only for loopback; no embedded credentials. Returns an error code or null. */
export function validateEndpointUrl(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'invalid_endpoint';
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '' || url.search !== '') {
    return 'invalid_endpoint';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return null;
  return url.protocol === 'http:' ? 'https_required' : 'invalid_endpoint';
}

/** Loopback http endpoints are keyless-capable (Ollama, vLLM, LM Studio style servers). */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'http:' && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * OpenAI-style chat-completions URL for a user supplied base URL. A bare origin gets `/v1`; a URL
 * that already carries a path (`.../v1`, `.../openai/v1`) gets `/chat/completions` appended.
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = trimSlash(url.pathname);
  if (path.endsWith('/chat/completions')) {
    url.pathname = path;
  } else if (path === '') {
    url.pathname = '/v1/chat/completions';
  } else {
    url.pathname = `${path}/chat/completions`;
  }
  return url.toString();
}

/** Anthropic Messages URL: `<base>/v1/messages` unless the base already ends in `/v1`. */
export function anthropicMessagesUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = trimSlash(url.pathname);
  if (path.endsWith('/messages')) {
    url.pathname = path;
  } else if (path.endsWith('/v1')) {
    url.pathname = `${path}/messages`;
  } else {
    url.pathname = `${path}/v1/messages`;
  }
  return url.toString();
}

/** Absolute path of the model list for a user base URL (.../v1 -> .../v1/models). */
export function defaultModelsEndpoint(baseUrl: string): string {
  const path = trimSlash(new URL(baseUrl).pathname);
  if (path.endsWith('/models')) return path;
  return path.endsWith('/v1') ? `${path}/models` : `${path}/v1/models`;
}

/** The address requests go under: a bare server gets the usual `/v1`, and Google's OpenAI style has a path of its own. */
export function apiUrl(
  provider: Pick<ProviderRecord, 'baseUrl' | 'apiStyle' | 'providerId'>,
): string {
  const base = trimSlash(provider.baseUrl);
  if (provider.apiStyle === 'anthropic') return base.endsWith('/v1') ? base : `${base}/v1`;
  if (provider.providerId === 'google') return `${base}/v1beta/openai`;
  // What a format of the user's own adds to the address isn't known here.
  if (provider.apiStyle === 'custom') return base;
  return trimSlash(new URL(base).pathname) === '' ? `${base}/v1` : base;
}

export interface EndpointLaunch {
  /** Variables for the launched harness process only (D4); never merged into the allowlist. */
  readonly env: Readonly<Record<string, string>>;
  /** Extra CLI args declared by the manifest mapping. */
  readonly args: readonly string[];
  /** Extra CLI args that belong before the manifest's own. */
  readonly argsBeforeAcp?: readonly string[];
  /** Settings file the arguments point at. It never holds the key. */
  readonly file?: { readonly path: string; readonly content: string };
  readonly loginMethod?: string;
  readonly modelOption?: { readonly configId: string; readonly value: string };
}

/** Where a harness's settings files go. */
export interface EndpointPlace {
  readonly folder: string;
  /** The harness runs inside WSL and sees Windows drives under `/mnt`. */
  readonly inWsl: boolean;
}

type LaunchProvider = Pick<
  ProviderRecord,
  'providerId' | 'displayName' | 'baseUrl' | 'apiStyle' | 'apiFormat' | 'models'
>;
const OPENCODE_ENDPOINT_KEY = 'USAGII_ENDPOINT_API_KEY';
/** One variable holds at most 32,767 characters on Windows and 128 KB on Linux; a longer one stops the start. */
const MAX_OPENCODE_MODELS_LENGTH = 24_000;

function buildOpenCodeLaunch(
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  effort: ReasoningEffort | null | undefined,
): EndpointLaunch {
  const id = `usagii-${provider.providerId.replace(':', '-')}`;
  const anthropic = provider.apiStyle === 'anthropic';
  // OpenCode appends only /messages or /chat/completions.
  const baseURL = apiUrl(provider);
  const keyRef = `{env:${OPENCODE_ENDPOINT_KEY}}`;
  const models = new Map(provider.models.map((m) => [m.modelId, m.displayName ?? m.modelId]));
  const openRouter = provider.providerId === OPENROUTER_PROVIDER_ID;
  // OpenCode 2.3.2's OpenAI-compatible runtime forwards this setting. The Anthropic-compatible
  // runtime did not forward it in a request-body probe; leave its reasoning at the provider default.
  const reasoningEffort = !anthropic && !openRouter ? compatibleReasoningEffort(effort) : undefined;
  const reasoning = !anthropic && openRouter ? openRouterReasoning(effort) : undefined;
  // The picked model comes first, then as many of the others as fit.
  const listed: [string, object][] = [];
  let room = MAX_OPENCODE_MODELS_LENGTH;
  for (const id of new Set([...(modelId ? [modelId] : []), ...models.keys()])) {
    const entry = {
      name: models.get(id) ?? id,
      ...(id === modelId && reasoningEffort ? { settings: { reasoningEffort } } : {}),
      ...(id === modelId && reasoning ? { body: { reasoning } } : {}),
    };
    room -= JSON.stringify([id, entry]).length;
    if (room < 0) break;
    listed.push([id, entry]);
  }
  return {
    args: [],
    env: {
      ...(apiKey ? { [OPENCODE_ENDPOINT_KEY]: apiKey } : {}),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        ...(modelId ? { model: `${id}/${modelId}` } : {}),
        providers: {
          [id]: {
            name: provider.displayName,
            ...(apiKey ? { env: [OPENCODE_ENDPOINT_KEY] } : {}),
            package: anthropic
              ? '@opencode/ai/providers/anthropic-compatible'
              : provider.apiStyle === 'openai-responses'
                ? '@opencode/ai/providers/openai'
                : '@opencode/ai/providers/openai-compatible',
            settings: { baseURL, ...(apiKey ? { apiKey: keyRef } : {}) },
            ...(anthropic && apiKey && openRouter
              ? { headers: { Authorization: `Bearer ${keyRef}` } }
              : {}),
            models: Object.fromEntries(listed),
          },
        },
      }),
    },
  };
}

const forHarness = (path: string, inWsl: boolean): string => {
  const slashes = path.replaceAll('\\', '/');
  return inWsl
    ? slashes.replace(/^([A-Za-z]):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`)
    : slashes;
};

function buildRecipeLaunch(
  harnessId: string,
  recipe: EndpointRecipe,
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  place: EndpointPlace | undefined,
): EndpointLaunch | null {
  if (!modelId || (recipe.file && !place)) return null;
  const url = apiUrl(provider);
  const texts: Record<string, string> = {
    // Only a server on this computer gets here without a key; these harnesses refuse to start without one.
    apiKey: apiKey ?? 'local',
    model: modelId,
    apiUrl: url,
    chatUrl: chatCompletionsUrl(url),
    messagesUrl: anthropicMessagesUrl(provider.baseUrl),
    responsesUrl: `${url}/responses`,
    ...(provider.apiFormat ? { apiFormat: provider.apiFormat } : {}),
    baseUrl: trimSlash(provider.baseUrl).replace(/\/v1$/, ''),
  };
  // A placeholder between double quotes sits in JSON or TOML, also in variables and arguments.
  const fill = (text: string, write = (value: string) => value): string =>
    text.replace(/"\{(\w+)\}"|\{(\w+)\}/g, (whole, quoted?: string, plain?: string) => {
      const value = texts[quoted ?? plain ?? ''];
      if (value === undefined) return whole;
      return quoted ? JSON.stringify(value) : write(value);
    });
  let file: EndpointLaunch['file'];
  if (recipe.file && place) {
    const home = join(place.folder, harnessId);
    texts.database = `sqlite:///${forHarness(join(home, 'chats.db'), place.inWsl)}`;
    const content = fill(recipe.file.content, JSON.stringify);
    // One folder per content, so two chats on different models never share a file.
    const folder = join(home, createHash('sha256').update(content).digest('hex').slice(0, 12));
    file = { path: join(folder, recipe.file.name), content };
    texts.folder = forHarness(folder, place.inWsl);
    texts.file = forHarness(file.path, place.inWsl);
  }
  return {
    env: Object.fromEntries(Object.entries(recipe.env).map(([name, value]) => [name, fill(value)])),
    args: (recipe.args ?? []).map((arg) => fill(arg)),
    ...(recipe.argsBeforeAcp
      ? { argsBeforeAcp: recipe.argsBeforeAcp.map((arg) => fill(arg)) }
      : {}),
    ...(file ? { file } : {}),
    ...(recipe.loginMethod ? { loginMethod: recipe.loginMethod } : {}),
    // "default" is an entry of ours: the harness goes on with the model it would pick. A custom endpoint may have a
    // model of that name.
    ...(recipe.modelOption && (modelId !== 'default' || provider.providerId.startsWith('custom:'))
      ? { modelOption: { ...recipe.modelOption, value: fill(recipe.modelOption.value) } }
      : {}),
  };
}

/**
 * Builds the per-launch overlay for `manifest` pointed at `provider`. Returns null when the
 * manifest has no way to use this provider (`acceptsProvider`), so unverified harnesses are never
 * handed an endpoint.
 */
export function buildEndpointLaunch(
  manifest: HarnessManifest,
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  effort?: ReasoningEffort | null,
  place?: EndpointPlace,
): EndpointLaunch | null {
  const mapping = manifest.customEndpoint;
  if (!mapping || !acceptsProvider(endpointReach(mapping), provider)) return null;
  if (!('env' in mapping) && !('configContent' in mapping)) {
    const recipe =
      mapping.providers?.[provider.providerId] ??
      mapping.byStyle?.[sharedApiStyle(mapping, provider) ?? provider.apiStyle];
    return recipe
      ? buildRecipeLaunch(manifest.harnessId, recipe, provider, apiKey, modelId, place)
      : null;
  }
  if ('configContent' in mapping) return buildOpenCodeLaunch(provider, apiKey, modelId, effort);
  const env: Record<string, string> = {};
  for (const name of mapping.env.clear ?? []) env[name] = '';
  if (mapping.env.baseUrl) {
    const base = trimSlash(provider.baseUrl);
    // Anthropic's own client adds `/v1/messages` to it.
    env[mapping.env.baseUrl] = provider.apiStyle === 'anthropic' ? base.replace(/\/v1$/, '') : base;
  }
  if (apiKey) env[mapping.env.apiKey] = apiKey;
  if (mapping.env.model && modelId) env[mapping.env.model] = modelId;
  const args = (mapping.args?.baseUrl ?? []).map((arg) =>
    arg.split('{baseUrl}').join(trimSlash(provider.baseUrl)),
  );
  if (mapping.configJson) {
    env[mapping.configJson.env] = JSON.stringify({
      [mapping.configJson.baseUrlKey]: apiUrl(provider),
    });
  }
  return { env, args };
}

/**
 * Points `launch` at `provider`: adds the arguments, writes the settings file when the harness needs one, and returns
 * the variables for that one process. Null when the harness can't use this provider.
 */
export function applyEndpoint(
  launch: LaunchResolution,
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  effort: ReasoningEffort | null | undefined,
  folder: string,
): { readonly launch: LaunchResolution; readonly env: EndpointLaunch['env'] } | null {
  const { manifest } = launch;
  const built = buildEndpointLaunch(manifest, provider, apiKey, modelId, effort, {
    folder,
    inWsl: launch.wsl !== undefined,
  });
  if (!built) return null;
  if (built.file) {
    mkdirSync(join(built.file.path, '..'), { recursive: true });
    writeFileSync(built.file.path, built.file.content);
  }
  const args = [...launch.args, ...built.args];
  if (built.argsBeforeAcp) {
    // Inside WSL the program itself is among the arguments, so the place is found by the one that starts ACP.
    const at = args.indexOf(manifest.acpArgs[0] ?? '');
    args.splice(Math.max(at, 0), 0, ...built.argsBeforeAcp);
  }
  // A recipe picks the model itself. The harness knows it under another name there, or not at all.
  const mapping = manifest.customEndpoint;
  const byRecipe = mapping && !('env' in mapping) && !('configContent' in mapping);
  const own = (launch.sessionConfig ?? []).filter(
    (entry) => !byRecipe || entry.configId !== manifest.sessionConfig?.model,
  );
  const sessionConfig = built.modelOption ? [built.modelOption, ...own] : own;
  return {
    env: built.env,
    launch: {
      ...launch,
      args,
      ...(sessionConfig.length > 0 || launch.sessionConfig ? { sessionConfig } : {}),
      ...(built.loginMethod
        ? { manifest: { ...manifest, savedLoginMethod: built.loginMethod } }
        : {}),
    },
  };
}

/** A provider binding must target a real harness that can use this provider's key; `'direct'` is rejected. */
export function isBindingSupported(
  manifests: readonly HarnessManifest[],
  provider: Pick<ProviderRecord, 'providerId' | 'apiStyle'>,
  useWith: string,
): boolean {
  if (useWith === PROVIDER_USE_WITH_DIRECT) return false;
  const manifest = manifests.find((m) => m.harnessId === useWith);
  return acceptsProvider(endpointReach(manifest?.customEndpoint), provider);
}

/** `custom:<slug>` id for a new endpoint, unique among `existing`. */
export function newCustomProviderId(displayName: string, existing: ReadonlySet<string>): string {
  const slug =
    displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'endpoint';
  let candidate = `custom:${slug.length < 2 ? `${slug}x` : slug}`;
  let n = 2;
  while (existing.has(candidate)) {
    candidate = `custom:${slug}-${n}`;
    n += 1;
  }
  return candidate;
}

/** The smallest request that proves a key works. Null for a format the user named: how to ask in it isn't known here. */
export function testRequest(
  provider: Pick<ProviderRecord, 'baseUrl' | 'apiStyle' | 'providerId'>,
  model: string,
): { readonly url: string; readonly body: string } | null {
  if (provider.apiStyle === 'custom') return null;
  if (provider.apiStyle === 'openai-responses') {
    // 16 is the least OpenAI accepts here.
    const body = { model, max_output_tokens: 16, input: 'ping', stream: false };
    return { url: `${apiUrl(provider)}/responses`, body: JSON.stringify(body) };
  }
  const anthropic = provider.apiStyle === 'anthropic';
  return {
    url: anthropic ? anthropicMessagesUrl(provider.baseUrl) : chatCompletionsUrl(provider.baseUrl),
    body: JSON.stringify({
      model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }],
      ...(anthropic ? {} : { stream: false }),
    }),
  };
}
