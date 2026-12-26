import { z } from 'zod';
import { HARNESS_KEY_RECIPES } from './harness-key-recipes';
import {
  harnessCliArgsSchema,
  harnessModelSchema,
  harnessSessionConfigSchema,
  MAX_HARNESS_MODELS,
} from './model-controls';

const HARNESS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const CUSTOM_HARNESS_ID_RE = /^custom:[a-z0-9][a-z0-9._-]{0,47}$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_ENV_NAME_RE = /(?:key|token|secret|pass|auth|cookie|cred|bearer|session|priv)/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const harnessBlockerCodeSchema = z.enum([
  'binary_not_found',
  'version_unsupported',
  'uncertified_build',
  'auth_required',
  'route_undocumented',
  'custom_invalid',
]);
export type HarnessBlockerCode = z.infer<typeof harnessBlockerCodeSchema>;

export const harnessCapabilitiesSchema = z.strictObject({
  observableTurnEnd: z.boolean(),
  toolIntents: z.boolean(),
  enforceableReadOnly: z.boolean(),
  modelSelection: z.boolean(),
  systemPrefixControl: z.boolean(),
  sessionLoad: z.boolean(),
  images: z.boolean(),
  usage: z.boolean(),
  nativeApprovals: z.boolean(),
  /**
   * Whether the harness loads session `mcpServers` (ACP `session/new` / `session/load` /
   * `session/resume`) and exposes their tools to the model. Absent = `true` (every ACP harness
   * accepts session MCP servers); set `false` only for a harness known to ignore them, so GenUI
   * `guided-tools` turns degrade to `frontier-spec` instead of advertising unreachable tools.
   */
  mcpTools: z.boolean().optional(),
  /**
   * The harness's default MCP tool-call timeout in ms, when known to be short (ACP `mcpServers`
   * cannot set a per-server timeout). Absent = long/unknown (Claude Code resets on progress,
   * OpenCode 12 h, Gemini 10 min). Below {@link MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS} the blocking
   * GenUI MCP tools (`ask_user_choice`, `request_user_form`) are not offered; `render_diagram`
   * still is. Native questions on those harnesses still arrive as form elicitations.
   */
  mcpToolTimeoutMs: z.int().positive().max(86_400_000).optional(),
});
export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;

/**
 * @primitive harnessSupportsMcpTools
 * @invariants Pure: `capabilities.mcpTools !== false` (absent defaults to `true` for ACP harnesses).
 * @consumers `DurableChatService` GenUI tier routing, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function harnessSupportsMcpTools(manifest: {
  readonly capabilities: Pick<HarnessCapabilities, 'mcpTools'>;
}): boolean {
  return manifest.capabilities.mcpTools !== false;
}

/** Minimum harness MCP tool timeout (10 min) for offering blocking GenUI MCP tools. */
export const MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS = 600_000;

/**
 * @primitive harnessAllowsBlockingMcpTools
 * @invariants Pure: `harnessSupportsMcpTools(manifest)` and `mcpToolTimeoutMs` absent or
 * `>= MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS`. False => `ask_user_choice` / `request_user_form` are not
 * offered over MCP (guided-tools degrades to `frontier-spec`); `render_diagram` may still be.
 * @consumers `DurableChatService` GenUI tier routing, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function harnessAllowsBlockingMcpTools(manifest: {
  readonly capabilities: Pick<HarnessCapabilities, 'mcpTools' | 'mcpToolTimeoutMs'>;
}): boolean {
  const timeout = manifest.capabilities.mcpToolTimeoutMs;
  return (
    harnessSupportsMcpTools(manifest) &&
    (timeout === undefined || timeout >= MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS)
  );
}

export const harnessCertificationSchema = z
  .strictObject({
    state: z.enum(['available', 'unavailable']),
    blocker: harnessBlockerCodeSchema.nullable(),
    verifiedVersion: z.string().min(1).max(64).nullable(),
    capabilityTestDate: z.string().regex(DATE_RE).nullable(),
  })
  .refine(
    (c) =>
      c.state === 'available'
        ? c.blocker === null && c.verifiedVersion !== null && c.capabilityTestDate !== null
        : c.blocker !== null,
    {
      message: 'available harnesses require verifiedVersion, capabilityTestDate, and null blocker',
    },
  );
export type HarnessCertification = z.infer<typeof harnessCertificationSchema>;

export const envAllowlistEntrySchema = z
  .string()
  .regex(ENV_NAME_RE)
  .refine((name) => !SECRET_ENV_NAME_RE.test(name), {
    message: 'env allowlist must never forward secret or credential variables',
  });

/**
 * Wire style an endpoint speaks; a harness declares which styles it accepts (D2/D3). `openai` is Chat Completions.
 * `custom` goes with a format name the user typed (`ProviderRecord.apiFormat`).
 */
export const providerApiStyleSchema = z.enum(['openai', 'openai-responses', 'anthropic', 'custom']);
export type ProviderApiStyle = z.infer<typeof providerApiStyleSchema>;

/**
 * Declarative recipe for pointing a harness CLI at a user endpoint (D3). Applied only to the
 * launched process for a turn whose model belongs to the endpoint (D4); it is never merged into
 * `envAllowlist`, so the secret-name guard on forwarded environment stays intact. Only mappings
 * verified against the installed CLI or its official docs may be declared.
 */
const endpointStyles = z.array(providerApiStyleSchema).min(1).max(4);

/**
 * How one process is pointed at a provider. Values may hold `{model}`, `{apiUrl}` (the address requests go under, such
 * as `https://api.openai.com/v1`), `{chatUrl}` / `{messagesUrl}` (the full address of one request), `{baseUrl}` (`{apiUrl}` without a
 * last `/v1`), in `env` also `{apiKey}`, and outside the file `{file}` / `{folder}`. The key never goes into an argument or a file: those can be read by other programs.
 */
const endpointText = z.string().min(1).max(256);
const endpointArgs = z
  .array(
    endpointText.refine((arg) => !arg.includes('{apiKey}'), { message: 'no key in arguments' }),
  )
  .min(1)
  .max(8);
export const endpointRecipeSchema = z.strictObject({
  env: z.record(z.string().regex(ENV_NAME_RE), endpointText),
  args: endpointArgs.optional(),
  /** Arguments that belong before the one that starts ACP. */
  argsBeforeAcp: endpointArgs.optional(),
  /** A settings file for harnesses that take a model or address no other way. Placeholders become quoted strings. */
  file: z
    .strictObject({
      name: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z]+)+$/),
      content: z
        .string()
        .min(1)
        .max(2048)
        .refine((text) => !text.includes('{apiKey}'), { message: 'no key in files' }),
    })
    .optional(),
  /** ACP sign-in that uses the key in `env`. Like `savedLoginMethod`, never one that opens a browser. */
  loginMethod: z.string().min(1).max(64).optional(),
  /** ACP session option that picks the model. */
  modelOption: z
    .strictObject({ configId: z.string().min(1).max(64), value: endpointText })
    .optional(),
});
export type EndpointRecipe = z.infer<typeof endpointRecipeSchema>;

