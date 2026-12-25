import { z } from 'zod';

/**
 * @primitive WorkspaceProfilesProtocol
 * @invariants
 * - Profile IDs strictly match `^[a-zA-Z0-9_-]{1,64}$` and reject Windows reserved device names (`CON`, `NUL`, `COM1`..`LPT9`, etc.) so they are safe as directory names on Windows and POSIX.
 * - Enforces the Hard Non-Shareable Invariant at both the TypeScript type level and Zod runtime level: `cli_login`, `api_key`, `mcp_secret`, `webview2_cookies`, and `usage_event` can NEVER be assigned `scope: 'global'`.
 * - Wire frames (`profile:*`, `setting:set`, `project:setScope`, `thread:setScope`, `provider:fetchModels`, `profile:launchCliLogin`) are `z.strictObject` envelopes that NEVER carry raw secret values (`R4`).
 * - Pure shared Zod module with zero engine/UI imports.
 * @consumers `ProfileManager`, `GlobalStore`, `EventStoreRouter`, `EnginePipeServer`, `src-tauri/src/protocol.rs`, `packages/engine/test/profiles.test.ts`
 */

const PROTOCOL_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);

export const DEFAULT_PROFILE_ID = 'default' as const;

export const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const WINDOWS_RESERVED_PROFILE_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export function isValidProfileId(value: string): boolean {
  if (!PROFILE_ID_RE.test(value)) return false;
  return !WINDOWS_RESERVED_PROFILE_NAMES.has(value.toUpperCase());
}

export const profileIdSchema = z
  .string()
  .regex(PROFILE_ID_RE, 'Profile ID must match ^[a-zA-Z0-9_-]{1,64}$')
  .refine((v) => !WINDOWS_RESERVED_PROFILE_NAMES.has(v.toUpperCase()), {
    message: 'Profile ID cannot be a reserved OS device name',
  });
export type ProfileId = z.infer<typeof profileIdSchema>;

export const ResourceScopeSchema = z.enum(['profile', 'global']);
export type ResourceScope = z.infer<typeof ResourceScopeSchema>;

/** Resources that are strictly profile-isolated and may NEVER be assigned `scope: 'global'`. */
export const NON_SHAREABLE_RESOURCE_KINDS = [
  'cli_login',
  'api_key',
  'mcp_secret',
  'webview2_cookies',
  'usage_event',
] as const;

export const NonShareableResourceKindSchema = z.enum(NON_SHAREABLE_RESOURCE_KINDS);
export type NonShareableResourceKind = z.infer<typeof NonShareableResourceKindSchema>;

/** Strict scope schema for non-shareable resources: rejects `'global'` at compile time and runtime. */
export const ProfileOnlyScopeSchema = z.literal('profile');
export type ProfileOnlyScope = z.infer<typeof ProfileOnlyScopeSchema>;

export const NonShareableResourceGuardSchema = z.strictObject({
  kind: NonShareableResourceKindSchema,
  scope: ProfileOnlyScopeSchema,
  profileId: profileIdSchema,
});
export type NonShareableResourceGuard = z.infer<typeof NonShareableResourceGuardSchema>;

/**
 * Runtime guard enforcing the Hard Non-Shareable Invariant: credentials, CLI logins, WebView2
 * cookies, and usage ledgers can never be stored with `scope: 'global'`.
 */
export function assertProfileOnlyScope(
  kind: NonShareableResourceKind,
  scope: string,
): asserts scope is 'profile' {
  if (scope !== 'profile') {
    throw new Error(
      `Non-shareable resource "${kind}" cannot be assigned scope "${scope}"; only "profile" is permitted.`,
    );
  }
}

/** A picture made small by the window. Only these types: an SVG could hold more than a picture. */
export const profileImageSchema = z
  .string()
  .max(100_000)
  .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/);

