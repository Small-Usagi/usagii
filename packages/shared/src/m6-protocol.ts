import { z } from 'zod';
import { harnessManifestSchema, providerApiStyleSchema } from './acp-manifest';
import { UiCapabilityTierSchema } from './generative-ui';
import { modelModalitySchema } from './model-controls';
import { CachePolicySchema, resolveProviderCachePolicy } from './providers';
import { planAccessSchema } from './subscription-access';

const PROTOCOL_VERSION = 1 as const;

const ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const CUSTOM_PROVIDER_ID_RE = /^custom:[a-z0-9][a-z0-9._-]{1,47}$/;
const MODEL_ID_RE = /^[A-Za-z0-9@~][A-Za-z0-9._:/@~+-]{0,127}$/;

const msgId = z.string().min(1).max(64);
const safeStr = (max: number) => z.string().min(1).max(max);

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: msgId,
    type: z.literal(type),
    payload,
  });
}

export const providerKindSchema = z.enum(['builtin', 'custom']);
export type ProviderKind = z.infer<typeof providerKindSchema>;

export const providerAccessModeSchema = z.enum([
  'api_key',
  'local',
  'subscription',
  'cloud_iam_unavailable',
]);
export type ProviderAccessMode = z.infer<typeof providerAccessModeSchema>;

export const providerCompatibilitySchema = z.enum([
  'anthropic',
  'openai',
  'google',
  'xai',
  'deepseek',
  'mistral',
  'groq',
  'openrouter',
  'ollama',
  'lmstudio',
  'openai-compatible',
  'anthropic-compatible',
  'cloud-iam',
]);
export type ProviderCompatibility = z.infer<typeof providerCompatibilitySchema>;

export const modelCapabilityStateSchema = z.enum(['supported', 'unsupported', 'unknown']);
export type ModelCapabilityState = z.infer<typeof modelCapabilityStateSchema>;

export const modelProvenanceSchema = z.enum(['catalog', 'discovered', 'user_override']);
export type ModelProvenance = z.infer<typeof modelProvenanceSchema>;

/**
 * Legacy binding value from when the engine had its own `direct` chat adapter. It is no longer a
 * valid binding: stored rows and old IPC payloads that still carry it are normalized away on read
 * (never rejected), and new records never default to it. Bindings now always name a real harness.
 */
export const PROVIDER_USE_WITH_DIRECT = 'direct' as const;
/** The id of the real ACP harness a provider is bound to. */
export const providerUseWithSchema = z.string().regex(ID_RE);
/** Primary binding on a stored record: a harness id, or `''` when the provider needs a harness. */
const providerRecordUseWithSchema = z
  .union([z.literal(''), providerUseWithSchema])
  .transform((id) => (id === PROVIDER_USE_WITH_DIRECT ? '' : id));
/** Stored multi-bindings: legacy `'direct'` entries are dropped and duplicates collapsed. */
const providerRecordUseWithsSchema = z
  .array(providerUseWithSchema)
  .max(32)
  .transform((ids) => [...new Set(ids.filter((id) => id !== PROVIDER_USE_WITH_DIRECT))]);
export const OPENROUTER_BASE_URLS = {
  openai: 'https://openrouter.ai/api/v1',
  anthropic: 'https://openrouter.ai/api',
} as const;
export const OPENROUTER_MODELS_ENDPOINT = '/api/v1/models';

/** One manually-entered (or fetched) model id of an endpoint, with optional metadata and capabilities. */
export const endpointModelSchema = z.strictObject({
  modelId: z.string().regex(MODEL_ID_RE),
  displayName: safeStr(128).optional(),
  contextWindow: z.int().positive().nullable().optional(),
  maxOutputTokens: z.int().positive().nullable().optional(),
  reasoningLevels: z.array(safeStr(32)).max(16).optional(),
  inputModalities: z.array(modelModalitySchema).max(8).optional(),
  outputModalities: z.array(modelModalitySchema).max(8).optional(),
  imageGeneration: z.boolean().optional(),
  toolCalls: z.boolean().optional(),
  uiTier: UiCapabilityTierSchema.optional(),
});
export type EndpointModel = z.infer<typeof endpointModelSchema>;

