import { z } from 'zod';
import {
  createResolvedSettingSchema,
  ProfileSchema,
  profileIdSchema,
  ResourceScopeSchema,
  settingValueSchema,
} from './profiles';

/**
 * @primitive StatePersistenceProtocol
 * @invariants
 * - Defines versioned (`schemaVersion: 1`) Zod contracts for `UiStateSnapshot`,
 *   `WorkspaceLayoutSnapshot`, `ThreadDraft`, and single-shot `BootstrapSnapshot`.
 * - Enforces `MAX_RIGHT_PANES = 2` (at most 3 total panes: 1 `primary` + up to 2 `right`) and
 *   isolated `BottomDrawer` height/tabs strictly inside the Main Chat column.
 * - Strictly excludes Layer 4 ephemeral state (active streaming, open modals/popovers, approval
 *   gates, WebView2 swap state, live PTY PIDs) and never carries plaintext secrets (`R4`).
 * - Pure shared Zod module with zero engine/UI imports.
 * @consumers `StateService`, `buildBootstrapSnapshot`, `EnginePipeServer`, `hydrateFromBootstrap`,
 *   `StatePersister`, `src-tauri/src/protocol.rs`, `packages/engine/test/state-persistence.test.ts`,
 *   `packages/ui/test/state-hydration.test.tsx`
 */

const PROTOCOL_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);

export const STATE_SCHEMA_VERSION = 1 as const;
export const MAX_RIGHT_PANES = 2 as const;

const PERSISTED_TAB_KINDS = z.enum([
  'chat',
  'browser',
  'terminal',
  'git',
  'git-history',
  'file-explorer',
  'file',
  'preview',
  'parallel',
  'side-chat',
  'context-inspector',
  'subagent-chat',
  'new-tab',
]);

/**
 * Tab kinds that no longer exist, mapped to the kind that replaced them, so saved layouts written
 * by an older build still load: `'parallel-chat'` folded into the one `'side-chat'` pane.
 */
export const LEGACY_PERSISTED_TAB_KINDS: Readonly<Record<string, PersistedTabKind>> = {
  'parallel-chat': 'side-chat',
};

/**
 * @primitive `PersistedTabKindSchema`
 * @invariants Accepts every current pane kind; legacy kinds in {@link LEGACY_PERSISTED_TAB_KINDS}
 * are rewritten on parse (never written back as legacy), anything else fails.
 * @consumers `PersistedTabSchema`, `WorkspaceLayoutSnapshotSchema`, `StateService`
 */
export const PersistedTabKindSchema = z.preprocess(
  (value) =>
    typeof value === 'string' && Object.hasOwn(LEGACY_PERSISTED_TAB_KINDS, value)
      ? LEGACY_PERSISTED_TAB_KINDS[value]
      : value,
  PERSISTED_TAB_KINDS,
);
export type PersistedTabKind = z.infer<typeof PERSISTED_TAB_KINDS>;

const persistedMetaValueSchema = z.union([
  z.string().max(2048),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const PersistedTabSchema = z.strictObject({
  id: z.string().min(1).max(128),
  kind: PersistedTabKindSchema,
  title: z.string().min(1).max(256),
  meta: z.record(z.string().min(1).max(64), persistedMetaValueSchema).optional(),
});
export type PersistedTab = z.infer<typeof PersistedTabSchema>;

export const PersistedPaneSchema = z.strictObject({
  id: z.string().min(1).max(64),
  role: z.enum(['primary', 'right']),
  tabs: z.array(PersistedTabSchema).max(64),
  activeTabId: z.string().min(1).max(128).nullable(),
});
export type PersistedPane = z.infer<typeof PersistedPaneSchema>;

export const PersistedTerminalTabSchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().min(1).max(128),
  cwd: z.string().min(1).max(1024),
  shellProfileId: z.string().min(1).max(64).optional(),
});
export type PersistedTerminalTab = z.infer<typeof PersistedTerminalTabSchema>;

export const PersistedBottomDrawerSchema = z.strictObject({
  open: z.boolean().default(false),
  savedTerminalHeight: z.int().min(140).max(1200).default(220),
  tabs: z.array(PersistedTerminalTabSchema).max(32).default([]),
  activeTabId: z.string().min(1).max(128).nullable().default(null),
});
export type PersistedBottomDrawer = z.infer<typeof PersistedBottomDrawerSchema>;

export const WorkspaceLayoutSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(STATE_SCHEMA_VERSION),
  workspaceId: z.string().min(1).max(128),
  activePaneId: z.string().min(1).max(64),
  columnWeights: z
    .array(z.number().positive().max(100))
    .min(1)
    .max(MAX_RIGHT_PANES + 1),
  panes: z
    .array(PersistedPaneSchema)
    .min(1)
    .max(MAX_RIGHT_PANES + 1),
  bottomDrawer: PersistedBottomDrawerSchema,
  updatedAt: z.int().nonnegative().optional(),
});
export type WorkspaceLayoutSnapshot = z.infer<typeof WorkspaceLayoutSnapshotSchema>;

export const SidebarFilterSchema = z.enum(['all', 'needs_review']);
export type SidebarFilter = z.infer<typeof SidebarFilterSchema>;

export const UiStateSnapshotSchema = z.strictObject({
  activeWorkspaceId: z.string().min(1).max(128).nullable().default(null),
  activeThreadId: z.string().min(1).max(128).nullable().default(null),
  sidebarOpen: z.boolean().default(true),
  sidebarWidth: z.int().min(180).max(520).default(260),
  sidebarActiveDrawer: z.string().min(1).max(64).default('threads'),
  sidebarFilter: SidebarFilterSchema.default('all'),
  expandedProjectIds: z.array(z.string().min(1).max(128)).max(512).default([]),
});
export type UiStateSnapshot = z.infer<typeof UiStateSnapshotSchema>;