export const ProfileSchema = z.strictObject({
  id: profileIdSchema,
  name: z.string().trim().min(1).max(64),
  icon: z.string().min(1).max(64).default('user'),
  color: z.string().min(1).max(32).default('honey'),
  /** Shown instead of the icon and color, which are kept for when it is removed. */
  image: profileImageSchema.optional(),
  isDefault: z.boolean().default(false),
  createdAt: z.int().nonnegative(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const SettingSourceSchema = z.enum(['default', 'global', 'profile']);
export type SettingSource = z.infer<typeof SettingSourceSchema>;

export interface ResolvedSetting<T> {
  readonly value: T;
  readonly source: SettingSource;
}

export function createResolvedSettingSchema<T extends z.ZodType>(valueSchema: T) {
  return z.strictObject({
    value: valueSchema,
    source: SettingSourceSchema,
  });
}

export const ResolvedSettingSchema = createResolvedSettingSchema(z.unknown());

/** Global & profile-overridable setting value: bounded JSON-safe scalar/array/record (no secrets). */
export const settingValueSchema = z.union([
  z.string().max(4096),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(512), z.number().finite(), z.boolean()])).max(128),
  z.record(
    z.string().min(1).max(128),
    z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()]),
  ),
]);
export type SettingValue = z.infer<typeof settingValueSchema>;

export const ProviderGridEntrySchema = z.strictObject({
  providerId: z.string().min(1).max(64),
  label: z.string().min(1).max(128),
  apiStyle: z.enum(['openai', 'anthropic', 'google', 'custom']),
  baseUrl: z.string().min(1).max(512).optional(),
  modelsEndpoint: z.string().min(1).max(512).optional(),
  models: z.array(z.string().min(1).max(200)).max(512),
  enabledHarnesses: z.record(z.string().min(1).max(64), z.boolean()),
  hasApiKey: z.boolean(),
  envVarRef: z
    .string()
    .regex(/^\$[A-Z][A-Z0-9_]{0,63}$/)
    .optional(),
  scope: ResourceScopeSchema,
});
export type ProviderGridEntry = z.infer<typeof ProviderGridEntrySchema>;

export const ProfileCliAuthStatusSchema = z.strictObject({
  profileId: profileIdSchema,
  harnessId: z.string().min(1).max(64),
  status: z.enum(['signed_in', 'signed_out', 'unknown', 'not_installed']),
  accountHint: z.string().max(128).optional(),
  checkedAt: z.int().nonnegative(),
});
export type ProfileCliAuthStatus = z.infer<typeof ProfileCliAuthStatusSchema>;

export const ProfileSwitchedAgentEventSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('profile_switched'),
  previousProfileId: profileIdSchema,
  activeProfileId: profileIdSchema,
  switchedAt: z.int().nonnegative(),
  visibleProjectCount: z.int().nonnegative(),
  visibleThreadCount: z.int().nonnegative(),
});
export type ProfileSwitchedAgentEvent = z.infer<typeof ProfileSwitchedAgentEventSchema>;

export const ProfileHandoffAgentEventSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('profile_handoff'),
  threadId: z.string().min(1).max(128),
  turnId: z.string().min(1).max(128),
  fromProfileId: profileIdSchema,
  toProfileId: profileIdSchema,
  toProfileName: z.string().min(1).max(64),
  mode: z.literal('lean-snapshot-replay'),
  label: z.string().min(1).max(256),
});
export type ProfileHandoffAgentEvent = z.infer<typeof ProfileHandoffAgentEventSchema>;

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