/** Name of a request format, the way Pi writes it, such as `google-generative-ai`. */
export const API_FORMAT_RE = /^[a-z][a-z0-9-]{1,63}$/;

export const providerRecordSchema = z.strictObject({
  providerId: z.union([z.string().regex(ID_RE), z.string().regex(CUSTOM_PROVIDER_ID_RE)]),
  displayName: safeStr(80),
  kind: providerKindSchema,
  compatibility: providerCompatibilitySchema,
  baseUrl: z.string().url().max(256),
  modelsEndpoint: safeStr(128),
  accessMode: providerAccessModeSchema,
  accountAlias: safeStr(80),
  enabled: z.boolean(),
  available: z.boolean(),
  unavailableReason: safeStr(64).nullable(),
  updatedAt: z.int().nonnegative(),
  apiStyle: providerApiStyleSchema.default('openai'),
  /** Set exactly when `apiStyle` is `custom`. */
  apiFormat: z.string().regex(API_FORMAT_RE).optional(),
  /** Primary harness binding; `''` (the default) means no harness is bound yet. */
  useWith: providerRecordUseWithSchema.default(''),
  /** Multi-harness bindings (deduped). When omitted or empty, `[useWith]` is the canonical list. */
  useWiths: providerRecordUseWithsSchema.optional(),
  /** Editable models for custom endpoints and OpenRouter. */
  models: z.array(endpointModelSchema).max(256).default([]),
  /** Derived and read-only: true when the engine holds a key for this provider in memory. */
  hasKey: z.boolean().default(false),
  /** Optional prompt-cache governance policy (TTL, cache_control, sticky routing, cache sensitivity). */
  cachePolicy: CachePolicySchema.optional(),
});
export type ProviderRecord = z.infer<typeof providerRecordSchema>;

