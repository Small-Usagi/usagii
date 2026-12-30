import {
  BUILTIN_PROVIDER_MODELS,
  type FetchModelsDiff,
  MAX_LIST_MODELS,
  type ModelCapabilities,
  type ModelRouteRecord,
  makeModelRouteId,
  modelRouteRecordSchema,
  PROVIDERS_WITH_UNDOCUMENTED_LIST,
  PROVIDERS_WITHOUT_MODEL_LIST,
  type ProviderRecord,
} from '@usagii/shared';
import type { BackupLists } from './backup-lists';
import { OPENROUTER_PROVIDER_ID } from './key-store';
import { listAddresses } from './list-addresses';
import type { ListedModel } from './model-facts';

const MAX_PAGES = 10;
/** A gateway describes several hundred models at length. */
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
/** These are about the key or the address, which another list can't make up for. */
const NO_BACKUP: ReadonlySet<string> = new Set([
  'auth_failed',
  'auth_outside_policy',
  'https_required',
  'invalid_endpoint',
  'local_loopback_required',
]);

/** There is no list at such an address, which says nothing about the next one. */
const NOT_HERE: ReadonlySet<string> = new Set([
  'no_list',
  'empty_list',
  'malformed_payload',
  'redirect_refused',
]);

export interface DiscoveryFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly bodyText: () => Promise<string>;
}

export type DiscoveryFetchFn = (
  url: string,
  init: {
    readonly method: 'GET';
    readonly headers: Readonly<Record<string, string>>;
    readonly redirect: 'error';
    readonly signal?: AbortSignal;
  },
) => Promise<DiscoveryFetchResponse>;

export interface FetchProviderModelsOptions {
  readonly fetchFn?: DiscoveryFetchFn;
  readonly getCredential?: (providerId: string) => string | undefined;
  readonly existingModels?: readonly ModelRouteRecord[];
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** Permits probing public unauthenticated endpoints without forwarding any stored credential. */
  readonly allowUnauthenticated?: boolean;
  /** Where the models come from when the provider doesn't list them itself. */
  readonly backup?: BackupLists;
}

export interface FetchProviderModelsOutcome {
  readonly diff: FetchModelsDiff;
  readonly models: ModelRouteRecord[];
}

const UNKNOWN_CAPABILITIES: ModelCapabilities = {
  images: 'unknown',
  tools: 'unknown',
  reasoningEffort: 'unknown',
  cacheControl: 'unknown',
};

function defaultFetchFn(): DiscoveryFetchFn {
  return async (url, init) => {
    const res = await fetch(url, init);
    return {
      ok: res.ok,
      status: res.status,
      bodyText: () => res.text(),
    };
  };
}

function isAllowedLoopback(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

export function validateProviderEndpoint(provider: ProviderRecord): string | null {
  if (
    provider.accessMode === 'cloud_iam_unavailable' ||
    provider.accessMode === 'subscription' ||
    !provider.available
  ) {
    return 'auth_outside_policy';
  }
  let parsed: URL;
  try {
    parsed = new URL(provider.modelsEndpoint, provider.baseUrl);
  } catch {
    return 'invalid_endpoint';
  }
  const base = new URL(provider.baseUrl);
  if (parsed.origin !== base.origin) {
    return 'origin_mismatch';
  }
  if (provider.accessMode === 'local') {
    if (parsed.protocol !== 'http:' || !isAllowedLoopback(parsed.hostname)) {
      return 'local_loopback_required';
    }
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return 'https_required';
  }
  return null;
}

export function buildDiscoveryHeaders(
  provider: ProviderRecord,
  credential: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (!credential) {
    return headers;
  }
  if (provider.compatibility === 'anthropic' || provider.compatibility === 'anthropic-compatible') {
    headers['x-api-key'] = credential;
    headers['anthropic-version'] = '2023-06-01';
  } else if (provider.compatibility === 'google') {
    headers['x-goog-api-key'] = credential;
  } else {
    headers.Authorization = `Bearer ${credential}`;
  }
  return headers;
}

function positiveIntOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isInteger(val) && val > 0 ? val : null;
}

