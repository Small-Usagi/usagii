import { existsSync } from 'node:fs';
import {
  type BootstrapProjectSummary,
  BootstrapProjectSummarySchema,
  type BootstrapSnapshot,
  BootstrapSnapshotSchema,
  type BootstrapThreadSummary,
  BootstrapThreadSummarySchema,
  DEFAULT_UI_STATE_SNAPSHOT,
  MAX_RIGHT_PANES,
  type PersistedPane,
  type PersistedTab,
  STATE_SCHEMA_VERSION,
  type ThreadDraft,
  ThreadDraftSchema,
  type ThreadModelConfig,
  ThreadModelConfigSchema,
  type UiStateSnapshot,
  UiStateSnapshotSchema,
  type WorkspaceLayoutSnapshot,
  WorkspaceLayoutSnapshotSchema,
} from '@usagii/shared';
import type { ProfileManager } from '../profiles/profile-manager';

/**
 * @primitive BootstrapSnapshotCompiler
 * @invariants
 * - Compiles a single-shot `BootstrapSnapshot` (`schemaVersion: 1`) from `global.db` + active
 *   `profile.db` so the UI hydrates panes, tabs, sidebar, drafts, and model selection in one pass.
 * - Self-heals corrupt/outdated `layout_json`, prunes tabs pointing to deleted `threadId`s or
 *   missing files, clamps right panes strictly to `MAX_RIGHT_PANES = 2` (3 total panes max), and
 *   guarantees the Primary pane always has at least 1 `'chat'` tab.
 * - Preserves disabled/unavailable thread model configs non-destructively (attaching a UI
 *   `fallbackWarning` without mutating stored DB history).
 * - Never leaks secrets or Layer 4 ephemeral runtime state.
 * @consumers `StateService`, `EnginePipeServer` (`app:bootstrap`), `ProfileManager` (`profile_switched`),
 *   `packages/engine/test/state-persistence.test.ts`
 */

export const DEFAULT_WORKSPACE_ID = 'default' as const;

export interface BuildBootstrapOptions {
  readonly fileExists?: (filePath: string) => boolean;
  readonly isModelEnabled?: (providerId: string, modelId: string) => boolean;
}

export function createDefaultWorkspaceLayout(
  workspaceId: string,
  activeThreadId: string | null,
): WorkspaceLayoutSnapshot {
  const defaultChatTab: PersistedTab = {
    id: activeThreadId ? `chat-${activeThreadId}` : 'chat-primary',
    kind: 'chat',
    title: 'Chat',
    ...(activeThreadId ? { meta: { threadId: activeThreadId } } : {}),
  };
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    workspaceId,
    activePaneId: 'primary',
    columnWeights: [1],
    panes: [
      {
        id: 'primary',
        role: 'primary',
        tabs: [defaultChatTab],
        activeTabId: defaultChatTab.id,
      },
    ],
    bottomDrawer: {
      open: false,
      savedTerminalHeight: 220,
      tabs: [],
      activeTabId: null,
    },
  };
}