export const customEndpointSchema = z.union([
  z.strictObject({
    styles: endpointStyles,
    env: z.strictObject({
      baseUrl: z.string().regex(ENV_NAME_RE).optional(),
      apiKey: z.string().regex(ENV_NAME_RE),
      model: z.string().regex(ENV_NAME_RE).optional(),
      clear: z.array(z.string().regex(ENV_NAME_RE)).max(8).optional(),
    }),
    /** Extra CLI args; `{baseUrl}` is replaced with the endpoint URL. */
    args: z
      .strictObject({
        baseUrl: z.array(z.string().min(1).max(128)).min(1).max(8).optional(),
      })
      .optional(),
    /**
     * For adapters that read their config as one JSON object from an environment variable and
     * ignore CLI config flags (codex-acp's `CODEX_CONFIG`): the launch sets `env` to
     * `{ [baseUrlKey]: <endpoint URL> }` for that process only.
     */
    configJson: z
      .strictObject({
        env: z.string().regex(ENV_NAME_RE),
        baseUrlKey: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
      })
      .optional(),
  }),
  z.strictObject({
    styles: endpointStyles,
    configContent: z.strictObject({ kind: z.literal('opencode') }),
  }),
  /** Recipes: `byStyle` for any provider that speaks a style, `providers` for single ones, which win. */
  z
    .strictObject({
      styles: z.array(providerApiStyleSchema).max(4),
      byStyle: z.partialRecord(providerApiStyleSchema, endpointRecipeSchema).optional(),
      providers: z.record(z.string().min(1).max(64), endpointRecipeSchema).optional(),
    })
    .refine(
      (m) =>
        [...m.styles].sort().join() ===
        Object.keys(m.byStyle ?? {})
          .sort()
          .join(),
      { message: 'styles must name exactly the byStyle recipes' },
    ),
]);
export type CustomEndpointMapping = z.infer<typeof customEndpointSchema>;