function parsePage(
  provider: ProviderRecord,
  address: string,
  rawJson: unknown,
): { entries: ListedModel[]; nextCursorUrl: string | null } {
  if (typeof rawJson !== 'object' || rawJson === null) {
    throw new Error('malformed_payload');
  }
  // Together answers with the bare list.
  const obj = (Array.isArray(rawJson) ? { data: rawJson } : rawJson) as Record<string, unknown>;
  const entries: ListedModel[] = [];

  if (provider.compatibility === 'google') {
    const models = Array.isArray(obj.models) ? obj.models : [];
    for (const item of models) {
      if (typeof item !== 'object' || item === null) continue;
      const m = item as Record<string, unknown>;
      const rawName = typeof m.name === 'string' ? m.name : '';
      const modelId = rawName.replace(/^models\//, '');
      if (!modelId) continue;
      entries.push({
        modelId,
        displayName: typeof m.displayName === 'string' && m.displayName ? m.displayName : modelId,
        contextWindow: positiveIntOrNull(m.inputTokenLimit),
        capabilities: { ...UNKNOWN_CAPABILITIES },
      });
    }
    const nextToken =
      typeof obj.nextPageToken === 'string' && obj.nextPageToken.length > 0
        ? obj.nextPageToken
        : null;
    if (nextToken) {
      const nextUrl = new URL(address);
      nextUrl.searchParams.set('pageToken', nextToken);
      return { entries, nextCursorUrl: nextUrl.toString() };
    }
    return { entries, nextCursorUrl: null };
  }

  if (provider.compatibility === 'ollama') {
    const models = Array.isArray(obj.models) ? obj.models : [];
    for (const item of models) {
      if (typeof item !== 'object' || item === null) continue;
      const m = item as Record<string, unknown>;
      const modelId =
        typeof m.model === 'string' ? m.model : typeof m.name === 'string' ? m.name : '';
      if (!modelId) continue;
      entries.push({
        modelId,
        displayName: typeof m.name === 'string' && m.name ? m.name : modelId,
        contextWindow: null,
        capabilities: { ...UNKNOWN_CAPABILITIES },
      });
    }
    return { entries, nextCursorUrl: null };
  }

  const data = [obj.data, obj.models].find((list) => Array.isArray(list)) ?? [];
  for (const item of data) {
    const m = (typeof item === 'string' ? { id: item } : (item ?? {})) as Record<string, unknown>;
    // Ollama's own list has no ids.
    const modelId = [m.id, m.model, m.name].find((id) => typeof id === 'string') ?? '';
    if (!modelId) continue;
    const displayName =
      typeof m.display_name === 'string' && m.display_name
        ? m.display_name
        : typeof m.name === 'string' && m.name
          ? m.name
          : modelId;
    const contextWindow =
      positiveIntOrNull(m.context_length) ??
      positiveIntOrNull(m.context_window) ??
      positiveIntOrNull(m.max_context_length);
    let reasoningEffort: ModelCapabilities['reasoningEffort'] = 'unknown';
    if (provider.providerId === OPENROUTER_PROVIDER_ID && Array.isArray(m.supported_parameters)) {
      reasoningEffort =
        m.supported_parameters.includes('reasoning') ||
        m.supported_parameters.includes('include_reasoning')
          ? 'supported'
          : 'unsupported';
    }
    entries.push({
      modelId,
      displayName,
      contextWindow,
      capabilities: {
        ...UNKNOWN_CAPABILITIES,
        reasoningEffort,
        cacheControl: provider.compatibility === 'anthropic' ? 'supported' : 'unknown',
      },
    });
  }

  const hasMore = obj.has_more === true;
  const lastId = typeof obj.last_id === 'string' && obj.last_id.length > 0 ? obj.last_id : null;
  if (hasMore && lastId) {
    const nextUrl = new URL(address);
    nextUrl.searchParams.set('after_id', lastId);
    return { entries, nextCursorUrl: nextUrl.toString() };
  }
  return { entries, nextCursorUrl: null };
}

/** A name or id the protocol refuses would make every later provider list unreadable. */
function usable(providerId: string, entry: ListedModel): ListedModel[] {
  if (!modelRouteRecordSchema.shape.modelId.safeParse(entry.modelId).success) return [];
  // OpenAI's models take tools only on Runware's Responses address, which isn't the one used here.
  if (providerId === 'runware' && entry.modelId.startsWith('openai')) return [];
  const displayName = entry.displayName.trim().slice(0, 128);
  const readable = modelRouteRecordSchema.shape.displayName.safeParse(displayName).success;
  return [{ ...entry, displayName: readable ? displayName : entry.modelId }];
}

type OwnList = ReadonlyMap<string, ListedModel> | string;

/** The provider's own list, or the code of what went wrong at the first address that said something. */
async function readOwnList(
  provider: ProviderRecord,
  options: FetchProviderModelsOptions,
): Promise<OwnList> {
  const endpointErr = validateProviderEndpoint(provider);
  if (endpointErr) return endpointErr;
  let failure = 'no_list';
  for (const address of listAddresses(provider)) {
    const list = await readListAt(address, provider, options);
    if (typeof list !== 'string') return list;
    if (failure === 'no_list') failure = list;
    if (!NOT_HERE.has(list)) break;
  }
  return failure;
}

async function readListAt(
  address: string,
  provider: ProviderRecord,
  options: FetchProviderModelsOptions,
): Promise<OwnList> {
  const credential = options.getCredential?.(provider.providerId);
  const fetchFn = options.fetchFn ?? defaultFetchFn();
  const base = new URL(provider.baseUrl);
  const collected = new Map<string, ListedModel>();
  let nextUrl: string | null = address;
  let pageCount = 0;

  while (nextUrl !== null && pageCount < MAX_PAGES && collected.size < MAX_LIST_MODELS) {
    pageCount += 1;
    const parsedNext = new URL(nextUrl);
    if (parsedNext.origin !== base.origin) return 'origin_mismatch';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const response = await fetchFn(parsedNext.toString(), {
        method: 'GET',
        headers: buildDiscoveryHeaders(provider, credential),
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) return 'redirect_refused';
      if (response.status === 401 || response.status === 403) return 'auth_failed';
      if (response.status === 429) return 'rate_limited';
      if ([404, 405, 410, 501].includes(response.status)) return 'no_list';
      if (!response.ok) return 'fetch_failed';
      const rawText = await response.bodyText();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_PAYLOAD_BYTES) return 'payload_too_large';
      const page = parsePage(provider, address, JSON.parse(rawText) as unknown);
      for (const entry of page.entries.flatMap((found) => usable(provider.providerId, found))) {
        if (collected.size < MAX_LIST_MODELS) collected.set(entry.modelId, entry);
      }
      nextUrl = page.nextCursorUrl;
    } catch (error) {
      const msg = error instanceof Error ? error.message.toLowerCase() : '';
      if (msg.includes('redirect')) return 'redirect_refused';
      if (msg.includes('abort')) return 'timeout';
      if (msg.includes('malformed') || error instanceof SyntaxError) return 'malformed_payload';
      return 'network_offline';
    } finally {
      clearTimeout(timer);
    }
  }
  // A local server may have no model yet; a service without one has answered something else.
  return collected.size === 0 && provider.accessMode !== 'local' ? 'empty_list' : collected;
}