function isTabValid(
  tab: PersistedTab,
  validThreadIds: ReadonlySet<string>,
  fileExists: (filePath: string) => boolean,
): boolean {
  const threadId = tab.meta?.threadId;
  if (typeof threadId === 'string' && threadId.length > 0 && !validThreadIds.has(threadId)) {
    return false;
  }
  if (tab.kind === 'file') {
    const filePath = tab.meta?.filePath;
    if (typeof filePath === 'string' && filePath.length > 0 && !fileExists(filePath)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates and self-heals a raw workspace layout JSON string:
 * - Enforces `schemaVersion === 1`
 * - Prunes tabs referencing deleted `threadId`s or missing files
 * - Clamps right panes to `MAX_RIGHT_PANES = 2` (dropping empty right panes)
 * - Guarantees Primary always exists and has at least 1 `'chat'` tab
 * - Normalizes `columnWeights` and `activePaneId`
 */
export function healWorkspaceLayout(
  rawLayoutJson: string | null,
  workspaceId: string,
  validThreadIds: ReadonlySet<string>,
  activeThreadId: string | null,
  fileExists: (filePath: string) => boolean = existsSync,
): WorkspaceLayoutSnapshot {
  if (!rawLayoutJson) {
    return createDefaultWorkspaceLayout(workspaceId, activeThreadId);
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawLayoutJson);
  } catch {
    return createDefaultWorkspaceLayout(workspaceId, activeThreadId);
  }

  const parsed = WorkspaceLayoutSnapshotSchema.safeParse(parsedRaw);
  if (!parsed.success) {
    // Attempt partial recovery if only pane count exceeded MAX_RIGHT_PANES (e.g. legacy 4-pane dump).
    if (
      parsedRaw &&
      typeof parsedRaw === 'object' &&
      !Array.isArray(parsedRaw) &&
      (parsedRaw as Record<string, unknown>).schemaVersion === STATE_SCHEMA_VERSION &&
      Array.isArray((parsedRaw as Record<string, unknown>).panes)
    ) {
      const obj = parsedRaw as Record<string, unknown>;
      const rawPanes = obj.panes as unknown[];
      const primaryRaw = rawPanes.find(
        (p) => p && typeof p === 'object' && (p as Record<string, unknown>).role === 'primary',
      );
      const rightRaws = rawPanes
        .filter(
          (p) => p && typeof p === 'object' && (p as Record<string, unknown>).role === 'right',
        )
        .slice(0, MAX_RIGHT_PANES);
      const clampedPanes = primaryRaw ? [primaryRaw, ...rightRaws] : rightRaws;
      const weights = Array.isArray(obj.columnWeights)
        ? (obj.columnWeights as unknown[]).slice(0, Math.max(1, clampedPanes.length))
        : [1];
      const retry = WorkspaceLayoutSnapshotSchema.safeParse({
        ...obj,
        workspaceId,
        panes: clampedPanes,
        columnWeights: weights.length > 0 ? weights : [1],
      });
      if (!retry.success) {
        return createDefaultWorkspaceLayout(workspaceId, activeThreadId);
      }
      return sanitizeParsedLayout(
        retry.data,
        workspaceId,
        validThreadIds,
        activeThreadId,
        fileExists,
      );
    }
    return createDefaultWorkspaceLayout(workspaceId, activeThreadId);
  }

  return sanitizeParsedLayout(parsed.data, workspaceId, validThreadIds, activeThreadId, fileExists);
}

function sanitizeParsedLayout(
  layout: WorkspaceLayoutSnapshot,
  workspaceId: string,
  validThreadIds: ReadonlySet<string>,
  activeThreadId: string | null,
  fileExists: (filePath: string) => boolean,
): WorkspaceLayoutSnapshot {
  const rawPrimary = layout.panes.find((p) => p.role === 'primary');
  const rawRights = layout.panes.filter((p) => p.role === 'right').slice(0, MAX_RIGHT_PANES);

  const primaryTabs = (rawPrimary?.tabs ?? []).filter((tab) =>
    isTabValid(tab, validThreadIds, fileExists),
  );
  if (!primaryTabs.some((t) => t.kind === 'chat')) {
    primaryTabs.unshift({
      id: activeThreadId ? `chat-${activeThreadId}` : 'chat-primary',
      kind: 'chat',
      title: 'Chat',
      ...(activeThreadId ? { meta: { threadId: activeThreadId } } : {}),
    });
  }
  const primaryActiveTabId =
    rawPrimary?.activeTabId && primaryTabs.some((t) => t.id === rawPrimary.activeTabId)
      ? rawPrimary.activeTabId
      : (primaryTabs[0]?.id ?? null);

  const primaryPane: PersistedPane = {
    id: rawPrimary?.id ?? 'primary',
    role: 'primary',
    tabs: primaryTabs,
    activeTabId: primaryActiveTabId,
  };

  const rightPanes: PersistedPane[] = [];
  for (const rp of rawRights) {
    const validTabs = rp.tabs.filter((tab) => isTabValid(tab, validThreadIds, fileExists));
    if (validTabs.length === 0) continue;
    const activeId =
      rp.activeTabId && validTabs.some((t) => t.id === rp.activeTabId)
        ? rp.activeTabId
        : (validTabs[0]?.id ?? null);
    rightPanes.push({
      id: rp.id,
      role: 'right',
      tabs: validTabs,
      activeTabId: activeId,
    });
  }

  const panes: PersistedPane[] = [primaryPane, ...rightPanes];
  const weights =
    layout.columnWeights.length === panes.length
      ? [...layout.columnWeights]
      : panes.map(() => 1 / panes.length);

  const activePaneId = panes.some((p) => p.id === layout.activePaneId)
    ? layout.activePaneId
    : primaryPane.id;

  const bottomTabs = layout.bottomDrawer.tabs;
  const bottomActiveTabId =
    layout.bottomDrawer.activeTabId &&
    bottomTabs.some((t) => t.id === layout.bottomDrawer.activeTabId)
      ? layout.bottomDrawer.activeTabId
      : (bottomTabs[0]?.id ?? null);

  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    workspaceId,
    activePaneId,
    columnWeights: weights,
    panes,
    bottomDrawer: {
      open: layout.bottomDrawer.open,
      savedTerminalHeight: layout.bottomDrawer.savedTerminalHeight,
      tabs: bottomTabs,
      activeTabId: bottomActiveTabId,
    },
    ...(layout.updatedAt !== undefined ? { updatedAt: layout.updatedAt } : {}),
  };
}

function readUiState(profileManager: ProfileManager): UiStateSnapshot {
  const raw = profileManager.getActiveProfileStore().getAllUiStateRaw();
  const parsed = UiStateSnapshotSchema.safeParse({
    ...DEFAULT_UI_STATE_SNAPSHOT,
    ...raw,
  });
  return parsed.success ? parsed.data : { ...DEFAULT_UI_STATE_SNAPSHOT };
}

/** Bootstrap list caps, mirroring `BootstrapSnapshotSchema` so one oversized store never fails it. */
const MAX_BOOTSTRAP_PROJECTS = 2048;
const MAX_BOOTSTRAP_THREADS = 4096;
const MAX_FALLBACK_WARNING_CHARS = 256;

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Builds the non-destructive disabled-model warning, always within the schema's 256-char cap. */
function buildFallbackWarning(providerId: string, modelId: string): string {
  return clip(
    `Saved model "${clip(modelId, 80)}" (${clip(providerId, 40)}) is currently disabled; using profile default until re-enabled.`,
    MAX_FALLBACK_WARNING_CHARS,
  );
}

const NULL_MODEL_CONFIG: ThreadModelConfig = {
  harnessId: null,
  providerId: null,
  modelId: null,
  reasoningEffort: null,
  approvalMode: null,
};

export function buildBootstrapSnapshot(
  profileManager: ProfileManager,
  options: BuildBootstrapOptions = {},
): BootstrapSnapshot {
  const activeProfile = profileManager.getActiveProfile();
  const profiles = profileManager.listProfiles();
  const mergedSettings = profileManager.resolveAllSettings();
  const visibleProjects = profileManager.listVisibleProjects();
  const visibleThreads = profileManager.router.listVisibleThreads();
  const profileStore = profileManager.getActiveProfileStore();
  const fileExists = options.fileExists ?? existsSync;

  // Self-heal row by row: a single out-of-range stored row (an over-long title, an odd model
  // id) is clipped or dropped instead of failing the whole `app:bootstrap` parse.
  const projects: BootstrapProjectSummary[] = [];
  for (const p of visibleProjects) {
    if (projects.length >= MAX_BOOTSTRAP_PROJECTS) break;
    const parsed = BootstrapProjectSummarySchema.safeParse({
      id: p.id,
      name: clip(p.name.trim() || p.id, 128),
      rootPath: p.rootPath,
      scope: p.scope,
      updatedAt: p.updatedAt,
    });
    if (parsed.success) projects.push(parsed.data);
  }

  const threads: BootstrapThreadSummary[] = [];
  for (const t of visibleThreads) {
    if (threads.length >= MAX_BOOTSTRAP_THREADS) break;
    const rawCfg =
      t.scope === 'global'
        ? profileManager.globalStore.getThreadModelConfig(t.id)
        : profileStore.getThreadModelConfig(t.id);
    const parsedCfg = ThreadModelConfigSchema.safeParse({
      harnessId: rawCfg.harnessId,
      providerId: rawCfg.providerId,
      modelId: rawCfg.modelId,
      reasoningEffort: rawCfg.reasoningEffort,
      approvalMode: rawCfg.approvalMode,
    });
    const baseCfg = parsedCfg.success ? parsedCfg.data : NULL_MODEL_CONFIG;
    const modelConfig: ThreadModelConfig = {
      ...baseCfg,
      ...(baseCfg.providerId &&
      baseCfg.modelId &&
      options.isModelEnabled &&
      !options.isModelEnabled(baseCfg.providerId, baseCfg.modelId)
        ? { fallbackWarning: buildFallbackWarning(baseCfg.providerId, baseCfg.modelId) }
        : {}),
    };
    const parsed = BootstrapThreadSummarySchema.safeParse({
      id: t.id,
      projectId: t.projectId,
      title: clip(t.title.trim() || 'Untitled thread', 256),
      scope: t.scope,
      lastActiveProfileId: t.lastActiveProfileId,
      modelConfig,
      updatedAt: t.updatedAt,
    });
    if (parsed.success) threads.push(parsed.data);
  }

  const projectIds = new Set(projects.map((p) => p.id));
  const threadIds = new Set(threads.map((t) => t.id));

  const rawUiState = readUiState(profileManager);
  const activeWorkspaceId =
    rawUiState.activeWorkspaceId && projectIds.has(rawUiState.activeWorkspaceId)
      ? rawUiState.activeWorkspaceId
      : (projects[0]?.id ?? null);
  const activeThreadId =
    rawUiState.activeThreadId && threadIds.has(rawUiState.activeThreadId)
      ? rawUiState.activeThreadId
      : (threads[0]?.id ?? null);

  const uiState: UiStateSnapshot = {
    ...rawUiState,
    activeWorkspaceId,
    activeThreadId,
    expandedProjectIds: rawUiState.expandedProjectIds.filter((id) => projectIds.has(id)),
  };

  const layoutKey = activeWorkspaceId ?? DEFAULT_WORKSPACE_ID;
  const rawLayout = profileStore.getWorkspaceLayoutRaw(layoutKey);
  const workspaceLayout = healWorkspaceLayout(
    rawLayout?.layoutJson ?? null,
    layoutKey,
    threadIds,
    activeThreadId,
    fileExists,
  );

  const draftsByThreadId: Record<string, ThreadDraft> = {};
  for (const row of profileStore.listAllThreadDraftsRaw()) {
    if (!threadIds.has(row.threadId)) continue;
    let attachments: unknown = [];
    try {
      attachments = JSON.parse(row.attachmentsJson);
    } catch {
      attachments = [];
    }
    const parsedDraft = ThreadDraftSchema.safeParse({
      threadId: row.threadId,
      text: row.text,
      attachments,
      updatedAt: row.updatedAt,
    });
    if (parsedDraft.success) {
      draftsByThreadId[parsedDraft.data.threadId] = parsedDraft.data;
    }
  }

  const needsLegacyMigration =
    !profileStore.hasAnyUiState() && !profileStore.hasAnyWorkspaceLayout();

  return BootstrapSnapshotSchema.parse({
    schemaVersion: STATE_SCHEMA_VERSION,
    activeProfile,
    profiles,
    mergedSettings,
    projects,
    threads,
    uiState,
    activeWorkspaceId,
    workspaceLayout,
    activeThreadId,
    draftsByThreadId,
    needsLegacyMigration,
  });
}