/** Canonical deduplicated list of assigned real harness ids for a provider (legacy `'direct'` is stripped). */
export function providerBindingsOf(
  provider: Pick<ProviderRecord, 'useWith' | 'useWiths'>,
): readonly string[] {
  const raw =
    provider.useWiths && provider.useWiths.length > 0 ? provider.useWiths : [provider.useWith];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of raw) {
    if (!id || id === PROVIDER_USE_WITH_DIRECT) continue;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export const modelCapabilitiesSchema = z.strictObject({
  images: modelCapabilityStateSchema,
  tools: modelCapabilityStateSchema,
  reasoningEffort: modelCapabilityStateSchema,
  cacheControl: modelCapabilityStateSchema,
  maxOutputTokens: z.int().positive().nullable().optional(),
  reasoningLevels: z.array(safeStr(32)).max(16).optional(),
  inputModalities: z.array(modelModalitySchema).max(8).optional(),
  outputModalities: z.array(modelModalitySchema).max(8).optional(),
  imageGeneration: z.boolean().optional(),
});
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>;

export const modelRouteRecordSchema = z.strictObject({
  routeId: safeStr(192),
  harnessId: safeStr(64),
  providerId: safeStr(64),
  modelId: z.string().regex(MODEL_ID_RE),
  displayName: safeStr(128),
  contextWindow: z.int().positive().nullable(),
  hidden: z.boolean(),
  favorite: z.boolean(),
  lastUsedAt: z.int().nonnegative().nullable(),
  retired: z.boolean(),
  provenance: modelProvenanceSchema,
  capabilities: modelCapabilitiesSchema,
  uiTier: UiCapabilityTierSchema.optional(),
});
export type ModelRouteRecord = z.infer<typeof modelRouteRecordSchema>;

export const fetchModelsDiffSchema = z.strictObject({
  providerId: safeStr(64),
  fetchedAt: z.int().nonnegative(),
  ok: z.boolean(),
  errorCode: safeStr(64).nullable(),
  added: z.array(safeStr(128)).max(512),
  changed: z.array(safeStr(128)).max(512),
  retired: z.array(safeStr(128)).max(512),
  preservedWorkingList: z.boolean(),
});
export type FetchModelsDiff = z.infer<typeof fetchModelsDiffSchema>;

export const harnessRosterEntrySchema = z.strictObject({
  manifest: harnessManifestSchema,
  adapterMode: z.enum(['acp', 'structured_cli', 'rpc', 'pty']),
  osSupport: z
    .array(z.enum(['win32', 'wsl']))
    .min(1)
    .max(2),
  binaryPath: safeStr(512).nullable(),
  subscriptionLabel: safeStr(80),
});
export type HarnessRosterEntry = z.infer<typeof harnessRosterEntrySchema>;

export const normalizedUsageSchema = z.strictObject({
  billingClass: z.enum(['subscription', 'direct_api', 'local']),
  uncachedInputCount: z.int().nonnegative().nullable(),
  cacheReadCount: z.int().nonnegative().nullable(),
  cacheWriteCount: z.int().nonnegative().nullable(),
  outputCount: z.int().nonnegative().nullable(),
  totalInputCount: z.int().nonnegative().nullable(),
  queueMs: z.number().nonnegative().nullable(),
  ttftMs: z.number().nonnegative().nullable(),
  activeGenMs: z.number().nonnegative().nullable(),
  liveTps: z.number().nonnegative().nullable(),
  tpsProvenance: z.enum(['reported', 'estimated', 'unavailable']),
  estimatedApiCostUsd: z.number().nonnegative().nullable(),
  pricingVersion: safeStr(32).nullable(),
});
export type NormalizedUsage = z.infer<typeof normalizedUsageSchema>;

/**
 * Create (no `providerId`; the engine derives `custom:<slug>`) or update a custom endpoint.
 * Never carries a key: keys travel only over the native private channel (D5).
 */
export const customProviderUpsertSchema = z.strictObject({
  providerId: z
    .union([z.literal('openrouter'), z.string().regex(CUSTOM_PROVIDER_ID_RE)])
    .optional(),
  displayName: safeStr(80),
  apiStyle: providerApiStyleSchema,
  /** Needed when `apiStyle` is `custom`. */
  apiFormat: z.string().regex(API_FORMAT_RE).optional(),
  useWith: providerUseWithSchema,
  useWiths: z.array(providerUseWithSchema).min(1).max(32).optional(),
  baseUrl: z.string().url().max(256),
  /** May be empty: a server that needs a key can only list its models once the key is saved. */
  models: z.array(endpointModelSchema).max(256),
  modelsEndpoint: safeStr(128).optional(),
  compatibility: z.enum(['openai-compatible', 'anthropic-compatible']).optional(),
  accessMode: z.enum(['api_key', 'local']).optional(),
  accountAlias: safeStr(80).optional(),
  enabled: z.boolean().optional(),
});
export type CustomProviderUpsert = z.infer<typeof customProviderUpsertSchema>;

/**
 * Sets only `enabled` on a seeded built-in or custom record. It never carries a key and never
 * changes identity, endpoint or models; a missing id is `unknown_provider` and writes nothing.
 */
export const providerEnableSchema = z.strictObject({
  providerId: safeStr(64),
  enabled: z.boolean(),
});
export type ProviderEnable = z.infer<typeof providerEnableSchema>;

/** Sets only the nickname (`displayName`) of a built-in or custom record. */
export const providerRenameSchema = z.strictObject({
  providerId: safeStr(64),
  displayName: safeStr(80),
});
export type ProviderRename = z.infer<typeof providerRenameSchema>;

/** Sets the assigned real harness ids on any built-in or custom provider. */
export const providerBindingsSetSchema = z.strictObject({
  providerId: safeStr(64),
  useWiths: z.array(providerUseWithSchema).min(1).max(32),
});
export type ProviderBindingsSet = z.infer<typeof providerBindingsSetSchema>;

/** Adds or updates a model and its capabilities on any built-in or custom provider. */
export const providerModelAddSchema = z.strictObject({
  providerId: safeStr(64),
  modelId: z.string().regex(MODEL_ID_RE),
  displayName: safeStr(128).optional(),
  contextWindow: z.int().positive().nullable().optional(),
  maxOutputTokens: z.int().positive().nullable().optional(),
  reasoningLevels: z.array(safeStr(32)).max(16).optional(),
  inputModalities: z.array(modelModalitySchema).max(8).optional(),
  outputModalities: z.array(modelModalitySchema).max(8).optional(),
  imageGeneration: z.boolean().optional(),
  toolCalls: z.boolean().optional(),
  uiTier: UiCapabilityTierSchema.optional(),
});
export type ProviderModelAdd = z.infer<typeof providerModelAddSchema>;

/** Permanently removes a model id from any built-in or custom provider (both config and routes). */
export const providerModelRemoveSchema = z.strictObject({
  providerId: safeStr(64),
  modelId: z.string().regex(MODEL_ID_RE),
});
export type ProviderModelRemove = z.infer<typeof providerModelRemoveSchema>;

/** Probes an endpoint's model list before saving a custom provider. */
export const providerModelsProbeSchema = z.strictObject({
  baseUrl: z.string().url().max(256),
  apiStyle: providerApiStyleSchema,
  providerId: safeStr(64).optional(),
});
export type ProviderModelsProbe = z.infer<typeof providerModelsProbeSchema>;

export const providerModelsProbeResultSchema = z.strictObject({
  ok: z.boolean(),
  errorCode: safeStr(64).nullable(),
  models: z.array(endpointModelSchema).max(256),
});
export type ProviderModelsProbeResult = z.infer<typeof providerModelsProbeResultSchema>;

/** Result of a one-token probe request. `message` is a fixed-vocabulary hint, never a key. */
export const providerTestResultSchema = z.strictObject({
  providerId: safeStr(64),
  ok: z.boolean(),
  errorCode: z
    .enum([
      'key_required',
      'unknown_provider',
      'invalid_endpoint',
      'unauthorized',
      'not_found',
      'rate_limited',
      'server_error',
      'timeout',
      'network',
      'unsupported',
      'failed',
    ])
    .nullable(),
  message: z.string().max(200).nullable(),
  latencyMs: z.int().nonnegative().nullable(),
});
export type ProviderTestResult = z.infer<typeof providerTestResultSchema>;

export function makeModelRouteId(harnessId: string, providerId: string, modelId: string): string {
  return `${harnessId}::${providerId}::${modelId}`;
}

/**
 * Providers that support both CLI OAuth and direct API key authentication
 * (e.g. OpenCode Go supports OpenCode CLI OAuth and `https://opencode.ai/zen/go/v1` API keys).
 */
export const DUAL_AUTH_PROVIDER_IDS: ReadonlySet<string> = new Set(['opencode-go']);

/** Providers whose API has no model list: the models that ship with Usagii stay. */
export const PROVIDERS_WITHOUT_MODEL_LIST: ReadonlySet<string> = new Set([
  'gitlab',
  'bob',
  'stakpak',
]);

/** Providers with no known address that says whether a key works; the first message shows it. */
export const PROVIDERS_WITHOUT_KEY_CHECK: ReadonlySet<string> = new Set(['bob', 'stakpak']);

/** Returns true when a provider supports both OAuth CLI auth and direct API key auth. */
export function isDualAuthProvider(providerId: string): boolean {
  return DUAL_AUTH_PROVIDER_IDS.has(providerId);
}

/**
 * Pairs of built-in provider IDs that represent the same vendor's OAuth CLI route and direct API key route.
 * The engine keeps both records disjoint (`OfficialBinaryRoute` vs `DirectApiKeyRoute`), while the UI
 * presents them as a single unified provider card with an `OAuth` | `API Key` switcher in detail view.
 */
export const UNIFIED_PROVIDER_PAIRS: Readonly<Record<string, string>> = Object.freeze({
  anthropic: 'claude-subscription',
  openai: 'chatgpt-subscription',
  google: 'gemini-subscription',
  xai: 'grok-subscription',
  muse: 'muse-subscription',
});

/** Returns the paired OAuth subscription provider ID for a canonical API provider ID, or null. */
export function unifiedOAuthPeerId(apiProviderId: string): string | null {
  return UNIFIED_PROVIDER_PAIRS[apiProviderId] ?? null;
}

/** Returns the canonical API provider ID for a paired OAuth subscription provider ID, or null. */
export function unifiedApiPeerId(oauthProviderId: string): string | null {
  for (const [apiId, oauthId] of Object.entries(UNIFIED_PROVIDER_PAIRS)) {
    if (oauthId === oauthProviderId) return apiId;
  }
  return null;
}

/**
 * @primitive POPULAR_PROVIDER_IDS & matchesProviderSearch
 * @invariants
 * - Ordered list of the 7 popular provider presets displayed first in the Add Provider catalog.
 * - Hidden search aliases improve discoverability without rendering extra text in the UI.
 * @consumers ProvidersPanel
 */
export const POPULAR_PROVIDER_IDS: readonly string[] = Object.freeze([
  'openai',
  'anthropic',
  'google',
  'xai',
  'github-copilot',
  'opencode-go',
  'openrouter',
]);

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
  bedrock: ['aws', 'amazon'],
  vertex: ['gcp', 'google cloud'],
});