export const profilesMessageSchema = z.discriminatedUnion('type', [
  envelope('profile:list', z.strictObject({})),
  envelope(
    'profile:list.result',
    z.strictObject({
      activeProfileId: profileIdSchema,
      profiles: z.array(ProfileSchema).max(64),
    }),
  ),
  envelope(
    'profile:create',
    z.strictObject({
      id: profileIdSchema.optional(),
      name: z.string().trim().min(1).max(64),
      icon: z.string().min(1).max(64).optional(),
      color: z.string().min(1).max(32).optional(),
    }),
  ),
  envelope(
    'profile:create.result',
    z.strictObject({
      profile: ProfileSchema,
    }),
  ),
  envelope(
    'profile:switch',
    z.strictObject({
      profileId: profileIdSchema,
    }),
  ),
  envelope(
    'profile:switched',
    z.strictObject({
      previousProfileId: profileIdSchema,
      activeProfileId: profileIdSchema,
      profile: ProfileSchema,
      settings: z.record(
        z.string().min(1).max(128),
        createResolvedSettingSchema(settingValueSchema),
      ),
      visibleProjectIds: z.array(z.string().min(1).max(128)).max(2048),
      visibleThreadIds: z.array(z.string().min(1).max(128)).max(4096),
      webview2ProfileId: profileIdSchema,
    }),
  ),
  envelope(
    'profile:delete',
    z.strictObject({
      profileId: profileIdSchema,
    }),
  ),
  envelope(
    'profile:delete.result',
    z.strictObject({
      deletedProfileId: profileIdSchema,
      activeProfileId: profileIdSchema,
    }),
  ),
  envelope(
    'setting:set',
    z.strictObject({
      key: z.string().min(1).max(128),
      value: settingValueSchema,
      scope: ResourceScopeSchema,
    }),
  ),
  envelope(
    'setting:set.result',
    z.strictObject({
      key: z.string().min(1).max(128),
      resolved: createResolvedSettingSchema(settingValueSchema),
    }),
  ),
  envelope(
    'project:setScope',
    z.strictObject({
      projectId: z.string().min(1).max(128),
      scope: ResourceScopeSchema,
    }),
  ),
  envelope(
    'project:setScope.result',
    z.strictObject({
      projectId: z.string().min(1).max(128),
      scope: ResourceScopeSchema,
    }),
  ),
  envelope(
    'thread:setScope',
    z.strictObject({
      threadId: z.string().min(1).max(128),
      scope: ResourceScopeSchema,
      onSecretsDetected: z.enum(['abort', 'redact']).default('abort'),
      autoPromoteProject: z.boolean().default(true),
    }),
  ),
  envelope(
    'thread:setScope.result',
    z.strictObject({
      threadId: z.string().min(1).max(128),
      scope: ResourceScopeSchema,
      movedEventCount: z.int().nonnegative(),
      strippedAcpSessionCount: z.int().nonnegative(),
      redactedSecretCount: z.int().nonnegative(),
      promotedProjectId: z.string().min(1).max(128).optional(),
    }),
  ),
  envelope(
    'provider:fetchModels',
    z.strictObject({
      providerId: z.string().min(1).max(64),
      baseUrl: z.string().min(1).max(512),
    }),
  ),
  envelope(
    'provider:fetchModels.result',
    z.strictObject({
      providerId: z.string().min(1).max(64),
      models: z.array(z.string().min(1).max(200)).max(512),
    }),
  ),
  envelope(
    'profile:launchCliLogin',
    z.strictObject({
      profileId: profileIdSchema,
      harnessId: z.string().min(1).max(64),
    }),
  ),
  envelope(
    'profile:launchCliLogin.result',
    z.strictObject({
      profileId: profileIdSchema,
      harnessId: z.string().min(1).max(64),
      terminalSessionId: z.string().min(1).max(128),
      command: z.string().min(1).max(256),
    }),
  ),
]);

export type ProfilesMessage = z.infer<typeof profilesMessageSchema>;
export type ProfilesMessageType = ProfilesMessage['type'];

export const PROFILES_MESSAGE_TYPES: readonly ProfilesMessageType[] = [
  'profile:list',
  'profile:list.result',
  'profile:create',
  'profile:create.result',
  'profile:switch',
  'profile:switched',
  'profile:delete',
  'profile:delete.result',
  'setting:set',
  'setting:set.result',
  'project:setScope',
  'project:setScope.result',
  'thread:setScope',
  'thread:setScope.result',
  'provider:fetchModels',
  'provider:fetchModels.result',
  'profile:launchCliLogin',
  'profile:launchCliLogin.result',
];