export const DEFAULT_UI_STATE_SNAPSHOT: UiStateSnapshot = {
  activeWorkspaceId: null,
  activeThreadId: null,
  sidebarOpen: true,
  sidebarWidth: 260,
  sidebarActiveDrawer: 'threads',
  sidebarFilter: 'all',
  expandedProjectIds: [],
};

export const ThreadDraftAttachmentSchema = z.strictObject({
  id: z.string().min(1).max(128),
  prefix: z.enum(['@', '/', '$', '#', '!']),
  kind: z.string().min(1).max(64),
  ref: z.string().min(1).max(1024),
  label: z.string().min(1).max(256),
});
export type ThreadDraftAttachment = z.infer<typeof ThreadDraftAttachmentSchema>;

export const ThreadDraftSchema = z.strictObject({
  threadId: z.string().min(1).max(128),
  text: z.string().max(65536),
  attachments: z.array(ThreadDraftAttachmentSchema).max(64).default([]),
  updatedAt: z.int().nonnegative(),
});
export type ThreadDraft = z.infer<typeof ThreadDraftSchema>;

export const ThreadModelConfigSchema = z.strictObject({
  harnessId: z.string().min(1).max(64).nullable().default(null),
  providerId: z.string().min(1).max(64).nullable().default(null),
  modelId: z.string().min(1).max(200).nullable().default(null),
  reasoningEffort: z.string().min(1).max(32).nullable().default(null),
  approvalMode: z.enum(['on-request', 'auto']).nullable().default(null),
  /** Non-destructive UI indicator when a saved model/provider is currently disabled or unavailable. */
  fallbackWarning: z.string().max(256).optional(),
});
export type ThreadModelConfig = z.infer<typeof ThreadModelConfigSchema>;

export const BootstrapProjectSummarySchema = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  rootPath: z.string().min(1).max(1024),
  scope: ResourceScopeSchema,
  updatedAt: z.int().nonnegative(),
});
export type BootstrapProjectSummary = z.infer<typeof BootstrapProjectSummarySchema>;

export const BootstrapThreadSummarySchema = z.strictObject({
  id: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128).nullable(),
  title: z.string().min(1).max(256),
  scope: ResourceScopeSchema,
  lastActiveProfileId: profileIdSchema,
  modelConfig: ThreadModelConfigSchema,
  updatedAt: z.int().nonnegative(),
});
export type BootstrapThreadSummary = z.infer<typeof BootstrapThreadSummarySchema>;

export const BootstrapSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(STATE_SCHEMA_VERSION),
  activeProfile: ProfileSchema,
  profiles: z.array(ProfileSchema).max(64),
  mergedSettings: z.record(
    z.string().min(1).max(128),
    createResolvedSettingSchema(settingValueSchema),
  ),
  projects: z.array(BootstrapProjectSummarySchema).max(2048),
  threads: z.array(BootstrapThreadSummarySchema).max(4096),
  uiState: UiStateSnapshotSchema,
  activeWorkspaceId: z.string().min(1).max(128).nullable(),
  workspaceLayout: WorkspaceLayoutSnapshotSchema,
  activeThreadId: z.string().min(1).max(128).nullable(),
  draftsByThreadId: z.record(z.string().min(1).max(128), ThreadDraftSchema),
  needsLegacyMigration: z.boolean().default(false),
});
export type BootstrapSnapshot = z.infer<typeof BootstrapSnapshotSchema>;

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

export const stateMessageSchema = z.discriminatedUnion('type', [
  envelope('app:bootstrap', z.strictObject({})),
  envelope('app:bootstrap.result', BootstrapSnapshotSchema),
  envelope(
    'state:setUi',
    z.strictObject({
      patch: UiStateSnapshotSchema.partial(),
    }),
  ),
  envelope(
    'state:setUi.result',
    z.strictObject({
      uiState: UiStateSnapshotSchema,
    }),
  ),
  envelope(
    'state:setWorkspaceLayout',
    z.strictObject({
      layout: WorkspaceLayoutSnapshotSchema,
    }),
  ),
  envelope(
    'state:setWorkspaceLayout.result',
    z.strictObject({
      workspaceId: z.string().min(1).max(128),
      savedAt: z.int().nonnegative(),
    }),
  ),
  envelope(
    'state:setThreadDraft',
    z.strictObject({
      threadId: z.string().min(1).max(128),
      text: z.string().max(65536),
      attachments: z.array(ThreadDraftAttachmentSchema).max(64).default([]),
    }),
  ),
  envelope(
    'state:setThreadDraft.result',
    z.strictObject({
      threadId: z.string().min(1).max(128),
      deleted: z.boolean(),
      updatedAt: z.int().nonnegative(),
    }),
  ),
  envelope(
    'state:flush',
    z.strictObject({
      uiPatch: UiStateSnapshotSchema.partial().optional(),
      layout: WorkspaceLayoutSnapshotSchema.optional(),
      drafts: z.array(ThreadDraftSchema).max(32).optional(),
    }),
  ),
  envelope(
    'state:flush.result',
    z.strictObject({
      flushedAt: z.int().nonnegative(),
    }),
  ),
]);

export type StateMessage = z.infer<typeof stateMessageSchema>;
export type StateMessageType = StateMessage['type'];

export const STATE_MESSAGE_TYPES: readonly StateMessageType[] = [
  'app:bootstrap',
  'app:bootstrap.result',
  'state:setUi',
  'state:setUi.result',
  'state:setWorkspaceLayout',
  'state:setWorkspaceLayout.result',
  'state:setThreadDraft',
  'state:setThreadDraft.result',
  'state:flush',
  'state:flush.result',
];