/** Built-in providers whose key only works in the vendor's own harness, whatever API style it speaks. */
export const HARNESS_ONLY_PROVIDER_IDS: ReadonlySet<string> = new Set([
  'gitlab',
  'bob',
  'stakpak',
  'autohand',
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
  'ollama',
  'lmstudio',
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

export const harnessManifestSchema = z.strictObject({
  manifestVersion: z.literal(1),
  harnessId: z.union([z.string().regex(HARNESS_ID_RE), z.string().regex(CUSTOM_HARNESS_ID_RE)]),
  displayName: z.string().min(1).max(64),
  vendorDocsUrl: z.string().url(),
  productIdentity: z.string().min(1).max(128),
  minimumVersion: z.string().min(1).max(32).nullable(),
  /**
   * How the probe reads the installed version. `cli` (default) runs `<binary> --version`.
   * `acpInitialize` sends one ACP `initialize` request and reads `agentInfo.version`, for adapters
   * with no version flag whose entrypoint always starts the ACP server (`pi-acp`).
   */
  versionProbe: z.enum(['cli', 'acpInitialize']).optional(),
  executableCandidates: z.strictObject({
    /** Empty for a harness without a Windows build; it then runs only in projects inside WSL. */
    win32: z.array(z.string().min(1).max(256)).max(8),
    wsl: z.array(z.string().min(1).max(256)).min(1).max(8),
  }),
  /**
   * Args that start the ACP (or vendor dialect) server. May be empty for dedicated ACP adapter
   * binaries that take no arguments (e.g. `vibe-acp`, `amp-acp`).
   */
  acpArgs: z.array(z.string().min(1).max(128)).max(16),
  envAllowlist: z.array(envAllowlistEntrySchema).max(16),
  /** Environment the harness starts with; the user's own value for the same name wins. */
  defaultEnv: z.record(envAllowlistEntrySchema, z.string().max(256)).optional(),
  /** Environment that makes the harness ask before it acts. Wins over the user's own value for the same name. */
  approvalEnv: z.record(envAllowlistEntrySchema, z.string().max(256)).optional(),
  authOwner: z.literal('officialBinary'),
  /**
   * Set for ACP adapters that drive a vendor CLI which owns the subscription login
   * (`claude-agent-acp`, `codex-acp`). The probe certifies such a harness only when the vendor
   * CLI's own non-interactive login status reports signed in; an unknown or failed check keeps
   * it unavailable (`auth_required`) instead of granting the official-binary route on version alone.
   * An inconclusive check still permits a compatible independently authenticated endpoint;
   * an explicit sign-out blocks both routes.
   *
   * Also set for harnesses without a login status that Usagii sets up with a provider's key only (`vtcode`, `poolside`):
   * their check is always inconclusive, so they are listed but need a provider.
   */
  requiresVendorLogin: z.boolean().optional(),
  /**
   * ACP sign-in method that only uses a login the CLI already saved. Sent as `authenticate` before the session opens,
   * when the harness offers it. Never name one that opens a browser: a chat start must not wait for that.
   */
  savedLoginMethod: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i)
    .optional(),
  capabilities: harnessCapabilitiesSchema,
  certification: harnessCertificationSchema,
  /** Declarative per-turn model/effort/read-only CLI args (Q2). Absent = ignored. */
  cliArgs: harnessCliArgsSchema.optional(),
  /**
   * Composer controls sent as ACP session config options (`session/set_config_option`) after the
   * session opens, for adapters that ignore vendor CLI flags (`claude-agent-acp`, `codex-acp`).
   */
  sessionConfig: harnessSessionConfigSchema.optional(),
  /** Built-in model catalog shown on this harness's picker tab (Q1). */
  models: z.array(harnessModelSchema).max(MAX_HARNESS_MODELS).optional(),
  /** How to route this harness through a user endpoint (D3). Absent = not offered. */
  customEndpoint: customEndpointSchema.optional(),
  /**
   * One-shot headless prompt args (e.g. Antigravity `agy -p {prompt}`), used only as a read-only
   * subagent fallback when the ACP route fails to start. Must contain `{prompt}` exactly once as its
   * own token. Absent = no headless fallback.
   */
  headlessPromptArgs: z
    .array(z.string().min(1).max(128))
    .min(1)
    .max(8)
    .refine((tokens) => tokens.filter((t) => t === '{prompt}').length === 1, {
      message: 'headlessPromptArgs must contain the {prompt} token exactly once',
    })
    .optional(),
});
export type HarnessManifest = z.infer<typeof harnessManifestSchema>;

// User-entered custom harness args may carry absolute script paths; Windows command line caps at 32767.
const CUSTOM_HARNESS_ARG_MAX = 4096;

export const customAcpHarnessSchema = z.strictObject({
  harnessId: z.string().regex(CUSTOM_HARNESS_ID_RE),
  displayName: z.string().min(1).max(64),
  command: z
    .string()
    .min(1)
    .max(256)
    .refine((c) => !c.includes('\0') && !/[;&|`$<>]/.test(c), {
      message: 'custom binary path cannot contain shell metacharacters',
    }),
  /** May be empty for no-arg ACP adapter binaries, matching built-in `acpArgs`. */
  args: z.array(z.string().min(1).max(CUSTOM_HARNESS_ARG_MAX)).max(16),
  envAllowlist: z.array(envAllowlistEntrySchema).max(16),
});
export type CustomAcpHarness = z.infer<typeof customAcpHarnessSchema>;

export const approvalDecisionSchema = z.enum(['reject_once', 'allow_once', 'allow_tool_in_thread']);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

export const usageProvenanceSchema = z.enum(['reported', 'estimated', 'unavailable']);
export type UsageProvenance = z.infer<typeof usageProvenanceSchema>;

export const ACP_CERTIFIABLE_HARNESS_IDS: ReadonlySet<string> = new Set([
  'gemini-cli',
  'opencode',
  'claude-code',
  'codex',
  'cursor-agent',
  'goose',
  'hermes',
  'pi',
  // Google Antigravity (`agy acp`): first-class OfficialBinaryRoute; the probe certifies it from
  // the installed binary's version. Its login stays with the vendor CLI (no OAuth file reads).
  'antigravity',
  'copilot-cli',
  'codebuddy-code',
  'cline',
  'oh-my-pi',
  'grok-build',
  'kimi-code',
  'qwen-code',
  'factory-droid',
  'mistral-vibe',
  'kilo',
  'kiro-cli',
  'amp',
  'qoder',
  'devin',
  'auggie',
  'deepseek-harness',
  'mimo-code',
  'perch',
  'command-code',
  'junie',
  'fx',
  'muse-code',
  'autohand',
  'crow-cli',
  'glm-acp-agent',
  'minimax-code',
  'gitlab-duo',
  'bob',
  'deepagents',
  'poolside',
  'vtcode',
  'stakpak',
]);

const GLM_RECIPE: EndpointRecipe = {
  env: { Z_AI_API_KEY: '{apiKey}', ACP_GLM_BASE_URL: '{apiUrl}', ACP_GLM_MODEL: '{model}' },
};

const vtcodeRecipe = (provider: string, env: Record<string, string>): EndpointRecipe => ({
  env,
  args: ['--provider', provider, '--model', '{model}'],
});

const stakpakRecipe = (provider: string, env: Record<string, string>): EndpointRecipe => ({
  env,
  file: {
    name: 'config.toml',
    content: `[settings]

[profiles.default]
provider = "local"
model = {model}

[profiles.default.providers.${provider}]
type = "${provider}"
api_endpoint = {apiUrl}
`,
  },
  argsBeforeAcp: ['--config', '{file}'],
});

export const BUILTIN_HARNESS_MANIFESTS: readonly HarnessManifest[] = [
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'gemini-cli',
    displayName: 'Gemini CLI',
    vendorDocsUrl: 'https://github.com/google-gemini/gemini-cli',
    productIdentity: 'Google Gemini CLI Official Binary (ACP stdio)',
    minimumVersion: '0.68.0',
    executableCandidates: {
      win32: ['gemini.cmd', 'gemini.exe', 'gemini'],
      wsl: ['gemini'],
    },
    acpArgs: ['--acp', '--approval-mode', 'default'],
    envAllowlist: ['NO_BROWSER'],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // Gemini CLI default MCP tool timeout 10 min.
      mcpToolTimeoutMs: 600000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    cliArgs: { model: ['--model', '{model}'] },
    models: [
      {
        modelId: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        provider: 'Google',
        contextWindow: '1M',
        default: true,
      },
      {
        modelId: 'gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
        provider: 'Google',
        contextWindow: '1M',
        tag: 'fast',
      },
    ],
    customEndpoint: HARNESS_KEY_RECIPES['gemini-cli'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'opencode',
    displayName: 'OpenCode',
    vendorDocsUrl: 'https://opencode.ai/docs',
    productIdentity: 'OpenCode Official CLI (ACP stdio)',
    minimumVersion: '2.0.0',
    executableCandidates: {
      win32: ['opencode.exe', 'opencode'],
      wsl: ['opencode'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // OpenCode 2.3.2 ACP verified with https://opencode.ai/docs/providers/.
    customEndpoint: {
      styles: ['openai', 'openai-responses', 'anthropic'],
      configContent: { kind: 'opencode' },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'claude-code',
    displayName: 'Claude Code',
    vendorDocsUrl: 'https://github.com/agentclientprotocol/claude-agent-acp',
    productIdentity: 'Anthropic Claude Code Official ACP Agent (claude-agent-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['claude-agent-acp.cmd', 'claude-agent-acp.exe', 'claude-agent-acp'],
      wsl: ['claude-agent-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    // Recent Claude models stream empty thinking unless a client asks for the summary (verified: 0.119.2 source).
    defaultEnv: { CLAUDE_CODE_THINKING_DISPLAY: 'summarized' },
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // `claude-agent-acp` starts the ACP server and ignores CLI flags such as `--model`, so the
    // composer controls go through its ACP session config options (verified: 0.117.1 source).
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default' },
    },
    // Verified: Claude Code 2.1.323 + https://code.claude.com/docs/en/env-vars (2026-11-24).
    customEndpoint: {
      styles: ['anthropic'],
      env: {
        baseUrl: 'ANTHROPIC_BASE_URL',
        apiKey: 'ANTHROPIC_AUTH_TOKEN',
        model: 'ANTHROPIC_MODEL',
        clear: ['ANTHROPIC_API_KEY'],
      },
    },
    models: [
      {
        modelId: 'opus',
        displayName: 'Claude Opus',
        provider: 'Anthropic',
        contextWindow: '200K',
      },
      {
        modelId: 'sonnet',
        displayName: 'Claude Sonnet',
        provider: 'Anthropic',
        contextWindow: '200K',
        default: true,
      },
      {
        modelId: 'haiku',
        displayName: 'Claude Haiku',
        provider: 'Anthropic',
        contextWindow: '200K',
        tag: 'fast',
      },
    ],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'codex',
    displayName: 'OpenAI Codex',
    vendorDocsUrl: 'https://github.com/agentclientprotocol/codex-acp',
    productIdentity: 'OpenAI Codex Official ACP Agent (codex-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['codex-acp.cmd', 'codex-acp.exe', 'codex-acp'],
      wsl: ['codex-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // Codex default MCP tool timeout is 60 s: no blocking GenUI MCP tools (native questions arrive as form elicitations).
      mcpToolTimeoutMs: 60000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // `codex-acp` ignores vendor CLI flags (`--model`, `-c`) at ACP startup, so the composer
    // controls go through its ACP session config options (verified: 2.14.0 source).
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'reasoning_effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
      },
      // Its default, `agent`, lets a model answer the approvals instead of the user. `read-only` asks before an edit,
      // `workspace-write` before leaving the project or the network (verified: 2.14.0 and 2.18.0 source).
      readOnly: {
        configId: 'mode',
        value: 'read-only',
        levels: {
          always: 'read-only',
          ask: 'read-only',
          risky: 'workspace-write',
          full: 'workspace-write',
        },
      },
    },
    // The built-in `openai` provider reads OPENAI_API_KEY and its base URL is overridden by the
    // `openai_base_url` config key. codex-acp ignores `-c` at ACP startup and instead merges the
    // `CODEX_CONFIG` JSON into the session config (verified: 2.14.0 source), so the URL goes there.
    // The model goes through the `model` session config option above.
    // Codex only speaks the Responses API.
    customEndpoint: {
      styles: ['openai-responses'],
      env: { apiKey: 'OPENAI_API_KEY' },
      configJson: { env: 'CODEX_CONFIG', baseUrlKey: 'openai_base_url' },
    },
    models: [
      {
        modelId: 'gpt-5-codex',
        displayName: 'GPT-5 Codex',
        provider: 'OpenAI',
        contextWindow: '400K',
        default: true,
      },
      {
        modelId: 'gpt-5',
        displayName: 'GPT-5',
        provider: 'OpenAI',
        contextWindow: '400K',
      },
    ],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'pi',
    displayName: 'Pi Coding Agent',
    vendorDocsUrl: 'https://github.com/svkozak/pi-acp',
    productIdentity: 'Pi Coding Agent ACP Adapter (pi-acp)',
    // pi-acp has no `--version` handler (its bin always starts ACP); it reports its own package
    // version as `agentInfo.version` on `initialize` (verified: 0.0.36 source).
    minimumVersion: '0.0.36',
    versionProbe: 'acpInitialize',
    executableCandidates: {
      win32: ['pi-acp.cmd', 'pi-acp.exe', 'pi-acp'],
      wsl: ['pi-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // pi-acp accepts session mcpServers but ignores them: no GenUI MCP tools.
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    customEndpoint: HARNESS_KEY_RECIPES.pi,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'oh-my-pi',
    displayName: 'oh-my-pi',
    vendorDocsUrl: 'https://github.com/can1357/oh-my-pi',
    productIdentity: 'oh-my-pi Official CLI (ACP stdio)',
    minimumVersion: '19.7.0',
    executableCandidates: {
      win32: ['omp.cmd', 'omp.exe', 'omp'],
      wsl: ['omp'],
    },
    // omp approves its own tools by default. Since 19.7.0 every approval reaches an ACP client.
    acpArgs: ['acp', '--approval-mode', 'always-ask'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Without it a `pty` command opens a screen that ACP can't draw (stablyai/orca).
    defaultEnv: { PI_NO_PTY: '1' },
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'thinking',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
    },
    customEndpoint: HARNESS_KEY_RECIPES['oh-my-pi'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'hermes',
    displayName: 'Nous Hermes Agent',
    vendorDocsUrl: 'https://hermes-agent.nousresearch.com',
    productIdentity: 'Nous Hermes Agent Official CLI (ACP stdio)',
    // 0.23.0 made ACP work again (stablyai/orca).
    minimumVersion: '0.23.0',
    executableCandidates: {
      win32: ['hermes.exe', 'hermes'],
      wsl: ['hermes'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: true,
      // Hermes MCP tool timeout 300 s: no blocking GenUI MCP tools.
      mcpToolTimeoutMs: 300000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    customEndpoint: HARNESS_KEY_RECIPES.hermes,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'antigravity',
    displayName: 'Google Antigravity',
    vendorDocsUrl: 'https://antigravity.google',
    productIdentity: 'Google Antigravity Official Binary',
    minimumVersion: '1.0.0',
    executableCandidates: {
      win32: ['agy.cmd', 'agy.exe', 'antigravity'],
      wsl: ['agy', 'antigravity'],
    },
    acpArgs: ['acp'],
    headlessPromptArgs: ['-p', '{prompt}'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'command-code',
    displayName: 'CommandCode',
    vendorDocsUrl: 'https://commandcode.ai/docs/acp',
    productIdentity: 'CommandCode Official CLI (ACP stdio)',
    // ACP came in 1.74.0; Orca needs 1.93.0 (stablyai/orca#64433).
    minimumVersion: '1.93.0',
    executableCandidates: {
      win32: ['command-code.cmd', 'command-code.exe', 'command-code'],
      wsl: ['command-code'],
    },
    acpArgs: ['acp', '--no-auto-update'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // From its docs and package. A chat starts in the mode of the user's own settings, which may never ask.
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default', sessionMode: true },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'cursor-agent',
    displayName: 'Cursor Agent',
    vendorDocsUrl: 'https://docs.cursor.com/cli',
    productIdentity: 'Cursor Agent Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['cursor-agent.cmd', 'cursor-agent.exe', 'agent.exe'],
      wsl: ['cursor-agent', 'agent'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'copilot-cli',
    displayName: 'GitHub Copilot CLI',
    vendorDocsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    productIdentity: 'GitHub Copilot Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['copilot.exe', 'copilot.cmd', 'copilot'],
      wsl: ['copilot'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Verified with 1.0.129: the `model` option is there only when the account's plan offers a choice.
    sessionConfig: {
      model: 'model',
      readOnly: {
        configId: 'mode',
        value: 'https://agentclientprotocol.com/protocol/session-modes#plan',
        normalValue: 'https://agentclientprotocol.com/protocol/session-modes#agent',
      },
    },
    customEndpoint: HARNESS_KEY_RECIPES['copilot-cli'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'grok-build',
    displayName: 'xAI Grok Build',
    vendorDocsUrl: 'https://docs.x.ai',
    productIdentity: 'xAI Grok Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['grok.exe', 'grok'],
      wsl: ['grok'],
    },
    // The user's config may approve everything, and a shared leader process keeps its own mode; both flags win over that.
    acpArgs: ['--permission-mode', 'default', 'agent', '--no-leader', 'stdio'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // Grok Build MCP tool timeout 60 s: no blocking GenUI MCP tools.
      mcpToolTimeoutMs: 60000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Signs in with the login `grok login` saved; grok opens no session before that.
    savedLoginMethod: 'cached_token',
    customEndpoint: HARNESS_KEY_RECIPES['grok-build'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kimi-code',
    displayName: 'Kimi Code',
    vendorDocsUrl: 'https://kimi.moonshot.cn/docs',
    productIdentity: 'Kimi Code Official CLI',
    minimumVersion: '2.5.0',
    executableCandidates: {
      win32: ['kimi.exe', 'kimi'],
      wsl: ['kimi'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    defaultEnv: { KIMI_CODE_NO_AUTO_UPDATE: '1' },
    // `auto` and `yolo` run tools without asking, and the user's own default applies until a mode is set.
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'thinking',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default' },
    },
    customEndpoint: HARNESS_KEY_RECIPES['kimi-code'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'qwen-code',
    displayName: 'Qwen Code',
    vendorDocsUrl: 'https://github.com/QwenLM/qwen-code',
    productIdentity: 'Qwen Code Official CLI',
    minimumVersion: '0.16.0',
    executableCandidates: {
      win32: ['qwen.cmd', 'qwen.exe', 'qwen'],
      wsl: ['qwen'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // Qwen Code MCP tool timeout 10 min (unverified; Gemini CLI lineage).
      mcpToolTimeoutMs: 600000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // A new session may start in Qwen's `auto` mode, which approves its own tools, so the mode is always set.
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'reasoning_effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default' },
    },
    customEndpoint: HARNESS_KEY_RECIPES['qwen-code'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'goose',
    displayName: 'Goose',
    vendorDocsUrl: 'https://block.github.io/goose',
    productIdentity: 'Block Goose Official CLI',
    minimumVersion: '1.42.0',
    executableCandidates: {
      win32: ['goose.exe', 'goose'],
      wsl: ['goose'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
      // Goose default MCP tool timeout is 300 s: no blocking GenUI MCP tools (elicitations still work).
      mcpToolTimeoutMs: 300000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Goose starts in `auto`, which runs every tool without asking. Versions before 1.42 don't take a mode over ACP.
    sessionConfig: {
      readOnly: { configId: 'mode', value: 'approve', normalValue: 'approve' },
    },
    customEndpoint: HARNESS_KEY_RECIPES.goose,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'aider',
    displayName: 'Aider',
    vendorDocsUrl: 'https://aider.chat/docs',
    productIdentity: 'Aider Official CLI (ACP stdio)',
    minimumVersion: '0.80.0',
    executableCandidates: {
      win32: ['aider.exe', 'aider'],
      wsl: ['aider'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: true,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  // ACP registry roster additions (launch commands from https://agentclientprotocol.com/registry
  // and each vendor's docs, 2026-12-06). All start route_undocumented with conservative capability
  // flags until probed; no per-harness code is needed for standard `elicitation/create`.
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'codebuddy-code',
    displayName: 'CodeBuddy Code',
    vendorDocsUrl: 'https://www.codebuddy.cn/cli/',
    productIdentity: 'Tencent CodeBuddy Code Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy'],
      wsl: ['codebuddy'],
    },
    // npm `@tencent-ai/codebuddy-code` (bins `codebuddy`, `cbc`); ACP registry: `--acp`.
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Verified with 2.185.0.
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'thought_level',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default' },
    },
    customEndpoint: HARNESS_KEY_RECIPES['codebuddy-code'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'factory-droid',
    displayName: 'Factory Droid',
    vendorDocsUrl: 'https://docs.factory.ai/droid-cli/cli-reference',
    productIdentity: 'Factory Droid Official CLI (ACP stdio)',
    minimumVersion: '0.236.0',
    executableCandidates: {
      win32: ['droid.cmd', 'droid.exe', 'droid'],
      wsl: ['droid'],
    },
    // Factory docs (https://docs.factory.com/ide-integrations): `droid exec --output-format acp`.
    acpArgs: ['exec', '--output-format', 'acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // TODO(verify): Droid MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    defaultEnv: {
      DROID_DISABLE_AUTO_UPDATE: 'true',
      FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false',
    },
    // Droid starts on Auto (Medium), which edits files and runs commands without asking; `normal` asks.
    sessionConfig: {
      model: 'model',
      readOnly: { configId: 'mode', value: 'normal', normalValue: 'normal' },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'mistral-vibe',
    displayName: 'Mistral Vibe',
    vendorDocsUrl: 'https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides',
    productIdentity: 'Mistral Vibe Official ACP Binary (vibe-acp)',
    // 3.1.4 made the approval policies the ACP modes.
    minimumVersion: '3.1.4',
    executableCandidates: {
      win32: ['vibe-acp.exe', 'vibe-acp'],
      wsl: ['vibe-acp'],
    },
    // `vibe-acp` (installed next to `vibe` by `uv tool install mistral-vibe`) speaks ACP with no args.
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // TODO(verify): Vibe MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'thinking',
        values: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'ask', normalValue: 'ask' },
    },
    customEndpoint: HARNESS_KEY_RECIPES['mistral-vibe'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kilo',
    displayName: 'Kilo',
    vendorDocsUrl: 'https://kilo.ai/docs/code-with-ai/platforms/cli-reference',
    productIdentity: 'Kilo Code Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['kilo.cmd', 'kilo.exe', 'kilo'],
      wsl: ['kilo'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Kilo edits files without asking unless told to, and its question tool has no answer over ACP.
    approvalEnv: { KILO_PERMISSION: '{"edit":"ask","bash":"ask"}' },
    defaultEnv: { KILO_ENABLE_QUESTION_TOOL: 'false' },
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'code' },
    },
    customEndpoint: HARNESS_KEY_RECIPES.kilo,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'cline',
    displayName: 'Cline',
    vendorDocsUrl: 'https://docs.cline.bot/usage/acp',
    productIdentity: 'Cline Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['cline.cmd', 'cline.exe', 'cline'],
      wsl: ['cline'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Verified with 3.0.77 up to the prompt; `auto_approve` stays off, so tools ask first.
    sessionConfig: {
      model: 'model',
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'act' },
    },
    customEndpoint: HARNESS_KEY_RECIPES.cline,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kiro-cli',
    displayName: 'Kiro CLI',
    vendorDocsUrl: 'https://kiro.dev/docs/cli/acp/',
    productIdentity: 'Kiro CLI Official Binary (ACP stdio)',
    minimumVersion: '3.1.0',
    executableCandidates: {
      win32: ['kiro-cli.exe', 'kiro-cli'],
      wsl: ['kiro-cli'],
    },
    // The older engine speaks another protocol; `cli` uses the login `kiro-cli login` saved (stablyai/orca).
    acpArgs: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      // The v3 engine starts on autopilot, which changes files without asking. Without it, Kiro only offers the
      // changes for review after the turn (kiro.dev/docs/permissions, "Supervised"; robert-mcdermott/kiro-acp-gateway
      // saw the same in 3.8.1). So it starts only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'amp',
    displayName: 'Amp',
    vendorDocsUrl: 'https://github.com/tao12345666333/amp-acp',
    productIdentity: 'Amp via amp-acp adapter (ACP stdio)',
    minimumVersion: '0.12.0',
    // It has no `--version`: every start is an ACP start.
    versionProbe: 'acpInitialize',
    executableCandidates: {
      win32: ['amp-acp.cmd', 'amp-acp.exe', 'amp-acp'],
      wsl: ['amp-acp'],
    },
    // Amp has no native ACP; the `amp-acp` adapter (ACP registry) drives the signed-in Amp CLI and
    // takes no args.
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      // Amp runs every tool without asking and the adapter never sends a permission request, so the engine
      // starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    sessionConfig: { model: 'model' },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'qoder',
    displayName: 'Qoder CLI',
    vendorDocsUrl: 'https://qoder.com/cli',
    productIdentity: 'Qoder Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['qodercli.cmd', 'qodercli.exe', 'qodercli'],
      wsl: ['qodercli'],
    },
    // The user's own settings may skip the questions, so the mode is always named.
    acpArgs: ['--acp', '--permission-mode', 'default'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // TODO(verify): Qoder session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'devin',
    displayName: 'Devin',
    vendorDocsUrl: 'https://docs.devin.ai/cli/reference/commands',
    productIdentity: 'Cognition Devin Official CLI (ACP stdio)',
    minimumVersion: '3000.14.30821',
    executableCandidates: {
      win32: ['devin.exe', 'devin'],
      wsl: ['devin'],
    },
    // A Devin daemon would keep the environment of the chat that started it (stablyai/orca).
    acpArgs: ['acp', '--process-model', 'in-process'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
      // Devin ignores the session MCP servers (stablyai/orca).
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Devin's strictest mode, `ask`, answers questions and changes nothing. `accept-edits` edits files by itself and
    // asks before commands.
    sessionConfig: {
      readOnly: {
        configId: 'mode',
        value: 'ask',
        levels: {
          always: 'ask',
          ask: 'ask',
          risky: 'accept-edits',
          full: 'accept-edits',
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'auggie',
    displayName: 'Augment Auggie',
    vendorDocsUrl: 'https://docs.augmentcode.com/cli/overview',
    productIdentity: 'Augment Auggie Official CLI (ACP stdio)',
    minimumVersion: '1.2.0',
    executableCandidates: {
      win32: ['auggie.cmd', 'auggie'],
      wsl: ['auggie'],
    },
    // Auggie asks for nothing by itself. These rules only add to the user's own: the strictest one wins
    // (https://docs.augmentcode.com/cli/permissions).
    acpArgs: [
      '--acp',
      '--permission',
      'bash:ask-user',
      '--permission',
      'edit:ask-user',
      '--permission',
      'write:ask-user',
    ],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
      // Auggie's ACP server ignores session/new mcpServers (1.2.2, per stablyai/orca's Auggie launch
      // spec): no GenUI MCP tools. TODO(verify) against a current Auggie build.
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    defaultEnv: { AUGMENT_DISABLE_AUTO_UPDATE: '1' },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'junie',
    displayName: 'JetBrains Junie',
    vendorDocsUrl: 'https://junie.jetbrains.com/docs/junie-cli-acp.html',
    productIdentity: 'JetBrains Junie Official CLI (ACP stdio)',
    // The version whose ACP answers the ACP registry recorded.
    minimumVersion: '26.12.2',
    executableCandidates: {
      win32: ['junie.cmd', 'junie.exe', 'junie'],
      wsl: ['junie'],
    },
    acpArgs: ['--acp=true', '--skip-update-check'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      // It asks before commands, MCP tools and files outside the project, but its docs name no question for edits inside
      // the project, so the engine starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // From JetBrains' own Hermes plugin (JetBrains/junie, hermes-plugin).
    sessionConfig: { model: 'model' },
    customEndpoint: HARNESS_KEY_RECIPES.junie,
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'blackbox',
    displayName: 'Blackbox CLI',
    vendorDocsUrl: 'https://docs.blackbox.ai/features/blackbox-cli/acp-integration',
    productIdentity: 'BLACKBOX AI Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      // TODO(verify): Windows executable name from the PowerShell installer (`blackbox.exe` assumed).
      win32: ['blackbox.exe', 'blackbox.cmd', 'blackbox'],
      wsl: ['blackbox'],
    },
    acpArgs: ['--experimental-acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Blackbox session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'deepseek-harness',
    displayName: 'DeepSeek Harness',
    vendorDocsUrl: 'https://github.com/deepseek-ai/deepseek-harness',
    productIdentity: 'DeepSeek Harness Official CLI (dsh, ACP stdio)',
    minimumVersion: '0.2.0',
    executableCandidates: {
      win32: ['dsh.cmd', 'dsh.exe', 'dsh'],
      wsl: ['dsh'],
    },
    // npm `@deepseek-ai/dsh` (pre-release 0.2.x): `dsh --profile acp` serves the shipped ACP profile.
    acpArgs: ['--profile', 'acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
      // dsh-acp documents MCP server attachment; it has no elicitation (no native question path).
      // TODO(verify): dsh MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Its default writes in the project without asking. From `read-only` it asks for every wider step.
    approvalEnv: { DSH_PERMISSION_MODE: 'read-only' },
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'reasoning_effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
    },
    customEndpoint: HARNESS_KEY_RECIPES['deepseek-harness'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'mimo-code',
    displayName: 'MiMo Code',
    vendorDocsUrl: 'https://mimo.xiaomi.com/mimocode/start',
    productIdentity: 'Xiaomi MiMo Code Official CLI (ACP stdio)',
    // The version its source was read at; it is an OpenCode fork.
    minimumVersion: '0.1.18',
    executableCandidates: {
      win32: ['mimo.exe', 'mimo.cmd', 'mimo'],
      wsl: ['mimo'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Like Kilo, it edits files without asking unless told to, and its question tool has no answer over ACP.
    approvalEnv: { MIMOCODE_PERMISSION: '{"edit":"ask","bash":"ask"}' },
    defaultEnv: { MIMOCODE_ENABLE_QUESTION_TOOL: 'false', MIMOCODE_DISABLE_AUTOUPDATE: 'true' },
    // No effort option: a model's variant is part of its id.
    sessionConfig: {
      model: 'model',
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'build' },
    },
    customEndpoint: HARNESS_KEY_RECIPES['mimo-code'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'perch',
    displayName: 'Perch AI',
    vendorDocsUrl: 'https://www.perchai.app/docs/using-perch/cli',
    productIdentity: 'Perch AI Official CLI (ACP stdio)',
    // First version that answers `--version` (its README).
    minimumVersion: '2.4.133',
    executableCandidates: {
      win32: ['perch.cmd', 'perch.exe', 'perch'],
      wsl: ['perch'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
      // Its documentation only names its own `mcp.json` files.
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    defaultEnv: { PERCH_NO_UPDATE_NOTIFIER: '1' },
    // A chat starts in the mode the user last chose in `perch`, which may run everything. `default` asks before every
    // write and command (https://www.perchai.app/docs/using-perch/cli).
    sessionConfig: {
      readOnly: { configId: 'mode', value: 'plan', normalValue: 'default', sessionMode: true },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'fx',
    displayName: 'fx',
    vendorDocsUrl: 'https://fx.sh/docs/using-fx/acp',
    productIdentity: 'Vercel Labs fx (ACP stdio)',
    minimumVersion: '0.0.20',
    executableCandidates: {
      // macOS and Linux only.
      win32: [],
      wsl: ['fx'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    approvalEnv: { FX_PERMISSION_MODE: 'ask' },
    // It has reported `ask` while running on the mode of the user's own settings, so the mode is always written.
    sessionConfig: {
      model: 'model',
      readOnly: { configId: 'mode', value: 'ask', normalValue: 'ask' },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'muse-code',
    displayName: 'Muse Code',
    vendorDocsUrl: 'https://dev.meta.ai/docs/muse-code',
    productIdentity: 'Meta Muse Code Official CLI (ACP stdio)',
    // ACP registry ships 1.5.x with `muse acp` + `MUSE_EXPERIMENTAL_ACP=on`.
    minimumVersion: '1.5.0',
    executableCandidates: {
      win32: ['muse.exe', 'muse.cmd', 'muse'],
      wsl: ['muse'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    // Required by the official ACP registry entry to enable `muse acp`.
    defaultEnv: { MUSE_EXPERIMENTAL_ACP: 'on' },
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      // Edits inside the project pass without a question in every approval mode
      // (https://dev.meta.ai/docs/muse-code/permissions), so the engine starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    models: [
      {
        modelId: 'muse-spark-1.3',
        displayName: 'Muse Spark 1.3',
        provider: 'Meta',
        contextWindow: '1M',
        default: true,
      },
      {
        modelId: 'muse-wonder-1.0',
        displayName: 'Muse Wonder 1.0',
        provider: 'Meta',
        contextWindow: '1M',
      },
      {
        modelId: 'muse-ember-1.1',
        displayName: 'Muse Ember 1.1',
        provider: 'Meta',
        contextWindow: '1M',
        tag: 'fast',
      },
    ],
    customEndpoint: HARNESS_KEY_RECIPES['muse-code'],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'autohand',
    displayName: 'Autohand Code',
    vendorDocsUrl: 'https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md',
    productIdentity: 'Autohand Code Official CLI (ACP stdio)',
    minimumVersion: '0.9.0',
    executableCandidates: {
      win32: ['autohand.cmd', 'autohand.exe', 'autohand'],
      wsl: ['autohand'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // A chat starts in the mode of the user's own settings, which may run everything. `default` asks.
    sessionConfig: {
      readOnly: { configId: 'mode', value: 'default', normalValue: 'default', sessionMode: true },
    },
    // Checked against 0.9.x with a stand-in API. Other vendors' keys only work from its own config file.
    customEndpoint: {
      styles: [],
      providers: {
        autohand: {
          env: {
            AUTOHAND_PROVIDER: 'autohandai',
            AUTOHAND_AI_API_KEY: '{apiKey}',
            AUTOHAND_AI_BASE_URL: '{apiUrl}',
            AUTOHAND_AI_PLAN: 'cloud',
          },
          // It ignores `--model` over ACP.
          modelOption: { configId: 'model', value: '{model}' },
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'crow-cli',
    displayName: 'Crow CLI',
    vendorDocsUrl: 'https://crow-ai.dev',
    productIdentity: 'Crow CLI Official ACP Agent (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['crow-cli.cmd', 'crow-cli.exe', 'crow-cli'],
      wsl: ['crow-cli'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      // Its agent never sends a permission request, so the engine starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Checked with a stand-in API. It reads providers only from the config folder; JSON is valid YAML.
    customEndpoint: {
      styles: ['openai'],
      byStyle: {
        openai: {
          env: { USAGII_ENDPOINT_API_KEY: '{apiKey}' },
          file: {
            name: 'config.yaml',
            // One database for every model, so a chat goes on after a switch.
            content: `{"db_uri":{database},"providers":{"usagii":{"base_url":{apiUrl},"api_key":"\${USAGII_ENDPOINT_API_KEY}"}},"models":{{model}:{"provider":"usagii","model":{model}}}}`,
          },
          args: ['--config-dir', '{folder}', '--model', '{model}'],
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'glm-acp-agent',
    displayName: 'GLM Agent',
    vendorDocsUrl: 'https://github.com/natchster/glm-acp-agent',
    productIdentity: 'Z.AI / Zhipu GLM ACP Agent (glm-acp-agent)',
    minimumVersion: '1.0.0',
    versionProbe: 'acpInitialize',
    executableCandidates: {
      win32: ['glm-acp-agent.cmd', 'glm-acp-agent.exe', 'glm-acp-agent'],
      wsl: ['glm-acp-agent'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // A loaded session keeps its last mode, which may run everything. `default` asks before edits and commands.
    sessionConfig: {
      readOnly: { configId: 'mode', value: 'default', normalValue: 'default', sessionMode: true },
    },
    // Checked with a stand-in API. Z.ai has one address for pay as you go and one for the Coding Plan.
    customEndpoint: {
      styles: [],
      providers: { zai: GLM_RECIPE, 'zai-coding': GLM_RECIPE },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'minimax-code',
    displayName: 'MiniMax Code',
    vendorDocsUrl: 'https://agent.minimax.io',
    productIdentity: 'MiniMax Code Official ACP Agent (@minimax-ai/code-acp)',
    minimumVersion: '0.9.0',
    versionProbe: 'acpInitialize',
    executableCandidates: {
      win32: ['code-acp.cmd', 'code-acp.exe', 'code-acp', 'mcode.exe', 'mcode'],
      wsl: ['code-acp', 'mcode'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: true,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // It starts in `auto`, which decides by itself what needs a question.
    sessionConfig: {
      readOnly: { configId: 'permissionMode', value: 'default', normalValue: 'default' },
    },
    // Checked against the real API with a wrong key. It also saves the key in its own config.
    customEndpoint: {
      styles: [],
      providers: {
        minimax: {
          env: { MCODE_PROVIDER_API_KEY: '{apiKey}' },
          loginMethod: 'minimax-code-api-key-global',
          modelOption: { configId: 'model', value: 'minimax/{model}' },
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'gitlab-duo',
    displayName: 'GitLab Duo',
    vendorDocsUrl:
      'https://docs.gitlab.com/user/gitlab_duo_cli/use/#use-the-gitlab-duo-cli-in-an-acp-client',
    productIdentity: 'GitLab Duo Official CLI (ACP stdio)',
    minimumVersion: '10.0.0',
    executableCandidates: {
      win32: ['duo.cmd', 'duo.exe', 'duo'],
      wsl: ['duo'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // GitLab checks the token itself; Duo picks the model.
    customEndpoint: {
      styles: [],
      providers: {
        gitlab: {
          env: {
            GITLAB_TOKEN: '{apiKey}',
            GITLAB_BASE_URL: '{baseUrl}',
            GITLAB_URL: '{baseUrl}',
          },
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'bob',
    displayName: 'IBM Bob',
    vendorDocsUrl: 'https://bob.ibm.com',
    productIdentity: 'IBM Bob Official CLI (ACP stdio)',
    minimumVersion: '2.0.0',
    executableCandidates: {
      win32: ['bob.cmd', 'bob.exe', 'bob'],
      wsl: ['bob'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Documented in its README. The first message asks to accept IBM's license, as a form in the chat.
    customEndpoint: { styles: [], providers: { bob: { env: { BOB_API_KEY: '{apiKey}' } } } },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'deepagents',
    displayName: 'DeepAgents',
    vendorDocsUrl: 'https://docs.langchain.com/oss/javascript/deepagents/overview',
    productIdentity: 'LangChain DeepAgents Official ACP Agent (deepagents-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['deepagents-acp.cmd', 'deepagents-acp.exe', 'deepagents-acp'],
      wsl: ['deepagents-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      // It asks only for tools named in `interruptOn`, which its command line never sets, so the engine starts it only in
      // a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Checked with a stand-in API. OpenAI models go to `/responses`, which other OpenAI-style servers rarely have.
    customEndpoint: {
      styles: ['anthropic'],
      byStyle: {
        anthropic: {
          env: { ANTHROPIC_API_KEY: '{apiKey}', ANTHROPIC_BASE_URL: '{baseUrl}' },
          args: ['--model', 'anthropic:{model}'],
        },
      },
      providers: {
        openai: { env: { OPENAI_API_KEY: '{apiKey}' }, args: ['--model', 'openai:{model}'] },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'poolside',
    displayName: 'Poolside',
    vendorDocsUrl: 'https://poolside.ai',
    productIdentity: 'Poolside Official CLI (ACP stdio)',
    minimumVersion: '1.0.0',
    executableCandidates: {
      win32: ['pool.cmd', 'pool.exe', 'pool'],
      wsl: ['pool'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      // It asks by default, but the user's or project's settings.yaml can change that, and its option id is not
      // documented, so the engine starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Checked with a stand-in API, including Poolside's own provider, which speaks the OpenAI style.
    customEndpoint: {
      styles: ['openai'],
      byStyle: {
        openai: {
          env: {
            POOLSIDE_API_KEY: '{apiKey}',
            POOLSIDE_STANDALONE_BASE_URL: '{apiUrl}',
            POOLSIDE_STANDALONE_MODEL: '{model}',
          },
        },
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'vtcode',
    displayName: 'VT Code',
    vendorDocsUrl: 'https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md',
    productIdentity: 'VT Code Official CLI (ACP stdio)',
    minimumVersion: '0.90.0',
    executableCandidates: {
      win32: ['vtcode.cmd', 'vtcode.exe', 'vtcode'],
      wsl: ['vtcode'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    // Required by the official ACP registry entry to enable `vtcode acp`.
    defaultEnv: { VT_ACP_ENABLED: '1', VT_ACP_ZED_ENABLED: '1' },
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      // Over ACP it trusts the workspace fully by default, and keeps a trust saved earlier, so the engine starts it only
      // in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Checked with a stand-in API per provider. Over ACP it refuses xAI, Mistral and Meta ("Unknown provider").
    customEndpoint: {
      styles: [],
      providers: {
        openai: vtcodeRecipe('openai', { OPENAI_API_KEY: '{apiKey}' }),
        anthropic: vtcodeRecipe('anthropic', { ANTHROPIC_API_KEY: '{apiKey}' }),
        google: vtcodeRecipe('gemini', { GEMINI_API_KEY: '{apiKey}' }),
        openrouter: vtcodeRecipe('openrouter', { OPENROUTER_API_KEY: '{apiKey}' }),
        deepseek: vtcodeRecipe('deepseek', { DEEPSEEK_API_KEY: '{apiKey}' }),
        minimax: vtcodeRecipe('minimax', { MINIMAX_API_KEY: '{apiKey}' }),
        zai: vtcodeRecipe('zai', { ZAI_API_KEY: '{apiKey}', ZAI_BASE_URL: '{apiUrl}' }),
        'zai-coding': vtcodeRecipe('zai', { ZAI_API_KEY: '{apiKey}', ZAI_BASE_URL: '{apiUrl}' }),
        ollama: vtcodeRecipe('ollama', { OLLAMA_BASE_URL: '{baseUrl}' }),
        lmstudio: vtcodeRecipe('lmstudio', { LMSTUDIO_BASE_URL: '{apiUrl}' }),
      },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'stakpak',
    displayName: 'Stakpak',
    vendorDocsUrl: 'https://stakpak.dev',
    productIdentity: 'Stakpak Official CLI (ACP stdio)',
    minimumVersion: '0.3.0',
    executableCandidates: {
      win32: ['stakpak.cmd', 'stakpak.exe', 'stakpak'],
      wsl: ['stakpak'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      // It runs the tools on a built-in list without asking, so the engine starts it only in a chat with full access.
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // Checked with a stand-in API. Over ACP it takes the model only from its config file, and finds the vendor by the
    // model's name: OpenAI models work when their name contains "gpt".
    customEndpoint: {
      styles: [],
      providers: {
        stakpak: { env: { STAKPAK_API_KEY: '{apiKey}' } },
        anthropic: stakpakRecipe('anthropic', { ANTHROPIC_API_KEY: '{apiKey}' }),
        openai: stakpakRecipe('openai', { OPENAI_API_KEY: '{apiKey}' }),
      },
    },
  }),
];