/** Matches a provider against a user search query using displayName, providerId, and hidden aliases. */
export function matchesProviderSearch(
  provider: Pick<ProviderRecord, 'providerId' | 'displayName'>,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (q.length === 0) return true;
  if (
    provider.displayName.toLowerCase().includes(q) ||
    provider.providerId.toLowerCase().includes(q)
  ) {
    return true;
  }
  const aliases = PROVIDER_SEARCH_ALIASES[provider.providerId];
  return aliases ? aliases.some((alias) => alias.includes(q)) : false;
}

const RAW_BUILTIN_PROVIDERS: readonly ProviderRecord[] = [
  providerRecordSchema.parse({
    providerId: 'anthropic',
    displayName: 'Anthropic',
    kind: 'builtin',
    compatibility: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Anthropic API',
    enabled: true,
    available: true,
    unavailableReason: null,
    apiStyle: 'anthropic',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'openai',
    displayName: 'OpenAI',
    kind: 'builtin',
    compatibility: 'openai',
    baseUrl: 'https://api.openai.com',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'OpenAI API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'google',
    displayName: 'Google',
    kind: 'builtin',
    compatibility: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com',
    modelsEndpoint: '/v1beta/models',
    accessMode: 'api_key',
    accountAlias: 'Google Gemini API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'xai',
    displayName: 'xAI',
    kind: 'builtin',
    compatibility: 'xai',
    baseUrl: 'https://api.x.ai',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'xAI API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'muse',
    displayName: 'Meta Muse',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.meta.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Meta Model API',
    enabled: true,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    kind: 'builtin',
    compatibility: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    modelsEndpoint: '/models',
    accessMode: 'api_key',
    accountAlias: 'DeepSeek API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'mistral',
    displayName: 'Mistral',
    kind: 'builtin',
    compatibility: 'mistral',
    baseUrl: 'https://api.mistral.ai',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Mistral API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'groq',
    displayName: 'Groq',
    kind: 'builtin',
    compatibility: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelsEndpoint: '/openai/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Groq API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    kind: 'builtin',
    compatibility: 'openrouter',
    baseUrl: OPENROUTER_BASE_URLS.openai,
    modelsEndpoint: OPENROUTER_MODELS_ENDPOINT,
    accessMode: 'api_key',
    accountAlias: 'OpenRouter API',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'ollama',
    displayName: 'Ollama (Local)',
    kind: 'builtin',
    compatibility: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelsEndpoint: '/api/tags',
    accessMode: 'local',
    accountAlias: 'Local loopback',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'lmstudio',
    displayName: 'LM Studio (Local)',
    kind: 'builtin',
    compatibility: 'lmstudio',
    baseUrl: 'http://127.0.0.1:1234',
    modelsEndpoint: '/v1/models',
    accessMode: 'local',
    accountAlias: 'Local loopback',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'claude-subscription',
    displayName: 'Claude Subscription',
    kind: 'builtin',
    compatibility: 'anthropic',
    baseUrl: 'https://claude.ai',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: true,
    available: true,
    unavailableReason: null,
    apiStyle: 'anthropic',
    useWith: 'claude-code',
    useWiths: ['claude-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'chatgpt-subscription',
    displayName: 'ChatGPT Subscription',
    kind: 'builtin',
    compatibility: 'openai',
    baseUrl: 'https://chatgpt.com',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: true,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'codex',
    useWiths: ['codex'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'gemini-subscription',
    displayName: 'Gemini AI Plan',
    kind: 'builtin',
    compatibility: 'google',
    baseUrl: 'https://gemini.google.com',
    modelsEndpoint: '/v1beta/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: true,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'antigravity',
    useWiths: ['antigravity'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'grok-subscription',
    displayName: 'Grok Subscription',
    kind: 'builtin',
    compatibility: 'xai',
    baseUrl: 'https://grok.com',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'grok-build',
    useWiths: ['grok-build'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'muse-subscription',
    displayName: 'Muse Subscription',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://dev.meta.ai/docs/muse-code',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'muse-code',
    useWiths: ['muse-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'github-copilot',
    displayName: 'GitHub Copilot',
    kind: 'builtin',
    compatibility: 'openai',
    baseUrl: 'https://github.com/features/copilot',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'Official CLI OAuth',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'copilot-cli',
    useWiths: ['copilot-cli'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'opencode-go',
    displayName: 'OpenCode Go',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'subscription',
    accountAlias: 'OAuth or API key',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'opencode',
    useWiths: ['opencode'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'tokenharbor',
    displayName: 'Token Harbor API',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://tokenharbor.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Token Harbor API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'openkodo',
    displayName: 'OpenKodo API',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.openkodo.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'OpenKodo API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'experiential-labs',
    displayName: 'Experiential Labs API',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.experientiallabs.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Experiential Labs API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'zai',
    displayName: 'Z.ai',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    modelsEndpoint: '/api/paas/v4/models',
    accessMode: 'api_key',
    accountAlias: 'Z.ai API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'glm-acp-agent',
    useWiths: ['glm-acp-agent'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'zai-coding',
    displayName: 'Z.ai Coding Plan',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    modelsEndpoint: '/api/coding/paas/v4/models',
    accessMode: 'api_key',
    accountAlias: 'Z.ai Coding Plan API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'glm-acp-agent',
    useWiths: ['glm-acp-agent'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'minimax',
    displayName: 'MiniMax',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.minimax.io/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'MiniMax API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'minimax-code',
    useWiths: ['minimax-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'poolside',
    displayName: 'Poolside',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://inference.poolside.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Poolside API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'poolside',
    useWiths: ['poolside'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'gitlab',
    displayName: 'GitLab',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://gitlab.com',
    modelsEndpoint: '/api/v4/personal_access_tokens/self',
    accessMode: 'api_key',
    accountAlias: 'GitLab access token',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'gitlab-duo',
    useWiths: ['gitlab-duo'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'bob',
    displayName: 'IBM Bob',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://bob.ibm.com',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'IBM Bob API key',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'bob',
    useWiths: ['bob'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'stakpak',
    displayName: 'Stakpak',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://apiv2.stakpak.dev',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Stakpak API key',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'stakpak',
    useWiths: ['stakpak'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'autohand',
    displayName: 'Autohand',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://inference.autohand.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Autohand API key',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'autohand',
    useWiths: ['autohand'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'moonshot',
    displayName: 'Moonshot AI',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.moonshot.ai/v1',
    modelsEndpoint: '/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Moonshot AI API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'kimi-code',
    useWiths: ['kimi-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'kimi-coding',
    displayName: 'Kimi Coding Plan',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://api.kimi.ai/coding/v1',
    modelsEndpoint: '/coding/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Kimi Coding Plan API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'kimi-code',
    useWiths: ['kimi-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'alibaba',
    displayName: 'Alibaba Qwen',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    modelsEndpoint: '/compatible-mode/v1/models',
    accessMode: 'api_key',
    accountAlias: 'Alibaba Cloud Model Studio API',
    enabled: false,
    available: true,
    unavailableReason: null,
    apiStyle: 'openai',
    useWith: 'qwen-code',
    useWiths: ['qwen-code'],
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'bedrock',
    displayName: 'Amazon Bedrock',
    kind: 'builtin',
    compatibility: 'cloud-iam',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    modelsEndpoint: '/foundation-models',
    accessMode: 'cloud_iam_unavailable',
    accountAlias: 'AWS IAM deployment',
    enabled: false,
    available: false,
    unavailableReason: 'auth_outside_policy',
    updatedAt: 0,
  }),
  providerRecordSchema.parse({
    providerId: 'vertex',
    displayName: 'Google Vertex AI',
    kind: 'builtin',
    compatibility: 'cloud-iam',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com',
    modelsEndpoint: '/v1/publishers/google/models',
    accessMode: 'cloud_iam_unavailable',
    accountAlias: 'GCP IAM deployment',
    enabled: false,
    available: false,
    unavailableReason: 'auth_outside_policy',
    updatedAt: 0,
  }),
];

export const BUILTIN_PROVIDERS: readonly ProviderRecord[] = RAW_BUILTIN_PROVIDERS.map((provider) =>
  providerRecordSchema.parse({
    ...provider,
    cachePolicy: resolveProviderCachePolicy({
      providerId: provider.providerId,
      compatibility: provider.compatibility,
    }),
  }),
);

function catalogModel(
  harnessId: string,
  providerId: string,
  modelId: string,
  displayName: string,
  contextWindow: number | null,
): ModelRouteRecord {
  return modelRouteRecordSchema.parse({
    routeId: makeModelRouteId(harnessId, providerId, modelId),
    harnessId,
    providerId,
    modelId,
    displayName,
    contextWindow,
    hidden: false,
    favorite: false,
    lastUsedAt: null,
    retired: false,
    provenance: 'catalog',
    capabilities: {
      images: providerId === 'openai' || providerId === 'anthropic' ? 'supported' : 'unknown',
      tools: 'supported',
      reasoningEffort:
        providerId === 'openai' || providerId === 'anthropic' ? 'supported' : 'unknown',
      cacheControl: providerId === 'anthropic' ? 'supported' : 'unknown',
    },
  });
}

// Includes identical model IDs (e.g. gpt-4.1-mini, claude-sonnet-4-5) across distinct serving providers.
export const BUILTIN_PROVIDER_MODELS: readonly ModelRouteRecord[] = [
  catalogModel('direct-api', 'openai', 'gpt-4.1-mini', 'GPT-4.1 mini', 1_047_576),
  catalogModel('direct-api', 'openrouter', 'gpt-4.1-mini', 'GPT-4.1 mini', 1_047_576),
  catalogModel('direct-api', 'anthropic', 'claude-sonnet-4-5', 'Claude Sonnet 4.5', 200_000),
  catalogModel('direct-api', 'openrouter', 'claude-sonnet-4-5', 'Claude Sonnet 4.5', 200_000),
  catalogModel('direct-api', 'google', 'gemini-2.5-pro', 'Gemini 2.5 Pro', 1_048_576),
  catalogModel('direct-api', 'xai', 'grok-code-fast-1', 'Grok Code Fast 1', 256_000),
  catalogModel('direct-api', 'muse', 'muse-spark-1.3', 'Muse Spark 1.3', 1_048_576),
  catalogModel('direct-api', 'muse', 'muse-wonder-1.0', 'Muse Wonder 1.0', 1_048_576),
  catalogModel('direct-api', 'muse', 'muse-ember-1.1', 'Muse Ember 1.1', 1_048_576),
  catalogModel('direct-api', 'deepseek', 'deepseek-chat', 'DeepSeek Chat', 128_000),
  catalogModel('direct-api', 'mistral', 'codestral-latest', 'Codestral Latest', 256_000),
  catalogModel('direct-api', 'groq', 'llama-3.3-70b-versatile', 'Llama 3.3 70B', 128_000),
  // Their harness picks the model; the entry makes them pickable.
  catalogModel('direct-api', 'gitlab', 'default', 'GitLab Duo default', null),
  catalogModel('direct-api', 'bob', 'default', 'IBM Bob default', null),
  catalogModel('direct-api', 'stakpak', 'default', 'Stakpak default', null),
  catalogModel('local-api', 'ollama', 'qwen2.5-coder:14b', 'Qwen 2.5 Coder 14B', null),
  catalogModel('local-api', 'lmstudio', 'local-model', 'LM Studio Loaded Model', null),
];

export const M6_MESSAGE_TYPES = [
  'provider.roster.get',
  'provider.roster',
  'provider.upsert',
  'provider.upsert.result',
  'provider.enable',
  'provider.enable.result',
  'provider.rename',
  'provider.rename.result',
  'provider.bindings.set',
  'provider.bindings.set.result',
  'provider.plan.access.get',
  'provider.plan.signin.start',
  'provider.plan.access',
  'provider.delete',
  'provider.delete.result',
  'provider.models.fetch',
  'provider.models.fetch.result',
  'provider.models.probe',
  'provider.models.probe.result',
  'provider.model.add',
  'provider.model.add.result',
  'provider.model.remove',
  'provider.model.remove.result',
  'provider.model.update',
  'provider.model.update.result',
  'provider.test',
  'provider.test.result',
  'harness.probe',
  'harness.probe.result',
] as const;

export const m6MessageSchema = z.discriminatedUnion('type', [
  envelope('provider.roster.get', z.strictObject({})),
  envelope(
    'provider.roster',
    z.strictObject({
      providers: z.array(providerRecordSchema).max(128),
      models: z.array(modelRouteRecordSchema).max(2048),
      harnesses: z.array(harnessRosterEntrySchema).max(64),
    }),
  ),
  envelope('provider.upsert', customProviderUpsertSchema),
  envelope('provider.upsert.result', z.strictObject({ provider: providerRecordSchema })),
  envelope('provider.enable', providerEnableSchema),
  envelope('provider.enable.result', z.strictObject({ provider: providerRecordSchema })),
  envelope('provider.rename', providerRenameSchema),
  envelope('provider.rename.result', z.strictObject({ provider: providerRecordSchema })),
  envelope('provider.bindings.set', providerBindingsSetSchema),
  envelope('provider.bindings.set.result', z.strictObject({ provider: providerRecordSchema })),
  // `refresh` re-runs the harness sign-in checks; without it the last known states are returned.
  envelope('provider.plan.access.get', z.strictObject({ refresh: z.boolean().optional() })),
  // The user was sent to a harness's own sign-in; the engine re-checks that pair until it succeeds.
  envelope(
    'provider.plan.signin.start',
    z.strictObject({ providerId: safeStr(64), harnessId: safeStr(64) }),
  ),
  envelope('provider.plan.access', z.strictObject({ access: z.array(planAccessSchema).max(16) })),
  envelope(
    'provider.delete',
    z.strictObject({ providerId: z.string().regex(CUSTOM_PROVIDER_ID_RE) }),
  ),
  envelope(
    'provider.delete.result',
    z.strictObject({ providerId: safeStr(64), removed: z.boolean() }),
  ),
  envelope('provider.models.fetch', z.strictObject({ providerId: safeStr(64) })),
  envelope(
    'provider.models.fetch.result',
    z.strictObject({
      diff: fetchModelsDiffSchema,
      models: z.array(modelRouteRecordSchema).max(2048),
    }),
  ),
  envelope('provider.models.probe', providerModelsProbeSchema),
  envelope('provider.models.probe.result', providerModelsProbeResultSchema),
  envelope('provider.model.add', providerModelAddSchema),
  envelope(
    'provider.model.add.result',
    z.strictObject({
      provider: providerRecordSchema,
      models: z.array(modelRouteRecordSchema).max(2048),
    }),
  ),
  envelope('provider.model.remove', providerModelRemoveSchema),
  envelope(
    'provider.model.remove.result',
    z.strictObject({
      provider: providerRecordSchema,
      models: z.array(modelRouteRecordSchema).max(2048),
    }),
  ),
  envelope(
    'provider.model.update',
    z.strictObject({
      routeId: safeStr(192),
      hidden: z.boolean().optional(),
      favorite: z.boolean().optional(),
      lastUsedAt: z.int().nonnegative().nullable().optional(),
    }),
  ),
  envelope('provider.model.update.result', z.strictObject({ model: modelRouteRecordSchema })),
  envelope(
    'provider.test',
    z.strictObject({ providerId: safeStr(64), modelId: z.string().regex(MODEL_ID_RE).optional() }),
  ),
  envelope('provider.test.result', providerTestResultSchema),
  envelope('harness.probe', z.strictObject({})),
  envelope(
    'harness.probe.result',
    z.strictObject({ harnesses: z.array(harnessRosterEntrySchema).max(64) }),
  ),
]);

export type M6Message = z.infer<typeof m6MessageSchema>;