/** Fills in what the provider's own list leaves open. */
function withFacts(entry: ListedModel, fact: ListedModel | undefined): ListedModel {
  if (!fact) return entry;
  const own = entry.capabilities;
  const known = (key: 'images' | 'tools' | 'reasoningEffort') =>
    own[key] === 'unknown' ? fact.capabilities[key] : own[key];
  return {
    ...entry,
    displayName: entry.displayName === entry.modelId ? fact.displayName : entry.displayName,
    contextWindow: entry.contextWindow ?? fact.contextWindow,
    capabilities: {
      ...fact.capabilities,
      ...own,
      images: known('images'),
      tools: known('tools'),
      reasoningEffort: known('reasoningEffort'),
    },
  };
}

/** The saved models with a new list worked in. A model the list leaves out is retired when `gone` says so. */
function mergeModels(
  provider: ProviderRecord,
  prior: readonly ModelRouteRecord[],
  list: ReadonlyMap<string, ListedModel>,
  provenance: 'catalog' | 'discovered',
  gone: (model: ModelRouteRecord) => boolean,
): Pick<FetchModelsDiff, 'added' | 'changed' | 'retired'> & { models: ModelRouteRecord[] } {
  const harnessId = provider.accessMode === 'local' ? 'local-api' : 'direct-api';
  const existingById = new Map(prior.map((m) => [m.modelId, m]));
  const added: string[] = [];
  const changed: string[] = [];
  const retired: string[] = [];
  const models: ModelRouteRecord[] = [];

  for (const [modelId, entry] of list) {
    const saved = existingById.get(modelId);
    if (!saved) {
      added.push(modelId);
      models.push({
        ...entry,
        routeId: makeModelRouteId(harnessId, provider.providerId, modelId),
        harnessId,
        providerId: provider.providerId,
        hidden: false,
        favorite: false,
        lastUsedAt: null,
        retired: false,
        provenance,
      });
      continue;
    }
    const mine = saved.provenance === 'user_override';
    const displayName = mine ? saved.displayName : entry.displayName;
    const contextWindow = saved.contextWindow ?? entry.contextWindow;
    const effort = entry.capabilities.reasoningEffort;
    const reasoningEffort =
      mine || effort === 'unknown' ? saved.capabilities.reasoningEffort : effort;
    if (
      saved.displayName !== displayName ||
      saved.contextWindow !== contextWindow ||
      saved.capabilities.reasoningEffort !== reasoningEffort ||
      saved.retired
    ) {
      changed.push(modelId);
    }
    // Never restore hidden: true on re-discovery; preserve favorite, lastUsedAt, and overrides.
    models.push({
      ...saved,
      displayName,
      contextWindow,
      capabilities: { ...entry.capabilities, ...saved.capabilities, reasoningEffort },
      retired: false,
      provenance: mine ? 'user_override' : provenance,
    });
  }

  for (const saved of prior) {
    if (list.has(saved.modelId)) continue;
    const retire = saved.retired || gone(saved);
    if (retire && !saved.retired) retired.push(saved.modelId);
    models.push({ ...saved, retired: retire });
  }
  return { added, changed, retired, models };
}

const SHIPPED_MODELS: ReadonlySet<string> = new Set(
  BUILTIN_PROVIDER_MODELS.map((model) => `${model.providerId} ${model.modelId}`),
);

/**
 * Lists the models of one provider. Its own list decides. When it has none, or asking failed before it ever answered,
 * the models of `backup` are added instead; a later answer of its own replaces them. Any other failure leaves the saved
 * models as they are. Hidden flags are never reset, and a model the user added or changed is never retired.
 */
export async function fetchProviderModels(
  provider: ProviderRecord,
  options: FetchProviderModelsOptions = {},
): Promise<FetchProviderModelsOutcome> {
  const now = options.now ?? Date.now;
  const prior = (options.existingModels ?? []).filter((m) => m.providerId === provider.providerId);
  const outcome = (
    ok: boolean,
    errorCode: string | null,
    merged?: ReturnType<typeof mergeModels>,
    preservedWorkingList = true,
  ): FetchProviderModelsOutcome => ({
    diff: {
      providerId: provider.providerId,
      fetchedAt: now(),
      ok,
      errorCode,
      added: merged?.added ?? [],
      changed: merged?.changed ?? [],
      retired: merged?.retired ?? [],
      preservedWorkingList,
    },
    models: merged?.models ?? [...prior],
  });

  // Nothing is asked for, not even a public list, before the provider is connected.
  if (
    provider.accessMode === 'api_key' &&
    !options.allowUnauthenticated &&
    !options.getCredential?.(provider.providerId)
  ) {
    return outcome(false, 'key_required');
  }
  const unlisted = PROVIDERS_WITHOUT_MODEL_LIST.has(provider.providerId);
  let own = unlisted ? 'no_list' : await readOwnList(provider, options);
  // Whatever such an address answers, it says nothing about the key.
  if (own === 'auth_failed' && PROVIDERS_WITH_UNDOCUMENTED_LIST.has(provider.providerId)) {
    own = 'no_list';
  }
  const useBackup =
    typeof own === 'string' &&
    !NO_BACKUP.has(own) &&
    !prior.some((model) => model.provenance === 'discovered' && !model.retired);
  const backup =
    typeof own !== 'string' || useBackup ? await options.backup?.(provider) : undefined;
  const facts = new Map(backup?.models.map((entry) => [entry.modelId, entry]));
  if (typeof own !== 'string') {
    const list = new Map(
      [...own].map(([modelId, entry]) => [modelId, withFacts(entry, facts.get(modelId))]),
    );
    const merged = mergeModels(
      provider,
      prior,
      list,
      'discovered',
      (model) => model.provenance !== 'user_override',
    );
    return outcome(true, null, merged, false);
  }
  if (!useBackup || facts.size === 0) return outcome(unlisted, unlisted ? null : own);
  const merged = mergeModels(
    provider,
    prior,
    facts,
    'catalog',
    (model) =>
      model.provenance === 'catalog' &&
      model.modelId !== 'default' &&
      (backup?.complete === true || !SHIPPED_MODELS.has(`${model.providerId} ${model.modelId}`)),
  );
  return outcome(true, null, merged);
}
