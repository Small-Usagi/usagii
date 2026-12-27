import { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path';
import {
  AGENT_EVENT_VERSION,
  type Agent,
  type AgentEvent,
  type ApprovalDecision,
  AUTO_VERIFY_ROW_KIND,
  type AutoVerifyResultPayload,
  acceptsProvider,
  BROWSER_BRIDGE_TOOL_NAMES,
  type BrowserBridgeToolName,
  buildHarnessSessionConfig,
  buildHarnessTurnArgs,
  CHECKPOINT_TURN_LIST_CAP,
  type ChatPlace,
  type ChecklistItem,
  type ContextPin,
  type ContextSettings,
  type CustomAcpHarness,
  DEFAULT_CONTEXT_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  endpointReach,
  type HandoffRecord,
  type HarnessSummary,
  type HydratedMessagePart,
  harnessAllowsBlockingMcpTools,
  harnessSupportsMcpTools,
  type InlineShellRun,
  inferSubagentRoleKind,
  isDualAuthProvider,
  isPlanPartnerModel,
  isRelativeWorktreePath,
  isSubagentInheritHarnessId,
  isSubagentProfileEnabled,
  type JsonPatchOp,
  type McpServerRecord,
  type Message,
  type MessagePartDescriptor,
  ownHarnessForSubscription,
  type PendingApprovalItem,
  type PermissionLevel,
  PROTOCOL_VERSION,
  type ProjectOverrides,
  type ProviderRecord,
  planPartner,
  providerBindingsOf,
  type QueuedFollowUpItem,
  REWIND_FILE_LIST_CAP,
  type ReasoningEffort,
  type RewindScope,
  type SendQueueMode,
  type SessionRecap,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  type SubagentRunState,
  type SubagentToolPolicy,
  type SwitchPreflight,
  type SwitchReplayMode,
  subscriptionProviderForHarness,
  type ThreadFilter,
  type ToolPermissionRule,
  type UiCapabilityTier,
  type UiRenderMode,
  type UiSpecPatch,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import {
  AcpAdapter,
  type AcpAdapterOptions,
  type AcpApprovedPermissionCall,
  type AcpElicitationRequest,
  type AcpElicitationResponse,
} from '../acp/adapter';
import {
  type ApprovalMode,
  ApprovalPolicyEngine,
  type ApprovalRequestInput,
  type ApprovalResolution,
  type PendingApprovalRecord,
  toPendingApprovalItem,
} from '../acp/approvals';
import { BackgroundCommands } from '../acp/background-commands';
import { claudeToolRules } from '../acp/claude-rules';
import { loadCustomHarnesses } from '../acp/custom-harnesses';
import { dialectForHarness } from '../acp/dialects';
import { type HandoffSourceRow, hydrateStoredHandoffPacket } from '../acp/handoff';
import { toolTitle } from '../acp/normalize';
import { HarnessRegistry, type LaunchResolution } from '../acp/registry';
import {
  AcpAuthRequiredError,
  AcpConnectionClosedError,
  AcpRpcError,
  AcpUnavailableError,
} from '../acp/transport/errors';
import { buildWorktreeSpawnSpec } from '../acp/transport/process-tree';
import type { WritePreparation } from '../acp/worktree-broker';
import type { WslHarnesses } from '../acp/wsl-harnesses';
import type { AdapterContract, TurnImage } from '../adapters/contract';
import { createFakeAdapter } from '../adapters/fake/adapter';
import { OPENROUTER_MODEL, type OpenRouterFetchResponse } from '../adapters/openrouter/adapter';
import type { ProjectOverridesService } from '../app/project-overrides';
import type { SettingsTools } from '../app/settings-tools';
import type { DiskBlobStore } from '../blobs/disk-store';
import { createWorkerCacheBackend, LocalCache } from '../cache/local-cache';
import {
  type PreEditFileSnapshot,
  type RewindTurnResult,
  type TurnCheckpointManifest,
  TurnCheckpointStore,
} from '../checkpoints/turn-checkpoint-store';
import { dedupeAttachedFiles } from '../composer/attachment-read-dedupe';
import { createDefaultComposerResolver } from '../composer/default-sources';
import {
  type ComposerMentionResolver,
  type ComposerSkill,
  sanitizeUserTurnEnvelope,
} from '../composer/mention-resolver';
import type { ComputerUseService } from '../computer-use/service';
import { AstWorkingSetLedger } from '../context/ast-ledger';
import {
  BackgroundCompactor,
  type CompactionHarnessChoice,
  type CompactionOutcome,
  capCompactionSummary,
} from '../context/background-compactor';
import { ClipboardErrorDetector } from '../context/clipboard-error-detector';
import {
  classifyTransition,
  HandoffCompiler,
  type RouteEndpointIdentity,
} from '../context/handoff-compiler';
import { buildHarnessKey, HarnessPool, type WarmHarnessSession } from '../context/harness-pool';
import { type AcpMcpServerEntry, gateMcpServersForTurn } from '../context/mcp-gate';
import type { ContextChatDelegate } from '../context/service';
import { buildSessionRecap, WorktreeStatusReader } from '../context/session-recap';
import { inferProviderFamily, TokenCounter } from '../context/tokenizer';
import { hostReadableRoot } from '../context/worktree-files';
import type { StoredHandoffPacket, WorktreeBinding } from '../db/acp-store';
import {
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  type CheckpointRecord,
  createCheckpointStore,
  createWorkerCheckpointStore,
} from '../db/checkpoint-store';
import type { CompactionCheckpointRecord } from '../db/context-store';
import { DbError } from '../db/errors';
import {
  type AsyncHotkeySettingsStore,
  createWorkerHotkeySettingsStore,
  type HotkeySettingsState,
} from '../db/hotkey-settings-store';
import { m0030TurnCheckpoints } from '../db/migrations/0030-turn-checkpoints';
import { m0031CheckpointRewindProgress } from '../db/migrations/0031-checkpoint-rewind-progress';
import {
  type AsyncProjectSettingsStore,
  createMemoryProjectSettingsStore,
  createWorkerProjectSettingsStore,
} from '../db/project-settings-store';
import { createWorkerSubagentStore } from '../db/subagent-store';
import type { ThreadOpsStore, ThreadProgressFacts } from '../db/thread-ops-store';
import type { Receipt } from '../db/turn-store';
import {
  type AsyncUsageRailStore,
  createWorkerUsageRailStore,
  type UsageRailSettingsState,
} from '../db/usage-rail-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { ExtensionHookError, ExtensionHost } from '../extensions/extension-host';
import {
  appendGenUiPatchOps,
  buildGenUiMacroPatch,
  buildGenUiTurnEditPlan,
  decodeCardAnswer,
  elicitationResponseFor,
  extractQuotedBlockIds,
  GenerativeUiStreamTransformer,
  GenUiInteractionCoordinator,
  GenUiToolBridge,
  isImplicitUiEditPrompt,
  mapElicitationToCard,
  type ResolvedOpenUiBlock,
  redactSecretSubmission,
  type resolveTurnGenUiBundle,
  resolveTurnGenUiRouting,
  splitGenUiPatchOpsForPersistence,
} from '../genui';
import {
  CheckpointManager,
  type CheckpointManagerEvent,
  type CheckpointRewindResult,
  isMutatingCommand,
  rewindResetPaths,
  type SymbolRewindResult,
} from '../git/checkpoint-manager';
import type { GitExecFn } from '../git/service';
import {
  canonicalWorktreeKey,
  resolveCanonicalWorktreeKeyDetailed,
  worktreeKeyContains,
  worktreeKeysOverlap,
} from '../git/worktree-key';
import { applyTurnMcpConfigFile } from '../mcp/config-file';
import type { McpAsk, McpService, McpTurn, McpTurnInput, McpTurnServer } from '../mcp/service';
import { extractTier2MockSubPath, MockPreviewServer } from '../mocks/mock-preview-server';
import { toolPolicyLookup } from '../orchestrator/agent-hook-runner';
import { AutoVerifyRunner, createProcessRunnerExec } from '../orchestrator/auto-verify';
import {
  GENUI_BRIDGE_MCP_TOOL_NAMES,
  type GenUiBridgeReply,
  isBrowserBridgeTool,
  SIDECHAT_BRIDGE_MCP_TOOL_NAMES,
  type SideChatBridgeReply,
  type SideChatBridgeToolName,
} from '../orchestrator/mcp-spawn-bridge';
import {
  importRepoAgents,
  RepoAgentImportError,
  scanRepoAgents,
} from '../orchestrator/repo-agents';
import { approveSubagentSpawn, bridgeToolAsksItself } from '../orchestrator/spawn-approval';
import {
  buildTurnMcpServersWithSubagentBridge,
  isTurnBridgeAvailable,
  resolveSubagentsEnabled,
} from '../orchestrator/subagent-gate';
import {
  composeSubagentPrompt,
  resolveSubagentRoute,
  SUBAGENT_MAX_PARALLEL,
  SUBAGENT_NO_GENUI_GUARDRAIL,
  SubagentOrchestrator,
  SubagentOrchestratorError,
  stripGenUiBlocksFromSubagentOutput,
  subagentModelCandidates,
} from '../orchestrator/subagent-orchestrator';
import {
  isFileWriteTool,
  isParentOnlyBrowserTool,
  subagentToolLabel,
} from '../orchestrator/tool-aliases';
import { type QueuedTurnInput, TurnQueue } from '../orchestrator/turn-queue';
import {
  cleanupIsolatedWorktree,
  createIsolatedWorktree,
  type GitCommandRunner,
  listSubagentWorktreeChanges,
  mergeSubagentWorktree,
  ParallelWorktreeError,
  resolveSubagentWorktreePath,
  snapshotWorkingTreeBase,
} from '../parallel/worktrees';
import type { BrowserAgentService, BrowserToolReply } from '../preview/browser-agent-service';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import type { ProcessRunner } from '../process/process-runner';
import { applyEndpoint, isLocalEndpoint } from '../providers/endpoint';
import { OPENROUTER_PROVIDER_ID, ProviderKeyStore } from '../providers/key-store';
import type { PlanAccessService } from '../providers/plan-access';
import {
  canonicalPermissionToolName,
  isMutatingPermissionTool,
  loadPermissionRules,
  type PermissionRuleVerdict,
  type PermissionToolCall,
} from '../security/permission-rules';
import {
  type InlineShellPromptSource,
  prependTerminalRunsToPrompt,
} from '../shell/prompt-injection';
import { clampThreadTitle, draftThreadTitle, refineThreadTitle } from '../threads/auto-titler';
import {
  EphemeralArtifactRegistry,
  type MaybeSpillToolOutputResult,
  SEARCH_ARTIFACT_TOOL_NAME,
  type SearchArtifactResult,
} from '../tools/artifact-spiller';
import { SessionReadHashTracker } from '../tools/read-hashes';
import {
  RECALL_THREAD_HISTORY_TOOL_NAME,
  RecallHistoryRegistry,
  type RecallThreadHistoryResult,
} from '../tools/recall-history';
import { SubagentClaimPathError, SubagentFileClaimConflictError } from '../workers/file-claims';
import { createWorkerLeaseClient } from '../workers/lease-client';
import { classifyPath, toWslUnc } from '../wsl/paths';
import {
  appendContextHandoffEvent,
  type ContextHandoffArgs,
  createContextUsageRecorder,
} from './context-events';
import { DisplayController } from './display';
import { builtinAgent, modelForRoute, type PresetId, type Route } from './presets';
import { ThinkTagSplitter } from './think-splitter';
import { serializeQueuedFollowUps, TurnQueueController } from './turn-queue';

/** `thread.send` / `startTurn` prompt limit (UTF-8 bytes); composer expansion must fit it. */
const THREAD_SEND_PROMPT_MAX_BYTES = USER_TURN_PROMPT_MAX_BYTES;
/** Shown on a block whose in-place edit ended with the turn stopped or failed. */
const GENUI_EDIT_INTERRUPTED_MESSAGE = 'The edit was interrupted; kept the previous version.';

/** Outcome of one bounded read: the text, a regular file over the cap, or no usable file. */
type BoundedTextResult =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'unavailable' };

async function readBoundedText(
  root: string,
  entry: string,
  maxBytes: number,
): Promise<BoundedTextResult> {
  try {
    const directory = await realpath(root);
    const path = await realpath(join(directory, entry));
    const inside = relative(directory, path);
    if (
      !inside ||
      isAbsolute(inside) ||
      inside === '..' ||
      inside.startsWith('../') ||
      inside.startsWith('..\\')
    ) {
      return { kind: 'unavailable' };
    }
    const file = Bun.file(path);
    const info = await file.stat();
    if (!info.isFile()) return { kind: 'unavailable' };
    if (info.size > maxBytes) return { kind: 'oversized' };
    return { kind: 'text', text: await file.text() };
  } catch {
    return { kind: 'unavailable' };
  }
}

interface ProjectLaunch {
  /** The user's MCP servers and integrations the chat can use. */
  readonly mcp: readonly McpTurnServer[];
  /** Whether the chat gets the tools for other apps' windows. */
  readonly computer: boolean;
  /** Whether the chat gets the tools for Usagii's own settings. */
  readonly appSettings: boolean;
  readonly settings: ContextSettings;
  readonly env: Readonly<Record<string, string>>;
}

/** A role as a project uses it: its own switch, or the app's. */
const inProject = (
  profile: SubagentProfile,
  own: ProjectOverrides | null | undefined,
): SubagentProfile => {
  const enabled = own?.roles[profile.id];
  return enabled === undefined ? profile : { ...profile, enabled };
};

async function boundedWorkspaceText(
  root: string,
  entry: string,
  maxBytes: number,
): Promise<string> {
  const result = await readBoundedText(root, entry, maxBytes);
  return result.kind === 'text' ? result.text : '';
}

/**
 * @primitive readGlobalRulesText
 * @invariants Reads the global rules file `entry` (relative, e.g. `AGENTS.md` or
 * `harnesses/<id>/AGENTS.md`) from `~/.usagii` in a single attempt (no exists-then-read race):
 * realpath-contained inside `~/.usagii`, a regular file, at most `maxBytes`. A regular `~/.usagii`
 * file over the cap still wins and yields `''` (the new location is authoritative). On any other
 * failure (missing, a directory, escaping the root, read error) it falls back to the pre-rename
 * `~/.uraura/<entry>` under the same rules. Never throws; yields `''` when neither is usable.
 * @consumers `DurableChatService` (global and per-harness AGENTS.md rules),
 * `packages/engine/test/global-rules-legacy.test.ts`
 */
export async function readGlobalRulesText(
  entry: string,
  maxBytes: number,
  home: string = homedir(),
): Promise<string> {
  const current = await readBoundedText(join(home, '.usagii'), entry, maxBytes);
  if (current.kind === 'text') return current.text;
  if (current.kind === 'oversized') return '';
  return boundedWorkspaceText(join(home, '.uraura'), entry, maxBytes);
}

function parseContextWindow(value: string | number | null | undefined): number | undefined {
  if (typeof value === 'number') return value;
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)([KM])?$/i);
  if (!match) return undefined;
  const suffix = match[2]?.toUpperCase();
  return Math.floor(Number(match[1]) * (suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1));
}
const DISPLAY_TAIL_BYTES = 16 * 1024;
/**
 * Full tool outputs up to this UTF-8 size are persisted inline on the `tool.update` payload;
 * larger ones go to the text-blob store and the payload carries only an `outputRef`
 * (`{ digest, byteLength }`, fetched on demand via `blob.get` with `kind: 'text'`). Either way
 * the output is display-only: token estimation strips `output`/`outputRef` and handoff replay
 * keeps using `summary`.
 */
export const TOOL_OUTPUT_INLINE_MAX_BYTES = 16 * 1024;

function toolOutputFields(
  blobStore: DiskBlobStore,
  output: string,
): { readonly output?: string; readonly outputRef?: { digest: string; byteLength: number } } {
  const byteLength = Buffer.byteLength(output, 'utf8');
  if (byteLength <= TOOL_OUTPUT_INLINE_MAX_BYTES) return { output };
  try {
    if (typeof blobStore.putText === 'function') {
      const ref = blobStore.putText(output);
      return { outputRef: { digest: ref.digest, byteLength: ref.byteLength } };
    }
  } catch {
    // Blob IO must never fail turn persistence: fall through to the capped inline output.
  }
  return { output };
}
const DEFAULT_FLUSH_INTERVAL_MS = 2_000;
/** How long a side thread must sit untouched before the start-up sweep deletes it (24 hours). */
const SIDE_THREAD_SWEEP_AGE_MS = 24 * 60 * 60 * 1000;
const GRANT_PLACEHOLDER_THREAD_ID = '00000000-0000-4000-8000-000000000000';
/** Same as the shared wire `UUID_RE`: checkpoint turn ids that fail it are dropped, never sent. */
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class DurableChatError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'DurableChatError';
    this.code = code;
  }
}

/**
 * Best-effort lifecycle mirror (AHP arbitrator). Called synchronously; exceptions are swallowed
 * and never affect turn execution.
 */
export interface DurableChatLifecycle {
  onTurnStarted?(threadId: string, turnId: string): void;
  /**
   * Called after the canonical `finishTurn` (status and reason) is written, so the durable log
   * always records why a turn ended before any mirror reports it.
   */
  onTurnFinished?(
    threadId: string,
    turnId: string,
    status: 'completed' | 'stopped',
    reason: 'completed' | 'requested' | 'interrupted' | 'adapter_failed',
  ): void;
  /** `title` is what the harness asks to do. */
  onApprovalPending?(threadId: string, requestId: string, title: string): void;
  onApprovalSettled?(threadId: string, requestId: string, decision: ApprovalDecision): void;
  /** The agent asked the user something and waits for the answer. */
  onQuestionPending?(threadId: string, question: string): void;
  /** The project's checks failed after this turn and no automatic retry follows. */
  onChecksFailed?(threadId: string, turnId: string): void;
}

export interface DurableChatOptions {
  readonly worker: SqliteWorkerClient;
  /**
   * Composer mention resolver: when set, bare `<context ref=…/>` entries of a `thread.send` user
   * turn envelope are expanded (masked, token-counted) before hooks run. Never the system prefix.
   */
  readonly composerMentionResolver?: ComposerMentionResolver;
  /** Delta-read baselines (default: a service-owned tracker). */
  readonly readHashTracker?: SessionReadHashTracker;
  readonly lifecycle?: DurableChatLifecycle;
  readonly blobStore: DiskBlobStore;
  /** The user's MCP servers and integrations. */
  readonly mcp?: Pick<McpService, 'serversFor' | 'openTurn'>;
  /** Tools for other apps' windows; without it none is offered. */
  readonly computerUse?: Pick<ComputerUseService, 'isOn' | 'openTurn' | 'forget'>;
  readonly settingsTools?: Pick<SettingsTools, 'isOn' | 'openTurn'>;
  /** Live browser control; without it no browser tool is offered. */
  readonly browserAgent?: BrowserAgentService;
  readonly principalId: string;
  readonly profileId: string;
  readonly fakeAdapterDefaults?: {
    readonly seed?: number;
    readonly tokenCount?: number;
    readonly tokensPerSec?: number;
  };
  readonly flushIntervalMs?: number;
  readonly fetchImpl?: (
    url: string,
    init?: Record<string, unknown>,
  ) => Promise<OpenRouterFetchResponse>;
  readonly onDisplayPush?: (turnId: string, byteEnd: number) => void;
  /** Harness registry (defaults to built-in manifests, all fail-closed until certified). */
  readonly registry?: HarnessRegistry;
  /** The harnesses inside WSL distros. Without it a chat in a WSL project uses the registry's. */
  readonly wslHarnesses?: Pick<WslHarnesses, 'check' | 'launch' | 'status' | 'plans'>;
  readonly approvalMode?: ApprovalMode;
  readonly approvalTimeoutMs?: number;
  readonly defaultWorktreeRoot?: string;
  /** Holds the settings files that point some harnesses at a provider (`applyEndpoint`). */
  readonly endpointFolder?: string;
  /**
   * Profile-local JSON file listing worktree roots with an unfinished legacy-only rewind, so turn
   * admission still sees a rewind in a descendant root after a restart (its progress lives under
   * that root's own `.usagii/checkpoints/rewinds`). Omitted: the list is kept in memory only.
   */
  readonly legacyRewindRootsPath?: string;
  readonly resolveContextRules?: (input: {
    readonly worktreeRoot?: string;
    readonly harnessId: string | null;
  }) => Promise<{ readonly rules: readonly string[]; readonly activeSkills: readonly string[] }>;
  readonly acpBaseEnv?: Readonly<Record<string, string | undefined>>;
  /** Shared supervisor for ACP harness children (Job Objects + crash-orphan ledger). */
  readonly processRunner?: ProcessRunner;
  /** Memory-only provider keys; share the instance with the provider service and key channel. */
  readonly keyStore?: ProviderKeyStore;
  /** Optional shared SQLite local cache instance. */
  readonly localCache?: LocalCache;
  /** Optional warm-session pool injected into `HandoffCompiler` (defaults to `maxWarm: 2`, D1). */
  readonly harnessPool?: HarnessPool;
  /** Optional git executor test seam forwarded to `HandoffCompiler.compile` (D1). */
  readonly handoffGitExec?: GitExecFn;
  /**
   * Optional per-turn shadow checkpoint manager. Defaults to one over the worker's `checkpointOp`
   * (or an in-memory store for worker doubles without it), journaling into the `EventStore`.
   */
  readonly checkpointManager?: CheckpointManager;
  /** Optional shared `SubagentOrchestrator` (constructed in `main.ts` over `createWorkerSubagentStore`). */
  readonly subagentOrchestrator?: SubagentOrchestrator;
  /**
   * Optional usage rail preferences store (`usage.settings.*`). Defaults to the worker's `usageRailOp`
   * when the worker exposes it, else an in-memory copy (test doubles without SQLite).
   */
  readonly usageRailStore?: AsyncUsageRailStore;
  /** Optional hotkey overrides store (`hotkeys.settings.*`). Defaults to the worker's `hotkeySettingsOp`. */
  readonly hotkeySettingsStore?: AsyncHotkeySettingsStore;
  /**
   * Optional per-project settings store (`project.settings.*`, `Stop` Auto-Verify config). Defaults
   * to the worker's `projectSettingsOp` when exposed, else an in-memory copy (test doubles).
   */
  readonly projectSettingsStore?: AsyncProjectSettingsStore;
  /** What each project changes for itself, and its environment variables. Omitted: every project follows the app. */
  readonly projectOverrides?: Pick<
    ProjectOverridesService,
    'get' | 'env' | 'contextSettings' | 'owner'
  >;
  /** The agent `id` as it is set up now, for a chat in `root`. Omitted: the ones Usagii comes with. */
  readonly agent?: (id: string) => Promise<Agent>;
  /** Test seam: the `Stop` Auto-Verify runner (defaults to a `ProcessRunner`-backed runner). */
  readonly autoVerifyRunner?: AutoVerifyRunner;
  /** Test seam: loads declarative tool permission rules for a turn (defaults to `loadPermissionRules`). */
  readonly permissionRulesLoader?: (input: {
    readonly worktreeRoot: string | null;
  }) => readonly ToolPermissionRule[];
  /** Engine named pipe path exposed to the `--mcp-spawn-bridge` stdio MCP server on ACP turns (R7). */
  readonly subagentBridgePipeName?: string;
  /**
   * Dev-only force-on override for the `usagii-subagents` spawn bridge (`main.ts` sets it from
   * `USAGII_SUBAGENTS=1`). Defaults to `false`, in which case the persisted
   * `subagentOrchestrationSettings.enabled` (read per turn via `SubagentOrchestrator.getSettings`)
   * is the only gate. WSL turns (with a `distro`) never receive the bridge either way.
   */
  readonly subagentBridgeEnvOverride?: boolean;
  /** Optional worktree prepare/cleanup seam for `workspaceMode === 'worktree'` subagents (R9). */
  readonly subagentWorktreeLifecycle?: {
    readonly prepareWorktree: (input: {
      readonly runId: string;
      readonly repoPath: string;
      readonly distro?: string;
    }) => Promise<{ readonly worktreePath: string; readonly branchName?: string }>;
    readonly cleanupWorktree: (input: {
      readonly repoPath: string;
      readonly worktreePath: string;
      readonly branchName?: string;
      readonly distro?: string;
    }) => Promise<void>;
  };
  /**
   * Answers whether a partner harness is signed in with a plan. Without it every partner plan turn
   * is refused (fail closed).
   */
  readonly planAccess?: Pick<PlanAccessService, 'isSignedIn'>;
  /** Test seam: replaces the real ACP subprocess adapter. */
  readonly acpAdapterFactory?: (input: {
    readonly launch: LaunchResolution;
    readonly threadId: string;
    readonly worktreeRoot: string;
    readonly approvals: ApprovalPolicyEngine;
    readonly distro?: string;
    readonly endpointEnv?: Readonly<Record<string, string>>;
    readonly resumeSessionId?: string;
    readonly onResumeFallback?: AcpAdapterOptions['onResumeFallback'];
    readonly onFileTouch?: (filePath: string) => void;
    readonly onBeforeWrite?: AcpAdapterOptions['onBeforeWrite'];
    readonly onBeforeTerminal?: AcpAdapterOptions['onBeforeTerminal'];
    readonly onBeforeApprovedPermission?: AcpAdapterOptions['onBeforeApprovedPermission'];
    readonly onApprovedPermissionReleased?: AcpAdapterOptions['onApprovedPermissionReleased'];
    readonly onApprovedPermissionCancelled?: AcpAdapterOptions['onApprovedPermissionCancelled'];
    readonly interceptToolCall?: AcpAdapterOptions['interceptToolCall'];
    readonly preparePrompt?: AcpAdapterOptions['preparePrompt'];
    readonly onElicitation?: AcpAdapterOptions['onElicitation'];
    readonly asksItself?: AcpAdapterOptions['asksItself'];
    readonly mcpServers?: readonly AcpMcpServerEntry[];
  }) => AdapterContract;
}

/** Per-turn composer controls (spec R9); null = not chosen, use route defaults. */
export interface TurnControls {
  readonly modelId: string | null;
  /** Custom endpoint the model belongs to; null = built-in route default. */
  readonly providerId?: string | null;
  readonly effort: ReasoningEffort | null;
  readonly permission: PermissionLevel | null;
  readonly renderMode?: UiRenderMode | null;
}

/**
 * Q3: a turn's permission overrides the engine-wide approval mode for that turn.
 * Absent permission keeps the engine-wide mode.
 */
export function approvalModeForPermission(
  permission: PermissionLevel | null | undefined,
  engineMode: ApprovalMode,
): ApprovalMode {
  if (permission === 'full') return 'allow';
  if (permission === 'read_only') return 'deny';
  return permission ?? engineMode;
}

/**
 * Q2: appends the manifest's declarative model/effort/read-only CLI args for
 * this turn, and sets the ACP session config entries (`manifest.sessionConfig`) that the adapter
 * sends once the session opens. Harnesses without either are returned unchanged.
 */
export function withTurnArgs(
  launch: LaunchResolution,
  controls: TurnControls | undefined,
): LaunchResolution {
  // Without controls the mode still has to be set: Codex would otherwise answer its own approvals.
  const input = {
    modelId: controls?.modelId ?? null,
    effort: controls?.effort ?? null,
    readOnly: controls?.permission === 'read_only',
    permission: controls?.permission ?? null,
  };
  const extra = buildHarnessTurnArgs(launch.manifest.cliArgs, input);
  const sessionConfig = buildHarnessSessionConfig(launch.manifest.sessionConfig, input);
  if (extra.length === 0 && sessionConfig.length === 0) return launch;
  return {
    ...launch,
    ...(extra.length > 0 ? { args: [...launch.args, ...extra] } : {}),
    ...(sessionConfig.length > 0 ? { sessionConfig } : {}),
  };
}

/** False for a harness that runs its tools without asking (Amp, Kiro), unless the user gave the chat full access. */
function mayRunUnasked(launch: LaunchResolution, mode: ApprovalMode): boolean {
  return launch.manifest.capabilities.nativeApprovals || mode === 'allow';
}

/**
 * OpenCode and Pi have no model setting in their manifests, so an ordinary turn runs on the
 * harness's own default. A plan turn must name its model: this adds the ACP `model` option for that
 * launch only. The adapter fails the turn when the harness refuses it, so a plan turn never falls
 * back to a model that is billed elsewhere.
 */
/** A harness starts up first and reads a lot, so a summary gets more time than an API call. */
const HARNESS_SUMMARY_TIMEOUT_MS = 180_000;

function withPlanModelOption(launch: LaunchResolution): LaunchResolution {
  return {
    ...launch,
    manifest: {
      ...launch.manifest,
      sessionConfig: { ...launch.manifest.sessionConfig, model: 'model' },
    },
  };
}

/**
 * @primitive subagentProfileRunsHookCommands
 * @invariants True when a subagent profile has hook rules that execute a shell command
 * (`command` / `auto-fix` with a non-blank command; `block` runs nothing). Such commands run in the
 * parent workspace outside the child's read-only sandbox, so `DurableChatService` holds the
 * workspace against rewinds for those runs even when the role itself is read-only. Pure.
 * @consumers `DurableChatService.runSubagentForParent`, `packages/engine/test/pr49-durable-chat-review.test.ts`
 */
export function subagentProfileRunsHookCommands(profile: {
  readonly hooks?: readonly { readonly action: string; readonly command?: string }[];
}): boolean {
  return (profile.hooks ?? []).some(
    (rule) => rule.action !== 'block' && (rule.command ?? '').trim() !== '',
  );
}

const TOOL_POLICY_STRENGTH: Readonly<Record<SubagentToolPolicy, number>> = {
  inherit: 0,
  allow: 1,
  ask: 2,
  deny: 3,
};

/** The stricter of two subagent tool policies (`deny` > `ask` > `allow` > `inherit`). */
function strongestToolPolicy(a: SubagentToolPolicy, b: SubagentToolPolicy): SubagentToolPolicy {
  return TOOL_POLICY_STRENGTH[a] >= TOOL_POLICY_STRENGTH[b] ? a : b;
}

/**
 * Candidate names a declarative-rule call is looked up under in a profile's `toolPolicies`: the
 * raw name and its permission-rule canonical name (`fs/read_text_file` -> `Read` -> `read_file`).
 */
export function subagentPolicyNamesForCall(call: PermissionToolCall): readonly string[] {
  const canonical = canonicalPermissionToolName(call.toolName);
  return canonical === call.toolName ? [call.toolName] : [call.toolName, canonical];
}

/**
 * @primitive SubagentApprovalScope
 * @invariants A write subagent's approvals go through its PARENT turn's `ApprovalPolicyEngine`:
 * `ask` parents surface each child write/command as a normal pending approval on the parent
 * `(threadId, turnId)` (via `approval.list` / `approval.respond`), `full` parents auto-allow, and
 * thread grants are shared. Exception: when the run's `gate` answers `requireApproval` (the role's
 * `toolPolicies` mark the tool `ask`), the request is forwarded with `forceAsk`, so it raises an
 * interactive card even under a `full` (Full Auto) parent or a thread grant; forced approval never
 * overrides a deny (a `deny` rule, a `read_only` ceiling or a refusing gate still rejects). Child ids never collide with the parent's: `sessionId` becomes
 * `subagent:<runId>`, `toolCallId` `subagent:<runId>:<id>`, `requestId` `apr-sub-<runId>-<uuid>`.
 * `cancelAllPending` (child stop/dispose) rejects only this child's own open requests, never the
 * parent's, and refuses (`stop`) every request whose async gate settles afterwards, so a stopped
 * child never opens a parent card; `cancelRequest(id)` cancels one of the child's own forwarded
 * requests on the parent and answers `false` for any other id. A write child's `evaluateRules` is
 * the parent's verdict tightened by the profile's explicit tool policy (`deny` refuses, `ask`
 * prompts), and its forwarded requests carry the same tightening, so a profile's `Read` restriction
 * is authoritative on the direct ACP `fs/read_text_file` path. With `readOnly: true` (read-only subagents), `isReadOnly` is `true` and:
 * - Ceiling: every mutating or unclassifiable request (no `permissionCall`, or
 *   `isMutatingPermissionTool`) is refused (`policy_deny`) before any gate or parent sees it;
 *   `evaluateRules` answers `deny` for a mutating call and `hasThreadGrant` is `false` for a
 *   mutating tool key. Nothing (parent `full`, an `allow` rule, a grant) lets the child mutate.
 * - A non-mutating call first passes the gate (a refusal keeps the gate's reason), then follows
 *   the role's effective `toolPolicies` entry (stricter of the gate's `policy` and the sync
 *   `toolPolicy` lookup): `deny` refuses (`tool_policy_deny`); `ask` is forwarded with `forceAsk`
 *   (a card on the parent); `allow` is allowed at once (`tool_policy_allow`) without the parent's
 *   rules, mode or grants; `inherit` / unlisted is forwarded unchanged, so the parent's `deny` /
 *   `ask` / `allow` rules, approval mode and thread grants decide exactly as for a write child.
 *   `evaluateRules` mirrors this for callers that cannot await (the ACP `fs/read_text_file` rule
 *   gate): the explicit policy as the verdict, else the parent's rules.
 * @consumers `DurableChatService.handleSubagentSpawn`, `packages/engine/test/subagent-approval-scope.test.ts`, `packages/engine/test/durable-chat-subagents.integration.test.ts`
 */
export class SubagentApprovalScope extends ApprovalPolicyEngine {
  private readonly ownRequestIds = new Set<string>();
  /** Bumped by `cancelAllPending`; a request whose gate settles under a newer epoch is refused. */
  private cancelEpoch = 0;

  constructor(
    private readonly parent: ApprovalPolicyEngine,
    private readonly scope: {
      readonly runId: string;
      readonly threadId: string;
      readonly turnId: string;
    },
    /**
     * Optional engine-boundary gate (the run's `AgentHookRunner.beforeToolCall`): a refused request
     * resolves `reject_once` with the gate's reason and never reaches the parent.
     */
    private readonly gate?: (request: Omit<PendingApprovalRecord, 'requestId'>) => Promise<{
      readonly allowed: boolean;
      readonly reason?: string;
      readonly requireApproval?: boolean;
      /** The profile's `toolPolicies` entry; absent is treated as `inherit`. */
      readonly policy?: SubagentToolPolicy;
    }>,
    private readonly options: {
      /**
       * Read-only subagent: every mutating or unclassifiable call is refused; a non-mutating one
       * follows its explicit tool policy (`allow` / `ask` / `deny`) or, for `inherit` / unlisted,
       * the parent's rules, mode and grants.
       */
      readonly readOnly?: boolean;
      /**
       * Sync tool-policy lookup for a declarative-rule call (the run's
       * `AgentHookRunner.toolPolicyFor`), used where the async gate cannot run (`evaluateRules`).
       * Absent means every tool inherits.
       */
      readonly toolPolicy?: (call: PermissionToolCall) => SubagentToolPolicy;
    } = {},
  ) {
    super({ defaultMode: 'deny' });
  }

  /** The profile's explicit tool policy for a declarative-rule call; `inherit` when unlisted. */
  private profilePolicy(call: PermissionToolCall): SubagentToolPolicy {
    return this.options.toolPolicy?.(call) ?? 'inherit';
  }

  /**
   * Shares the parent's thread grants. A read-only child sees them only for non-mutating tool keys
   * (an inherited read uses the parent's grants; a grant never reports a mutation as granted).
   */
  override hasThreadGrant(toolKey: string): boolean {
    if (this.options.readOnly && isMutatingPermissionTool(toolKey)) return false;
    return this.parent.hasThreadGrant(toolKey);
  }

  override listPending(threadId?: string): PendingApprovalRecord[] {
    return this.parent.listPending(threadId).filter((r) => this.ownRequestIds.has(r.requestId));
  }

  override get isReadOnly(): boolean {
    return this.options.readOnly === true || this.parent.isReadOnly;
  }

  /**
   * Write child: the parent's rules, tightened by the profile's explicit tool policy (`deny` wins;
   * `ask` raises anything but a parent `deny` to `ask`; `allow` / `inherit` keep the parent's
   * verdict), so a profile restriction is authoritative on the direct ACP read path too.
   * Read-only child: a mutating call is always `deny` (fail closed); a non-mutating one gets its
   * explicit tool policy as the verdict, or the parent's rules when the policy is `inherit` /
   * unlisted.
   */
  override evaluateRules(call: PermissionToolCall): PermissionRuleVerdict {
    if (!this.options.readOnly) {
      const parentVerdict = this.parent.evaluateRules(call);
      const policy = this.profilePolicy(call);
      if (policy === 'deny') return { decision: 'deny', rule: null };
      if (policy === 'ask' && parentVerdict.decision !== 'deny') {
        return { decision: 'ask', rule: null };
      }
      return parentVerdict;
    }
    if (isMutatingPermissionTool(call.toolName)) return { decision: 'deny', rule: null };
    const policy = this.profilePolicy(call);
    return policy === 'inherit'
      ? this.parent.evaluateRules(call)
      : { decision: policy, rule: null };
  }

  override requestApproval(
    input: ApprovalRequestInput,
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const gate = this.gate;
    // A child stop / dispose (`cancelAllPending`) while the async gate runs has no forwarded id to
    // cancel yet; the epoch check refuses the request instead of opening a card afterwards.
    const epoch = this.cancelEpoch;
    const cancelled: ApprovalResolution = {
      decision: 'reject_once',
      optionId: null,
      reason: 'stop',
    };
    if (this.options.readOnly) {
      const call = input.permissionCall;
      // Mutations (and calls we cannot classify) are refused before any gate or parent sees them.
      // The call is stripped so the refusal is the `read_only` ceiling (`policy_deny`), never a rule.
      if (!call || isMutatingPermissionTool(call.toolName)) {
        const { permissionCall: _omit, forceAsk: _force, ...refused } = input;
        return super.requestApproval(refused, callbacks);
      }
      const decide = (decision: {
        readonly allowed: boolean;
        readonly reason?: string;
        readonly requireApproval?: boolean;
        readonly policy?: SubagentToolPolicy;
      }): Promise<ApprovalResolution> | ApprovalResolution => {
        if (!decision.allowed) {
          return {
            decision: 'reject_once',
            optionId: null,
            reason: decision.reason ?? 'blocked_by_hook',
          };
        }
        if (this.cancelEpoch !== epoch) return cancelled;
        const policy = strongestToolPolicy(
          decision.requireApproval ? 'ask' : (decision.policy ?? 'inherit'),
          this.profilePolicy(call),
        );
        if (policy === 'deny') {
          return { decision: 'reject_once', optionId: null, reason: 'tool_policy_deny' };
        }
        if (policy === 'ask') return this.forwardToParent({ ...input, forceAsk: true }, callbacks);
        if (policy === 'allow') {
          // The child's own explicit `allow` wins over the parent's rules, mode and grants.
          const res: ApprovalResolution = {
            decision: 'allow_once',
            optionId: 'allow_once',
            reason: 'tool_policy_allow',
          };
          callbacks?.onResolved?.(input.requestId ?? `apr-${randomUUID()}`, res);
          return res;
        }
        // `inherit` / unlisted: exactly what the parent would decide for a write child's call.
        return this.forwardToParent(input, callbacks);
      };
      if (!gate) return Promise.resolve(decide({ allowed: true }));
      return gate(input).then(decide, () => ({
        decision: 'reject_once',
        optionId: null,
        reason: 'hook_gate_failed',
      }));
    }
    // Write child: the gate's verdict, tightened by the profile's explicit policy for the
    // declarative-rule call (the same lookup `evaluateRules` uses), so `deny` / `ask` hold even when
    // the gate's tool label maps to a different policy name.
    const decideWrite = (decision: {
      readonly allowed: boolean;
      readonly reason?: string;
      readonly requireApproval?: boolean;
    }): Promise<ApprovalResolution> | ApprovalResolution => {
      if (!decision.allowed) {
        return {
          decision: 'reject_once',
          optionId: null,
          reason: decision.reason ?? 'blocked_by_hook',
        };
      }
      if (this.cancelEpoch !== epoch) return cancelled;
      const policy = input.permissionCall ? this.profilePolicy(input.permissionCall) : 'inherit';
      if (policy === 'deny') {
        return { decision: 'reject_once', optionId: null, reason: 'tool_policy_deny' };
      }
      return this.forwardToParent(
        decision.requireApproval || policy === 'ask' ? { ...input, forceAsk: true } : input,
        callbacks,
      );
    };
    if (!gate) return Promise.resolve(decideWrite({ allowed: true }));
    return gate(input).then(decideWrite, () => ({
      decision: 'reject_once',
      optionId: null,
      reason: 'hook_gate_failed',
    }));
  }

  private forwardToParent(
    input: ApprovalRequestInput,
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const { runId, threadId, turnId } = this.scope;
    const requestId = `apr-sub-${runId}-${randomUUID()}`;
    this.ownRequestIds.add(requestId);
    return this.parent.requestApproval(
      {
        requestId,
        threadId,
        turnId,
        sessionId: `subagent:${runId}`,
        toolCallId: `subagent:${runId}:${input.toolCallId}`,
        toolKey: input.toolKey,
        title: `Subagent: ${input.title}`,
        toolKind: input.toolKind,
        ...(input.permissionCall ? { permissionCall: input.permissionCall } : {}),
        ...(input.forceAsk ? { forceAsk: true } : {}),
        ...(input.reads ? { reads: true } : {}),
      },
      {
        onRequested: (record) => callbacks?.onRequested?.(record),
        onResolved: (id, resolution) => {
          this.ownRequestIds.delete(id);
          callbacks?.onResolved?.(id, resolution);
        },
      },
    );
  }

  override resolveRequest(
    requestId: string,
    decision: ApprovalDecision,
    threadId?: string,
  ): ReturnType<ApprovalPolicyEngine['resolveRequest']> {
    if (!this.ownRequestIds.has(requestId)) return { ok: false, code: 'not_found' };
    return this.parent.resolveRequest(requestId, decision, threadId);
  }

  /**
   * Cancels one of this child's own forwarded requests on the parent engine that holds it (an ACP
   * read / terminal / write gate cancelled by the harness). Ids the child does not own (a
   * sibling's or the parent's) are left alone and answer `false`.
   */
  override cancelRequest(
    requestId: string,
    reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop',
  ): boolean {
    if (!this.ownRequestIds.has(requestId)) return false;
    this.ownRequestIds.delete(requestId);
    return this.parent.cancelRequest(requestId, reason);
  }

  override cancelAllPending(reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop'): number {
    // Requests still inside the async gate are refused when it settles (see `requestApproval`); a
    // later adapter (a fallback candidate) sharing this scope starts under the new epoch.
    this.cancelEpoch += 1;
    let count = 0;
    for (const requestId of [...this.ownRequestIds]) {
      if (this.parent.cancelRequest(requestId, reason)) count += 1;
      this.ownRequestIds.delete(requestId);
    }
    return count;
  }
}

/** Max claims a `subagent.spawn` / dispatch may carry (mirrors the wire `claimFilePaths.max(64)`). */
const MAX_SUBAGENT_CLAIMS = 64;

/**
 * Whole-repository claim set for a user-dispatched write subagent: every top-level entry except
 * `.git` (directory prefixes claim everything below them). `undefined` when the root cannot be
 * read or has more than `MAX_SUBAGENT_CLAIMS` entries.
 */
async function wholeRepoClaims(root: string): Promise<readonly string[] | undefined> {
  const entries = await readdir(root).catch(() => null);
  if (!entries) return undefined;
  const claims = entries.filter((name) => name !== '.git' && name.trim() !== '').sort();
  if (claims.length === 0 || claims.length > MAX_SUBAGENT_CLAIMS) return undefined;
  return claims;
}

/** Terminal `failed` run state pushed when a user dispatch is refused before its run started. */
function refusedDispatchRun(input: {
  readonly runId: string;
  readonly profile: SubagentProfile;
  readonly threadId: string;
  readonly turnId: string;
  readonly summary: string;
}): SubagentRunState {
  const now = Date.now();
  return {
    runId: input.runId,
    profileId: input.profile.id,
    profileName: input.profile.name,
    roleKind: inferSubagentRoleKind(input.profile),
    parentThreadId: input.threadId,
    parentTurnId: input.turnId,
    status: 'failed',
    currentStep: 1,
    totalSteps: 1,
    steps: [{ index: 1, label: 'Start', status: 'failed', summary: input.summary.slice(0, 400) }],
    returnEnvelope: input.summary.slice(0, 1200),
    startedAt: now,
    finishedAt: now,
  };
}

/** Who a subagent runs for: a bridge-authenticated parent turn or a user `/spawn:` dispatch. */
interface SubagentParentContext {
  readonly threadId: string;
  /** Parent turn id (UUID); a dispatch uses a fresh synthetic UUID. */
  readonly turnId: string;
  readonly parentHarnessId: string;
  readonly permission: PermissionLevel | null;
  readonly presetId: PresetId;
  readonly worktreeRoot: string;
  readonly distro?: string;
  readonly activeSkillPaths?: readonly string[];
  readonly approvals: ApprovalPolicyEngine;
  /** The user typed `/spawn:`, so starting it needs no approval. */
  readonly startedByUser?: boolean;
  /** False once the parent ended (bridge token revoked); checked before launching the child. */
  readonly isActive: () => boolean;
}

interface SubagentSpawnOutcome {
  readonly ok: boolean;
  readonly runId?: string;
  readonly status: 'completed' | 'failed' | 'cancelled' | 'refused';
  readonly summary: string;
  readonly errorCode?: string;
  readonly returnTokens?: number;
}

/** ACP tool kinds that change files on disk (Auto-Verify mutation tracking). */
const MUTATING_TOOL_KINDS: ReadonlySet<string> = new Set(['edit', 'delete', 'move']);

/** ACP tool kinds that write a mock file (auto-open preview trigger). */
const MOCK_WRITE_TOOL_KINDS: ReadonlySet<string> = new Set(['edit']);

interface ActiveTurnState {
  readonly threadId: string;
  readonly turnId: string;
  readonly presetId: PresetId;
  readonly route: Route;
  readonly harnessId: string | null;
  /** Canonical worktree root (`canonicalWorktreeKey`), used to prevent rewind overlap. */
  readonly worktreeRootKey?: string;
  /** Lowercase WSL distro when realpath resolution failed for this turn's root. */
  readonly unresolvedWslDistro?: string;
  readonly adapter: AdapterContract;
  readonly approvals?: ApprovalPolicyEngine;
  readonly chunks: Uint8Array[];
  readonly thoughtChunks: Uint8Array[];
  totalBytes: number;
  thoughtTotalBytes: number;
  committedByteEnd: number;
  thoughtCommittedByteEnd: number;
  thoughtSeq: number;
  committedSeq: string | null;
  stopRequested: boolean;
  finished: boolean;
  flushTimer?: ReturnType<typeof setInterval>;
  displayTimer?: ReturnType<typeof setInterval>;
  flushChain: Promise<void>;
  done: Promise<void>;
  tailStartByte: number;
  tailBytes: Uint8Array;
  thoughtTailStartByte: number;
  thoughtTailBytes: Uint8Array;
  /** Aborted on stop/switch/shutdown and when the turn ends: cancels GenUI MCP calls and cards. */
  readonly abortController: AbortController;
  /** Aborted on stop/switch/shutdown only: cancels a running `Stop` Auto-Verify command. */
  readonly verifyAbort: AbortController;
  /** True once this turn wrote workspace files (brokered write or a completed edit/delete/move tool). */
  didMutateFiles: boolean;
}

/**
 * Late-bound GenUI patch sink of one turn: set once the turn's `ui_spec_patch` pipeline (16 ms
 * batch) exists, cleared when it ends. MCP `genui.bridge.call` and ACP elicitations emit through it.
 */
interface GenUiTurnSink {
  emit?: (patch: UiSpecPatch) => void;
}

/**
 * A non-rewind claim on a worktree root (and, for `launch`, on a thread) that rewinds must wait
 * for or refuse on: a turn between admission and active registration (`launch`), a finished
 * turn whose adapter/broker teardown is still running (`settle`, `settled` resolves when done),
 * and a write-role subagent run (`subagent`). Holds never block other turn launches.
 */
interface WorktreeHold {
  readonly kind: 'launch' | 'settle' | 'subagent';
  /** Canonical root key (`canonicalWorktreeKey`). */
  readonly key?: string;
  /** Lowercase WSL distro when realpath resolution failed for this hold's root. */
  readonly unresolvedWslDistro?: string;
  readonly threadId?: string;
  readonly settled?: Promise<void>;
}

/**
 * A self-heal retry of turn `origin` waiting for its verifier to exit. It carries its own origin
 * so a cancellation suppresses exactly that turn's retry, never a later turn's work.
 */
interface PendingSelfHeal {
  readonly threadId: string;
  readonly origin: { readonly turnId: string; readonly presetId: PresetId };
  readonly attempt: number;
  cancelled: boolean;
}

/** Longest a rewind waits for an overlapping finished turn's adapter teardown before refusing. */
const REWIND_SETTLE_WAIT_MS = 10_000;

/**
 * Longest the Auto-Verify gate waits for the finished turn's workspace writers (adapter teardown,
 * incl. brokered terminals that survived it) to exit before verification is reported unavailable.
 */
const AUTO_VERIFY_WRITER_WAIT_MS = 10_000;

/** `true` once `p` settles within `ms`; `false` on timeout or when `signal` aborts first. */
function settledWithin(p: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const done = (value: boolean): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = (): void => done(false);
    const timer = setTimeout(() => done(false), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    // A rejected teardown does not confirm the writers exited.
    p.then(
      () => done(true),
      () => done(false),
    );
  });
}

/** GenUI scope of a `usagii-subagents` bridge token (absent = the token carries no GenUI tools). */
interface GenUiBridgeScope {
  readonly tools: ReadonlySet<string>;
  /** The parent turn's abort signal. */
  readonly signal: AbortSignal;
  readonly sink: GenUiTurnSink;
}

function concatTail(
  prevTail: Uint8Array,
  prevStart: number,
  chunk: Uint8Array,
  newTotal: number,
): { tailStartByte: number; tailBytes: Uint8Array } {
  const combined = new Uint8Array(prevTail.length + chunk.length);
  combined.set(prevTail, 0);
  combined.set(chunk, prevTail.length);
  if (combined.length <= DISPLAY_TAIL_BYTES) {
    return { tailStartByte: prevStart, tailBytes: combined };
  }
  const trim = combined.length - DISPLAY_TAIL_BYTES;
  // Advance trim forward past UTF-8 continuation bytes so the tail stays valid UTF-8.
  let alignedTrim = trim;
  while (alignedTrim < combined.length) {
    const byte = combined[alignedTrim];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    alignedTrim += 1;
  }
  return {
    tailStartByte: newTotal - (combined.length - alignedTrim),
    tailBytes: combined.subarray(alignedTrim).slice(),
  };
}

function sliceValidUtf8Window(
  buf: Uint8Array,
  relStart: number,
  maxBytes: number,
): { text: string; byteEndRel: number } {
  let start = Math.max(0, Math.min(relStart, buf.length));
  while (start > 0 && start < buf.length) {
    const byte = buf[start];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    start -= 1;
  }
  let end = Math.min(buf.length, start + maxBytes);
  while (end > start && end < buf.length) {
    const byte = buf[end];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    end -= 1;
  }
  return {
    text: Buffer.from(buf.subarray(start, end)).toString('utf8'),
    byteEndRel: end,
  };
}

function parseChecklistItemsFromText(
  text: string,
): Array<{ itemId: string; label: string; checked: boolean }> {
  const items: Array<{ itemId: string; label: string; checked: boolean }> = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (!match?.[2]) continue;
    const label = match[2].trim().slice(0, 256);
    if (!label) continue;
    const itemId = `chk-${items.length + 1}`;
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    items.push({ itemId, label, checked: match[1] !== ' ' });
    if (items.length >= 16) break;
  }
  return items;
}

function defaultFetchImpl(
  url: string,
  init?: Record<string, unknown>,
): Promise<OpenRouterFetchResponse> {
  return globalThis.fetch(url, init as RequestInit).then((res) => {
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    return {
      ok: res.ok,
      status: res.status,
      headers,
      body: res.body,
    };
  });
}

function seedFromUuid(id: string): number {
  let acc = 2166136261;
  for (let i = 0; i < id.length; i++) {
    acc ^= id.charCodeAt(i);
    acc = Math.imul(acc, 16777619) >>> 0;
  }
  return acc || 1;
}

function toWireCode(error: unknown): { code: string; message: string } {
  if (error instanceof DurableChatError || error instanceof DbError) {
    return { code: error.code, message: error.code };
  }
  return { code: 'worker_failed', message: 'chat operation failed' };
}

export type DurableInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'thread.create'
      | 'thread.open'
      | 'thread.send'
      | 'turn.stop'
      | 'turn.retry'
      | 'checklist.toggle'
      | 'turn.display.get'
      | 'thread.archive'
      | 'thread.delete'
      | 'thread.pin'
      | 'thread.list'
      | 'thread.filter.set'
      | 'thread.filter.get'
      | 'search.query'
      | 'message.parts.get'
      | 'attachment.read'
      | 'grant.issue'
      | 'grant.revoke'
      | 'checklist.get'
      | 'turn.split'
      | 'blob.put'
      | 'blob.get'
      | 'direct.route.status.get'
      | 'harness.list'
      | 'harness.custom.upsert'
      | 'harness.custom.remove'
      | 'thread.worktree.set'
      | 'harness.switch'
      | 'approval.list'
      | 'approval.respond'
      | 'turn.rewind'
      | 'turn.rewind.symbol'
      | 'queue.list'
      | 'queue.cancel'
      | 'queue.promote'
      | 'checkpoint.list'
      | 'subagent.list'
      | 'subagent.abort'
      | 'subagent.spawn'
      | 'subagents.settings.get'
      | 'subagents.settings.set'
      | 'subagent.dispatch'
      | 'subagents.repoAgents.scan'
      | 'subagents.repoAgents.import'
      | 'usage.settings.get'
      | 'usage.settings.set'
      | 'hotkeys.settings.get'
      | 'hotkeys.settings.set'
      | 'project.settings.get'
      | 'project.settings.set'
      | 'thread.title.set'
      | 'titles.settings.get'
      | 'titles.settings.set'
      | 'clipboard.inspectError'
      | 'clipboard.dismissError'
      | 'recap.get'
      | 'recap.dismiss'
      | 'ui_interaction_submit'
      | 'genui.bridge.call'
      | 'sidechat.bridge.call'
      | 'browser.bridge.call'
      | 'mock_preview.server.get';
  }
>;

export const DURABLE_INBOUND_TYPES = new Set<string>([
  'thread.create',
  'thread.open',
  'thread.send',
  'turn.stop',
  'turn.retry',
  'checklist.toggle',
  'turn.display.get',
  'thread.archive',
  'thread.delete',
  'thread.pin',
  'thread.list',
  'thread.filter.set',
  'thread.filter.get',
  'search.query',
  'message.parts.get',
  'attachment.read',
  'grant.issue',
  'grant.revoke',
  'checklist.get',
  'turn.split',
  'blob.put',
  'blob.get',
  'direct.route.status.get',
  'harness.list',
  'harness.custom.upsert',
  'harness.custom.remove',
  'thread.worktree.set',
  'harness.switch',
  'approval.list',
  'approval.respond',
  'ui_interaction_submit',
  'turn.rewind',
  'turn.rewind.symbol',
  'queue.list',
  'queue.cancel',
  'queue.promote',
  'checkpoint.list',
  'subagent.list',
  'subagent.abort',
  'subagent.spawn',
  'subagents.settings.get',
  'subagents.settings.set',
  'subagent.dispatch',
  'subagents.repoAgents.scan',
  'subagents.repoAgents.import',
  'usage.settings.get',
  'usage.settings.set',
  'hotkeys.settings.get',
  'hotkeys.settings.set',
  'project.settings.get',
  'project.settings.set',
  'thread.title.set',
  'titles.settings.get',
  'titles.settings.set',
  'clipboard.inspectError',
  'clipboard.dismissError',
  'recap.get',
  'recap.dismiss',
  'genui.bridge.call',
  'sidechat.bridge.call',
  'browser.bridge.call',
  'mock_preview.server.get',
]);

/** Drops the oldest entry once `map` holds more than `max`. */
function evictOldest(map: Map<string, unknown>, max: number): void {
  if (map.size <= max) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** In-memory usage rail store for services constructed without a SQLite-backed worker (test doubles). */
function createMemoryUsageRailStore(): AsyncUsageRailStore {
  let state: UsageRailSettingsState | null = null;
  return {
    async getSettings() {
      return state ?? { settings: { version: 1, order: [], hidden: [] }, isDefault: true };
    },
    async saveSettings(settings) {
      state = { settings, isDefault: false };
      return settings;
    },
  };
}

/** In-memory hotkey overrides store for services constructed without a SQLite-backed worker (test doubles). */
function createMemoryHotkeySettingsStore(): AsyncHotkeySettingsStore {
  let state: HotkeySettingsState | null = null;
  return {
    async getSettings() {
      return state ?? { settings: { version: 1, overrides: {} }, isDefault: true };
    },
    async saveSettings(settings) {
      state = { settings, isDefault: false };
      return settings;
    },
  };
}

/**
 * Production M2 durable chat engine orchestrator backed by SqliteWorkerClient,
 * DiskBlobStore, FTS5 search, 16ms DisplayController + 2s incremental commits,
 * and a memory-only per-provider key store (endpoint launches + background compactor).
 */
export function classifyTurnError(err: unknown): { errorCode: string; errorMessage: string } {
  const msg = err instanceof Error ? err.message : '';
  if (
    err instanceof AcpAuthRequiredError ||
    /\b(api[_ -]?key|invalid[_ -]?key|expired[_ -]?(api[_ -]?key|token|credential)|unauthorized|authentication[_ -]?(failed|required)|(?:http|status)\s*(?:401|403))\b/i.test(
      msg,
    )
  ) {
    return {
      errorCode: 'auth_expired',
      errorMessage:
        'API key expired or invalid. Update your credentials in Settings → Providers or re-authenticate this harness.',
    };
  }
  // A plan's own limit, such as "You've hit your 5-hour limit · resets 6am".
  if (/\b(?:hit|reached|exceeded) your\b.{0,40}\blimit\b|\busage limit\b/i.test(msg)) {
    const resets = /\bresets\s+([\w:,()/ ]{1,60})/i.exec(msg)?.[1]?.trim();
    return {
      errorCode: 'rate_limited',
      errorMessage: `You reached your plan's usage limit.${resets ? ` It resets ${resets}.` : ''} You can go on with another harness or model.`,
    };
  }
  if (/\b(rate[_ -]?limit|429)\b/i.test(msg)) {
    return {
      errorCode: 'rate_limited',
      errorMessage: 'Provider rate limit reached. Wait a moment or switch to another model.',
    };
  }
  if (/\b(timeout|timed out)\b/i.test(msg)) {
    return {
      errorCode: 'timeout',
      errorMessage: 'The request timed out before the model finished responding.',
    };
  }
  if (err instanceof AcpConnectionClosedError) {
    return {
      errorCode: 'connection_closed',
      errorMessage: 'The harness process exited unexpectedly before completing the turn.',
    };
  }
  return {
    errorCode: 'adapter_failed',
    errorMessage:
      'The model request failed before completing. Check your provider credentials or try again.',
  };
}

/** The error in one short line for the engine log, which redacts keys and tokens. */
function describeTurnError(err: unknown): string {
  if (!(err instanceof Error)) return String(err).slice(0, 2_000);
  const data =
    err instanceof AcpRpcError && err.data !== undefined ? ` ${JSON.stringify(err.data)}` : '';
  return `${err.name}: ${err.message}${data}`.slice(0, 2_000);
}

/** @primitive DurableChatService
 * @invariants Adapter launches separate stable instructions from turn context; journal and pins
 * remain durable across harness switches and checkpoint projection changes. The `usagii-subagents`
 * bridge (per-turn token + MCP entry) is offered when the persisted subagent setting `enabled` is
 * `true` (read per turn; a failed read counts as disabled) or the dev override
 * `subagentBridgeEnvOverride` (`USAGII_SUBAGENTS=1`) is set, OR when the turn's GenUI routing
 * (`resolveTurnGenUiRouting`, before the adapter is built) wants GenUI MCP tools; never on WSL
 * turns or without the engine pipe. The token session is scoped to exactly the listed tools;
 * `subagent.spawn` is refused with `subagents_disabled` for GenUI-only bridges and for stale
 * bridges once the master `enableSubagents` switch is off (with the master on and every profile
 * off, a stale bridge gets `profile_disabled` instead), and
 * `genui.bridge.call` runs through the turn's late-bound `ui_spec_patch` sink (16 ms batch) and
 * the coordinator, cancelled by the turn's `AbortController` or the pipe connection closing.
 * ACP form elicitations (and harness-native question paths) become premade Choice/Form cards via
 * `handleTurnElicitation` (`accept` typed content; abort => `cancel`).
 * Subagent children launch via `withTurnArgs` with
 * the profile's model/effort (read-only roles add the read-only args), write children approve
 * through the parent turn (`SubagentApprovalScope`), built-in defaults apply only until settings
 * are saved (`unknown_profile` after), and `worktree` write workers are merged back
 * (`mergeSubagentWorktree`) or kept with their branch when that is unsafe.
 * Rewinds and turns never overlap on a worktree: roots compare by `canonicalWorktreeKey` with
 * ancestor/descendant overlap; a send/retry is admitted (thread + root held) before `startTurn`
 * until its active registration; a rewind reserves the checkpoint and bound roots and refuses
 * while an overlapping turn is active/launching or a write subagent runs, after waiting for
 * overlapping finished turns' adapter teardown; queued follow-ups refused by a rewind go back to
 * the front of the queue and are re-dispatched when it releases.
 * A provider-less ACP turn enforces the enabled setting of a dedicated subscription provider;
 * optional dual-auth presets such as OpenCode Go do not gate the harness's native route.
 * @consumers EnginePipeServer, ContextService, adapter implementations, `main.ts`
 */
/** Saved message parts as they were sent, so a retry keeps its attachments. */
function toPartDescriptors(parts: readonly HydratedMessagePart[]): MessagePartDescriptor[] {
  let caret = 0;
  return parts.flatMap((part): MessagePartDescriptor[] => {
    const label = part.label ?? 'attachment';
    if (part.kind === 'text') {
      if (!part.text) return [];
      caret += part.text.length;
      return [{ kind: 'text', text: part.text }];
    }
    if (part.kind === 'image') {
      const { digest, mediaType, width, height } = part;
      if (!digest || !mediaType || !width || !height) return [];
      return [{ kind: 'image', digest, mediaType, width, height, label }];
    }
    if (!part.refId) return [];
    return [
      {
        kind: 'forge_ref',
        refId: part.refId,
        label,
        resourceKind: part.resourceKind ?? 'issue',
        caret,
      },
    ];
  });
}

export class DurableChatService implements ContextChatDelegate {
  private readonly worker: SqliteWorkerClient;
  private readonly blobStore: DiskBlobStore;
  private readonly principalId: string;
  private readonly profileId: string;
  private readonly flushIntervalMs: number;
  private readonly fakeDefaults: Required<{
    seed: number;
    tokenCount: number;
    tokensPerSec: number;
  }>;
  private readonly projectOverrides: DurableChatOptions['projectOverrides'];
  private readonly agentById: (id: string) => Promise<Agent>;
  private readonly fetchImpl: (
    url: string,
    init?: Record<string, unknown>,
  ) => Promise<OpenRouterFetchResponse>;
  private readonly displayController: DisplayController;
  private readonly mockPreviewServer = new MockPreviewServer({
    onReady: (baseUrl) => {
      this.emitGenUiFrame({
        v: PROTOCOL_VERSION,
        id: `mock-srv-${randomUUID().slice(0, 8)}`,
        type: 'mock_preview.server.ready',
        payload: { baseUrl },
      });
    },
  });
  private readonly activeTurns = new Map<string, ActiveTurnState>();
  /** Canonical worktree roots currently reserved by an in-progress rewind (turn or symbol). */
  private readonly rewindingRoots = new Set<string>();
  /** Unresolved WSL distros held by in-progress rewinds, keyed by rewinding threadId. */
  private readonly rewindingUnresolvedDistros = new Map<string, ReadonlySet<string>>();
  /** Threads currently executing a rewind (blocks concurrent rewinds or turns on that thread). */
  private readonly rewindingThreads = new Set<string>();
  /**
   * Worktree roots with an unfinished legacy-only rewind attempt (pruned once settled), mirrored to
   * `legacyRewindRootsPath` when set so admission survives a restart.
   */
  private readonly legacyRewindRoots = new Set<string>();
  private readonly legacyRewindRootsPath: string | undefined;
  /**
   * True while an existing `legacyRewindRootsPath` cannot be read or parsed: its roots are unknown,
   * so durable rewind admission fails closed and legacy rewinds are refused until a reload succeeds.
   */
  private legacyRewindRootsUnreadable = false;
  /**
   * Pending delayed self-heal callbacks waiting on verifier teardown; cancelled (and suppressed at
   * once, see {@link cancelPendingSelfHeal}) by `abortAll()` or a thread abort.
   */
  private readonly pendingSelfHealDispatches = new Set<PendingSelfHeal>();
  /**
   * Self-heal `thread.send`s dispatched but not yet settled (command id → thread id). While one is
   * in flight (e.g. awaiting its prompt hooks, before it reserves the thread) the thread's queue
   * stays held, so a queued follow-up never takes the thread first. Released when the send settles.
   */
  private readonly selfHealSendsInFlight = new Map<string, string>();
  /**
   * In-flight self-heal sends `abortAll()` cancelled (command ids). Such a send is refused at
   * admission, also when its prompt hooks return after `abortAll()` finished, and is suppressed
   * ({@link suppressSelfHeal}) instead of reported as a failed handoff.
   */
  private readonly cancelledSelfHealSends = new Set<string>();
  /** Non-zero while `abortAll()` is running; blocks new delayed self-heal registration/dispatch. */
  private abortingAllCount = 0;
  /** Launch / settle / subagent worktree holds (see {@link WorktreeHold}), by hold id. */
  private readonly worktreeHolds = new Map<number, WorktreeHold>();
  private nextWorktreeHoldId = 0;
  /** Bumped whenever a rewind releases its reservation (lets a racing queue dispatch retry). */
  private rewindEpoch = 0;
  /** Threads currently executing `thread.worktree.set` (serialized with `beginRewind`). */
  private readonly rebindingThreads = new Set<string>();
  /** User `/spawn:` dispatches starting or running per thread; a delete waits for none. */
  private readonly standaloneDispatches = new Map<string, number>();
  /** Threads a delete is in flight on: nothing new may start there. */
  private readonly deletingThreads = new Set<string>();
  /** Command IDs of queued follow-up sends currently inside `handleCommand` (replayable on busy). */
  private readonly queuedSendCommandIds = new Set<string>();
  /** Queued send command IDs that returned a no-launch replay and need immediate queue continuation. */
  private readonly replayedNoLaunchCommandIds = new Set<string>();
  /**
   * Unlaunched open turns retained for a same-command replay, keyed by send command ID, with the
   * prompt-hook result they were admitted with: the replay reuses it instead of re-running the
   * hooks, so a hook whose rewrite changes between runs cannot make the journal refuse the replay
   * of the admitted turn, nor launch a prompt other than the one `turn.started` recorded. Filled
   * when a queued launch finds the thread busy and when a launch fails after admission (setup).
   * Kept only while the admitted turn can still retry setup: evicted on launch, on retirement, when
   * a new start on the thread closes it (superseded), or when a replay finds it closed.
   */
  private readonly retainedQueuedTurns = new Map<
    string,
    {
      readonly threadId: string;
      readonly turnId: string;
      readonly hooked: { readonly persisted: string; readonly effective: string };
    }
  >();
  /**
   * Abandoned queued sends whose turn is being closed ({@link retireRetainedQueuedTurn}) and whose
   * `finishTurn` has not been confirmed yet, by send command ID. A send with such an id is refused
   * at admission, so the abandoned send can never launch while the close is retried.
   */
  private readonly retiringQueuedTurns = new Map<
    string,
    { readonly threadId: string; readonly turnId: string }
  >();
  /** Delays before each retry of a failed retirement `finishTurn`. */
  private readonly retireRetryDelaysMs: readonly number[] = [250, 1_000, 4_000, 15_000];
  /** Threads whose next queued follow-up waits for a rewind to release its reservation. */
  private readonly deferredQueueThreads = new Set<string>();
  /**
   * Turns this process launched through `thread.send` (bounded, oldest dropped). A replayed send
   * of one of them is a no-op; a replayed send of an open turn not listed here finishes its setup.
   */
  private readonly launchedTurnIds = new Set<string>();
  private noteTurnLaunched(turnId: string): void {
    this.launchedTurnIds.delete(turnId);
    this.launchedTurnIds.add(turnId);
    if (this.launchedTurnIds.size > 4096) {
      const oldest = this.launchedTurnIds.values().next().value;
      if (oldest !== undefined) this.launchedTurnIds.delete(oldest);
    }
  }
  private readonly turnQueueController: TurnQueueController;
  private readonly queueEventListeners = new Set<(event: AgentEvent) => void>();
  private readonly composerMentionResolver: ComposerMentionResolver | undefined;
  private readonly turnQueue = new TurnQueue({
    // Durable mirror of 'queue' follow-ups (migration v22). Fire-and-forget: a failed write never
    // blocks buffering, and the worker may not exist yet in unit fakes.
    put: (item) =>
      this.threadOpQuiet('putQueuedFollowup', {
        itemId: item.id,
        threadId: item.threadId,
        prompt: item.prompt,
        payloadJson: JSON.stringify(item.metadata?.payload ?? null),
        createdAt: item.createdAt,
      }),
    delete: (itemId) => this.threadOpQuiet('deleteQueuedFollowup', { itemId }),
    clear: (threadId) => this.threadOpQuiet('clearQueuedFollowups', { threadId }),
  });
  /** Legacy per-file `.usagii/checkpoints` store: rewind fallback for pre-v30 turns and failed captures. */
  private readonly checkpointStore = new TurnCheckpointStore();
  private readonly checkpointManager: CheckpointManager;
  private extensionHost = new ExtensionHost();
  private readonly acpSessionIds = new Map<string, string>();
  /** Per-harness last known real ACP session id keyed by `threadId + '\u0000' + buildHarnessKey(...)` (D2). */
  private readonly lastAcpSessionByHarness = new Map<string, string>();
  private readonly keyStore: ProviderKeyStore;
  private readonly localCache: LocalCache;
  private readonly tokenCounter: TokenCounter;
  private readonly astLedger: AstWorkingSetLedger;
  private readonly harnessPool: HarnessPool;
  private readonly handoffGitExec: GitExecFn | undefined;
  private readonly recallHistoryRegistry: RecallHistoryRegistry;
  readonly backgroundCommands = new BackgroundCommands();
  private readonly artifactRegistry: EphemeralArtifactRegistry;
  private readonly readHashTracker: SessionReadHashTracker;
  private readonly handoffCompiler: HandoffCompiler;
  private readonly compactor: BackgroundCompactor;
  private readonly subagentOrchestrator: SubagentOrchestrator;
  private readonly usageRailStore: AsyncUsageRailStore;
  private readonly hotkeySettingsStore: AsyncHotkeySettingsStore;
  private readonly projectSettingsStore: AsyncProjectSettingsStore;
  private readonly autoVerifyRunner: AutoVerifyRunner;
  private readonly permissionRulesLoader: NonNullable<DurableChatOptions['permissionRulesLoader']>;
  /**
   * `thread.send` command ids issued for Auto-Verify self-heal turns → their 1-based verify attempt
   * and the worktree key the self-heal turn must be admitted against (`null` = no pin).
   */
  private readonly selfHealAttempts = new Map<
    string,
    { readonly attempt: number; readonly expectedWorktreeRootKey: string | null }
  >();
  private readonly subagentBridgePipeName: string | undefined;
  /** Dev-only force-on (`USAGII_SUBAGENTS=1`); the persisted `enableSubagents` setting gates otherwise. */
  private readonly subagentBridgeEnvOverride: boolean;
  /** Set once a per-turn settings read failed, so the failure is logged only once. */
  private subagentSettingsReadFailureLogged = false;
  /**
   * Per-thread, per-mode approval engines for user `/spawn:` dispatches (no parent turn owns them);
   * merged into `approval.list` / `approval.respond` so a write role's prompts show in the thread
   * without an active `full` dispatch lending auto-approval to a later `ask` dispatch.
   */
  private readonly dispatchApprovals = new Map<
    string,
    Map<ApprovalMode, { readonly engine: ApprovalPolicyEngine; users: number }>
  >();
  private readonly subagentWorktreeLifecycle: DurableChatOptions['subagentWorktreeLifecycle'];
  private readonly browserAgent: BrowserAgentService | undefined;
  private readonly mcp: DurableChatOptions['mcp'];
  private readonly computerUse: DurableChatOptions['computerUse'];
  private readonly settingsTools: DurableChatOptions['settingsTools'];
  private readonly subagentBridgeSessions = new Map<
    string,
    {
      readonly token: string;
      readonly threadId: string;
      readonly turnId: string;
      readonly parentHarnessId: string;
      readonly permission: PermissionLevel | null;
      readonly presetId: PresetId;
      readonly worktreeRoot: string;
      readonly distro?: string;
      readonly activeSkillPaths?: readonly string[];
      readonly approvals: ApprovalPolicyEngine;
      /** False when the token was minted only for GenUI tools: `subagent.spawn` is refused. */
      readonly subagentsEnabled: boolean;
      /** Roles the chat's agent may not spawn. */
      readonly blockedRoles: readonly string[];
      readonly genUi?: GenUiBridgeScope;
      readonly sideChatTools?: ReadonlySet<SideChatBridgeToolName>;
      readonly browser?: {
        readonly tools: ReadonlySet<BrowserBridgeToolName>;
        readonly signal: AbortSignal;
      };
    }
  >();
  private displayBatchSeq = 0;
  private readonly registry: HarnessRegistry;
  private readonly wslHarnesses: DurableChatOptions['wslHarnesses'];
  private readonly endpointFolder: string;
  private registryHydrated: Promise<void> | undefined;
  private readonly switchingThreads = new Set<string>();
  private readonly approvalMode: ApprovalMode;
  private readonly approvalTimeoutMs: number | undefined;
  private readonly defaultWorktreeRoot: string | undefined;
  /** Inline shell runs pending for the next prompt; attached in `main.ts` after construction. */
  private inlineShellPrompts: InlineShellPromptSource | undefined;
  private readonly lastStaticPrefixes = new Map<string, string>();
  private readonly resolveContextRules: DurableChatOptions['resolveContextRules'];
  private readonly acpBaseEnv: Readonly<Record<string, string | undefined>> | undefined;
  private readonly processRunner: ProcessRunner | undefined;
  private readonly acpAdapterFactory: DurableChatOptions['acpAdapterFactory'];
  private readonly clipboardErrors: ClipboardErrorDetector;
  private readonly worktreeStatus: WorktreeStatusReader;
  /** Renames an ACP agent has not heard yet (its process only lives during a turn). */
  private readonly pendingAgentTitles = new Map<string, string>();
  /** The last title each live agent was offered, so a refusal is not repeated on every event. */
  private readonly offeredAgentTitles = new WeakMap<AdapterContract, string>();
  /** Turn id → whether its low-confidence draft title was stored. */
  private readonly lowConfidenceTitles = new Map<string, Promise<boolean>>();
  private readonly planAccess: DurableChatOptions['planAccess'];
  private readonly lifecycle: DurableChatLifecycle | undefined;
  private readonly lifecycleObservers = new Set<DurableChatLifecycle>();
  private readonly genUiCoordinator = new GenUiInteractionCoordinator({
    onPending: (threadId, question) =>
      this.notifyLifecycle((l) => l.onQuestionPending?.(threadId, question)),
  });
  private readonly genUiListeners = new Set<(msg: Message) => void>();
  private readonly turnGenUiMeta = new Map<
    string,
    {
      readonly effectiveTier: UiCapabilityTier;
      readonly degradedReason?: 'acp_guided_tools_unbridged';
    }
  >();
  private genUiFrameSeq = 0;

  constructor(options: DurableChatOptions) {
    this.worker = options.worker;
    this.lifecycle = options.lifecycle;
    this.blobStore = options.blobStore;
    this.browserAgent = options.browserAgent;
    this.mcp = options.mcp;
    this.computerUse = options.computerUse;
    this.settingsTools = options.settingsTools;
    this.principalId = options.principalId;
    this.profileId = options.profileId;
    this.registry = options.registry ?? new HarnessRegistry();
    this.wslHarnesses = options.wslHarnesses;
    this.endpointFolder = options.endpointFolder ?? join(tmpdir(), 'usagii-endpoints');
    this.approvalMode = options.approvalMode ?? 'ask';
    this.approvalTimeoutMs = options.approvalTimeoutMs;
    this.defaultWorktreeRoot = options.defaultWorktreeRoot;
    this.legacyRewindRootsPath = options.legacyRewindRootsPath;
    this.loadLegacyRewindRoots();
    this.resolveContextRules = options.resolveContextRules;
    this.acpBaseEnv = options.acpBaseEnv;
    this.processRunner = options.processRunner;
    this.planAccess = options.planAccess;
    this.keyStore = options.keyStore ?? new ProviderKeyStore();
    this.localCache =
      options.localCache ?? new LocalCache({ backend: createWorkerCacheBackend(this.worker) });
    this.tokenCounter = new TokenCounter();
    this.astLedger = new AstWorkingSetLedger({
      cache: this.localCache,
      tokenCounter: this.tokenCounter,
    });
    this.harnessPool = options.harnessPool ?? new HarnessPool({ maxWarm: 2 });
    this.handoffGitExec = options.handoffGitExec;
    this.checkpointManager =
      options.checkpointManager ??
      new CheckpointManager({
        store: this.defaultCheckpointStore(),
        onEvent: (event) => this.journalCheckpointEvent(event),
      });
    this.recallHistoryRegistry = new RecallHistoryRegistry();
    this.artifactRegistry = new EphemeralArtifactRegistry();
    this.readHashTracker = options.readHashTracker ?? new SessionReadHashTracker();
    this.subagentBridgePipeName = options.subagentBridgePipeName;
    this.subagentBridgeEnvOverride = options.subagentBridgeEnvOverride ?? false;
    this.subagentWorktreeLifecycle = options.subagentWorktreeLifecycle;
    this.subagentOrchestrator =
      options.subagentOrchestrator ??
      new SubagentOrchestrator({
        store:
          typeof (this.worker as { subagentOp?: unknown }).subagentOp === 'function'
            ? createWorkerSubagentStore(this.worker)
            : undefined,
        leases: 'leaseOp' in this.worker ? createWorkerLeaseClient(this.worker) : undefined,
      });
    this.subagentOrchestrator.subscribeUpdates((run) => this.emitSubagentUpdate(run));
    this.usageRailStore =
      options.usageRailStore ??
      (typeof (this.worker as { usageRailOp?: unknown }).usageRailOp === 'function'
        ? createWorkerUsageRailStore(this.worker)
        : createMemoryUsageRailStore());
    this.hotkeySettingsStore =
      options.hotkeySettingsStore ??
      (typeof (this.worker as { hotkeySettingsOp?: unknown }).hotkeySettingsOp === 'function'
        ? createWorkerHotkeySettingsStore(this.worker)
        : createMemoryHotkeySettingsStore());
    this.projectSettingsStore =
      options.projectSettingsStore ??
      (typeof (this.worker as { projectSettingsOp?: unknown }).projectSettingsOp === 'function'
        ? createWorkerProjectSettingsStore(this.worker)
        : createMemoryProjectSettingsStore());
    this.autoVerifyRunner =
      options.autoVerifyRunner ??
      new AutoVerifyRunner({
        exec: createProcessRunnerExec(options.processRunner, options.acpBaseEnv ?? process.env),
      });
    this.permissionRulesLoader =
      options.permissionRulesLoader ??
      ((i) => loadPermissionRules({ worktreeRoot: i.worktreeRoot }));
    this.handoffCompiler = new HandoffCompiler({
      astLedger: this.astLedger,
      localCache: this.localCache,
      tokenCounter: this.tokenCounter,
      harnessPool: this.harnessPool,
      onCrossHarnessSwitch: (tid) => {
        this.recallHistoryRegistry.markCrossHarnessSwitch(tid);
        this.readHashTracker.invalidateThread(tid, 'harness_switch');
      },
    });
    this.projectOverrides = options.projectOverrides;
    this.agentById =
      options.agent ?? ((id: string): Promise<Agent> => Promise.resolve(builtinAgent(id)));
    this.fetchImpl = options.fetchImpl ?? defaultFetchImpl;
    this.compactor = new BackgroundCompactor({
      projectSettings: async (app, threadId) =>
        (await this.projectOverrides?.contextSettings(app, await this.chatRoot({ threadId }))) ??
        app,
      worker: this.worker,
      keyStore: this.keyStore,
      localCache: this.localCache,
      tokenCounter: this.tokenCounter,
      astLedger: this.astLedger,
      handoffCompiler: this.handoffCompiler,
      readThreadRows: (tid) => this.readAllThreadRows(tid),
      readChecklist: (tid, rows) => this.loadLatestChecklist(tid, rows),
      onCompactionCut: (tid) => {
        this.recallHistoryRegistry.markCompacted(tid);
        this.artifactRegistry.clearThread(tid);
        this.readHashTracker.invalidateThread(tid, 'compacted');
      },
      onCompacted: async (threadId, turnId, sourceTokens, tokens, details) => {
        const id = `compact:${turnId}`;
        const summary = details ? capCompactionSummary(details.summaryMd) : null;
        await this.worker.acpOp('appendAcpEvent', {
          principalId: this.principalId,
          threadId,
          turnId,
          presetId: 'builder',
          kind: 'context_compacted',
          eventId: id,
          idempotencyKey: id,
          payload: {
            v: AGENT_EVENT_VERSION,
            kind: 'context_compacted',
            threadId,
            turnId,
            sourceTokens,
            tokens,
            ...(summary
              ? {
                  summaryMd: summary.text,
                  ...(summary.truncated ? { summaryTruncated: true } : {}),
                }
              : {}),
            ...(details
              ? {
                  stage: details.stage,
                  ...(details.modelUsed ? { modelUsed: details.modelUsed.slice(0, 256) } : {}),
                  ...(details.failedModel
                    ? { failedModel: details.failedModel.slice(0, 256) }
                    : {}),
                  manual: details.manual,
                }
              : {}),
          },
        });
      },
      onCompactionState: (threadId, state, manual, summaryMd) => {
        this.emitCompactionState(threadId, state, manual, summaryMd);
      },
      getWorktreeRoot: async (tid) => {
        const binding = await this.worker
          .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: tid })
          .catch(() => null);
        return binding?.rootPath ?? this.defaultWorktreeRoot;
      },
      fetchImpl: this.fetchImpl,
      writeWithHarness: (choice, input, onPartial) =>
        this.writeWithHarness(choice, input, onPartial),
    });
    this.acpAdapterFactory = options.acpAdapterFactory;
    this.clipboardErrors = new ClipboardErrorDetector({ tokenCounter: this.tokenCounter });
    this.worktreeStatus = new WorktreeStatusReader(this.handoffGitExec);
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.fakeDefaults = {
      seed: options.fakeAdapterDefaults?.seed ?? 42,
      tokenCount: options.fakeAdapterDefaults?.tokenCount ?? 24,
      tokensPerSec: options.fakeAdapterDefaults?.tokensPerSec ?? 120,
    };
    this.displayController = new DisplayController({
      intervalMs: 16,
      maxQueueBytes: DISPLAY_TAIL_BYTES,
      onBatch: (batch) => {
        this.displayBatchSeq = batch.batch;
        for (const d of batch.deltas) {
          options.onDisplayPush?.(d.streamId, d.byteStart + Buffer.byteLength(d.text, 'utf8'));
        }
      },
    });
    this.turnQueue.setOnChange((threadId) => {
      this.emitQueueUpdated(threadId);
    });
    this.composerMentionResolver = options.composerMentionResolver;
    this.turnQueueController = new TurnQueueController({
      queue: this.turnQueue,
      isTurnActive: (threadId) => this.isTurnActive(threadId),
      emit: (event) => {
        for (const listener of this.queueEventListeners) {
          try {
            listener(event);
          } catch {
            // Observers never break turn execution.
          }
        }
      },
      dispatch: (item) => this.dispatchQueuedItem(item),
      // Every dispatch, the one a settling turn makes included, keeps the rewind and
      // Auto-Verify holds: a follow-up never starts ahead of a pending self-heal.
      canDispatch: (threadId) => this.queuedTurnMayDispatch(threadId),
    });
  }

  private harnessSessionRecordKey(
    threadId: string,
    identity: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>,
  ): string {
    return `${threadId}\u0000${buildHarnessKey(identity)}`;
  }

  private getLastAcpSession(
    threadId: string,
    identity: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>,
  ): string | undefined {
    return this.lastAcpSessionByHarness.get(this.harnessSessionRecordKey(threadId, identity));
  }

  private recordLastAcpSession(
    threadId: string,
    identity: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>,
    sessionId: string,
  ): void {
    const key = this.harnessSessionRecordKey(threadId, identity);
    if (this.lastAcpSessionByHarness.size >= 128 && !this.lastAcpSessionByHarness.has(key)) {
      const oldestKey = this.lastAcpSessionByHarness.keys().next().value;
      if (oldestKey !== undefined) {
        this.lastAcpSessionByHarness.delete(oldestKey);
      }
    }
    this.lastAcpSessionByHarness.delete(key);
    this.lastAcpSessionByHarness.set(key, sessionId);
  }

  /**
   * Resolves a resumable warm entry for `target` only when `target.route === 'acp'`, the pooled
   * session id is non-synthetic (not `warm-*`), and it matches the real recorded ACP session id
   * for `(threadId, target)` (D3). Otherwise returns `null` to force lean snapshot replay.
   */
  private resolveWarmTargetSession(
    threadId: string,
    target: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>,
  ): WarmHarnessSession | null {
    if (target.route !== 'acp') return null;
    const entry = this.harnessPool.getWarmSession(threadId, buildHarnessKey(target));
    if (!entry) return null;
    if (!this.isResumableWarmSession(threadId, target, entry.sessionId)) return null;
    return entry;
  }

  private isResumableWarmSession(
    threadId: string,
    identity: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'>,
    warmSessionId: string | undefined,
  ): boolean {
    if (!warmSessionId || warmSessionId.startsWith('warm-')) return false;
    return this.getLastAcpSession(threadId, identity) === warmSessionId;
  }

  /**
   * Marks any open turns left behind by a prior crash as stopped/needsReview, then deletes side
   * threads a quit or crash left behind (untouched for `SIDE_THREAD_SWEEP_AGE_MS`, so an engine
   * restart under a live window never takes a side chat in use).
   */
  async recover(): Promise<number> {
    const recovered = await this.worker.turn<number>('recoverOpenTurns', this.principalId);
    try {
      await this.worker.threadOp<number>('sweepSideThreads', {
        principalId: this.principalId,
        olderThan: Date.now() - SIDE_THREAD_SWEEP_AGE_MS,
      });
    } catch (error) {
      // Cleanup only: a failed sweep leaves hidden side threads for the next start.
      console.error('[durable-chat] side thread sweep failed', error);
    }
    await this.restoreQueuedFollowups();
    return recovered;
  }

  /** Lets `thread.send` put a thread's pending inline shell runs into the next user turn. */
  attachInlineShellPrompts(source: InlineShellPromptSource): void {
    this.inlineShellPrompts = source;
  }

  /**
   * Where and under which rules an inline shell command for `threadId` runs: the thread's bound
   * worktree (else the engine default), its WSL distro, and the declarative permission rules the
   * thread's turns use.
   */
  async resolveInlineShellContext(threadId: string): Promise<{
    readonly worktreePath: string | null;
    readonly wslDistro: string | undefined;
    readonly permissionRules: readonly ToolPermissionRule[];
    readonly projectEnv: Readonly<Record<string, string>>;
  }> {
    const binding = await this.worker.acpOp<WorktreeBinding | null>('getThreadWorktree', {
      threadId,
    });
    const worktreePath = binding?.rootPath ?? this.defaultWorktreeRoot ?? null;
    return {
      worktreePath,
      wslDistro: binding?.distro ?? undefined,
      permissionRules: this.loadTurnPermissionRules(worktreePath),
      projectEnv: await this.projectEnv(worktreePath),
    };
  }

  /** Appends a finished, masked inline shell run to the thread's journal (thread-level row). */
  async persistInlineShellRun(run: InlineShellRun): Promise<void> {
    await this.worker.threadOp('appendInlineShellRun', {
      principalId: this.principalId,
      threadId: run.threadId,
      runId: run.runId,
      payload: run,
    });
  }

  /** Stores (or replaces) one provider's key in memory only. */
  installProviderKey(providerId: string, keyBytes: Uint8Array): boolean {
    return this.keyStore.set(providerId, keyBytes);
  }

  /** Stages a GenUI credential received exclusively on the private pipe. */
  stageGenUiSecret(ref: string, bytes: Uint8Array): boolean {
    return this.genUiCoordinator.stageSecret(ref, bytes);
  }

  /** Drops one provider's key; true when a key existed. */
  removeProviderKey(providerId: string): boolean {
    return this.keyStore.remove(providerId);
  }

  hasProviderKey(providerId: string): boolean {
    return this.keyStore.has(providerId);
  }

  /** Zeroes every key held by this service (engine shutdown). */
  clearAllKeys(): void {
    this.keyStore.clear();
    this.genUiCoordinator.clearSecrets();
  }
  /**
   * Subscribes to unsolicited outbound v1 frames: 16ms-batched GenUI `ui_spec_patch` and
   * `queue.updated`. Frames are not filtered per thread or subscriber; clients key them by
   * `threadId` and ignore threads they are not showing (single local principal).
   */
  subscribeGenUi(listener: (msg: Message) => void): () => void {
    this.genUiListeners.add(listener);
    return () => {
      this.genUiListeners.delete(listener);
    };
  }

  /** Chats with an agent at work right now. */
  activeTurnCount(): number {
    return this.activeTurns.size;
  }

  activeThreadIds(): string[] {
    return [...this.activeTurns.keys()];
  }

  /** Returns true while a turn is actively executing on `threadId`. */
  isTurnActive(threadId: string): boolean {
    const active = this.activeTurns.get(threadId);
    return Boolean(active && !active.finished);
  }

  /** Best-effort thread op whose failure (or a worker fake without the method) is ignored. */
  private threadOpQuiet(method: string, input: unknown): void {
    void Promise.resolve()
      .then(() => this.worker.threadOp(method, input))
      .catch(() => undefined);
  }

  /**
   * Re-seeds durable `'queue'` follow-ups after a restart and resumes them on idle threads.
   * Called from `recover()`; safe to call when the table is empty or the worker lacks the op.
   */
  private async restoreQueuedFollowups(): Promise<void> {
    const rows = await Promise.resolve()
      .then(() =>
        this.worker.threadOp<
          ReadonlyArray<{
            itemId: string;
            threadId: string;
            prompt: string;
            payloadJson: string;
            createdAt: number;
          }>
        >('listQueuedFollowups', {}),
      )
      .catch(() => [] as const);
    if (!Array.isArray(rows) || rows.length === 0) return;
    const items: QueuedTurnInput[] = [];
    for (const row of rows) {
      let payload: unknown = null;
      try {
        payload = JSON.parse(row.payloadJson);
      } catch {
        payload = null;
      }
      items.push({
        id: row.itemId,
        threadId: row.threadId,
        prompt: row.prompt,
        mode: 'queue',
        createdAt: row.createdAt,
        metadata: { payload },
      });
    }
    // Not dispatched here: at boot provider keys are not installed yet and no client is attached.
    // Restored items resume when their thread is next opened while idle (`thread.open`).
    this.turnQueue.restore(items);
  }

  /** Declarative tool rules for one turn; a loader failure yields no rules (mode policy only). */
  private loadTurnPermissionRules(worktreeRoot: string | null): readonly ToolPermissionRule[] {
    try {
      return this.permissionRulesLoader({ worktreeRoot });
    } catch {
      return [];
    }
  }

  /**
   * `Stop` Auto-Verify completion gate for one finished turn. Appends `auto_verify.result` receipts
   * (`running`, then `passed` / `failed`) to the turn and returns whether the turn must settle as
   * `needs_review` (retries exhausted) and the self-heal prompt to send (if any).
   */
  private async runAutoVerifyGate(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly presetId: PresetId;
    readonly worktreeRoot: string | null;
    readonly distro?: string;
    readonly attempt: number;
    readonly canSelfHeal: boolean;
    readonly didMutateFiles: boolean;
    readonly signal: AbortSignal;
    /**
     * Bounded wait for the turn's workspace writers (adapter teardown, surviving brokered
     * terminals) to exit; `false` = exit not confirmed. Called only when the check will run, before
     * the `running` receipt: an unconfirmed exit reports verification unavailable (`needs_review`)
     * instead of verifying files a writer may still change.
     */
    readonly waitForWriters?: () => Promise<boolean>;
  }): Promise<{
    readonly needsReview: boolean;
    readonly healPrompt: string | null;
    readonly unconfirmedExit?: Promise<void>;
  }> {
    const none = { needsReview: false, healPrompt: null } as const;
    // Self-heal turns (`attempt > 1`) carry forward an outstanding failed verification and must
    // re-run the check even if the self-heal turn made no new file mutations.
    const shouldVerify = input.didMutateFiles || input.attempt > 1;
    if (!input.worktreeRoot || !shouldVerify) return none;
    const { autoVerify } = await this.projectSettingsStore.getSettings(
      (await this.projectOverrides?.owner(input.worktreeRoot)) ?? input.worktreeRoot,
    );
    if (!AutoVerifyRunner.shouldRun(autoVerify, shouldVerify)) return none;
    if (input.waitForWriters && !(await input.waitForWriters())) {
      // A stop during the wait settles as a stop (the caller checks); nothing was verified.
      if (input.signal.aborted) return none;
      // The caller's `settle` hold keeps the worktree held until the writers really exit.
      return this.settleUnavailableAutoVerify(input, 'writers_running');
    }
    const append = (payload: AutoVerifyResultPayload): Promise<unknown> =>
      this.appendAutoVerifyReceipt(input, payload);
    const command = autoVerify.command.trim().slice(0, 1024);
    await append({
      status: 'running',
      passed: false,
      attempt: input.attempt,
      maxRetries: autoVerify.maxRetries,
      command,
      summary: `Verifying: ${command}`.slice(0, 512),
    });
    const outcome = await this.autoVerifyRunner.run({
      config: autoVerify,
      didMutateFiles: shouldVerify,
      attempt: input.attempt,
      worktreeRoot: input.worktreeRoot,
      ...(input.distro ? { distro: input.distro } : {}),
      projectEnv: await this.projectEnv(input.worktreeRoot),
      signal: input.signal,
    });
    const exitHold = outcome.unconfirmedExit ? { unconfirmedExit: outcome.unconfirmedExit } : {};
    if (outcome.status === 'skipped') {
      await append({
        status: 'skipped',
        passed: false,
        attempt: input.attempt,
        maxRetries: autoVerify.maxRetries,
        command,
        summary: 'Verification cancelled',
      });
      return { ...none, ...exitHold };
    }
    const canRetry = input.canSelfHeal && outcome.healPrompt !== undefined;
    const payload: AutoVerifyResultPayload =
      outcome.status === 'failed' && !canRetry
        ? { ...outcome.payload, willRetry: false }
        : outcome.payload;
    await append(payload);
    if (outcome.status === 'passed') return { ...none, ...exitHold };
    return canRetry
      ? { needsReview: false, healPrompt: outcome.healPrompt ?? null, ...exitHold }
      : { needsReview: true, healPrompt: null, ...exitHold };
  }

  /**
   * Runs the `Stop` Auto-Verify gate for a cleanly completed turn and decides how the turn settles:
   * - a stop requested while verifying → `stopped` (the turn is recorded as a requested stop);
   * - a self-heal turn (`attempt > 1`) is re-verified even when it made no further edits, so an
   *   outstanding failure is never left unresolved;
   * - a gate error (settings unreadable, runner threw) → a "verification unavailable" receipt and
   *   `needs_review`, never a silent pass;
   * - the turn's workspace writers (adapter teardown, surviving brokered terminals) must exit first
   *   (`waitForWriters`, bounded by `AUTO_VERIFY_WRITER_WAIT_MS`); an unconfirmed exit is
   *   "verification unavailable" + `needs_review`, and the caller's `settle` hold keeps the
   *   worktree held until the writers exit.
   */
  private async settleAutoVerifyGate(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly presetId: PresetId;
    readonly attempt: number;
    readonly worktreeRoot: string | null;
    readonly distro?: string;
    readonly canSelfHeal: boolean;
    readonly didMutateFiles: boolean;
    readonly signal: AbortSignal;
    readonly isStopRequested: () => boolean;
    readonly waitForWriters?: () => Promise<boolean>;
  }): Promise<{
    readonly stopped: boolean;
    readonly needsReview: boolean;
    readonly healPrompt: string | null;
    readonly unconfirmedExit?: Promise<void>;
  }> {
    const { isStopRequested, ...gateInput } = input;
    let gate: {
      readonly needsReview: boolean;
      readonly healPrompt: string | null;
      readonly unconfirmedExit?: Promise<void>;
    };
    try {
      gate = await this.runAutoVerifyGate({
        ...gateInput,
        didMutateFiles: input.didMutateFiles || input.attempt > 1,
      });
    } catch {
      if (isStopRequested()) return { stopped: true, needsReview: false, healPrompt: null };
      gate = await this.settleUnavailableAutoVerify(input);
    }
    if (isStopRequested()) {
      return {
        stopped: true,
        needsReview: false,
        healPrompt: null,
        ...(gate.unconfirmedExit ? { unconfirmedExit: gate.unconfirmedExit } : {}),
      };
    }
    if (gate.needsReview) {
      this.notifyLifecycle((l) => l.onChecksFailed?.(input.threadId, input.turnId));
    }
    return { stopped: false, ...gate };
  }

  /**
   * Appends one `auto_verify.result` receipt to a turn (best effort, idempotent per status). A
   * `variant` gives a later receipt of the same attempt and status its own stable key (e.g. a
   * refused self-heal launch after a `failed` run), so it is appended after — and displayed over —
   * the original receipt instead of being deduplicated into it; the original row is kept.
   */
  private appendAutoVerifyReceipt(
    turn: { readonly threadId: string; readonly turnId: string; readonly presetId: PresetId },
    payload: AutoVerifyResultPayload,
    variant?: string,
  ): Promise<unknown> {
    const idKey = `av:${turn.turnId.slice(0, 36)}:${payload.attempt}:${payload.status}${variant ? `:${variant}` : ''}`;
    return this.worker
      .acpOp('appendAcpEvent', {
        principalId: this.principalId,
        threadId: turn.threadId,
        turnId: turn.turnId,
        presetId: turn.presetId,
        kind: AUTO_VERIFY_ROW_KIND,
        eventId: `ev-${idKey}`,
        idempotencyKey: idKey,
        payload,
      })
      .catch(() => undefined);
  }

  /**
   * The gate itself failed (settings unreadable, runner threw): the changed files were never
   * verified, so record that and send the turn to review instead of settling it as completed.
   */
  private async settleUnavailableAutoVerify(
    turn: {
      readonly threadId: string;
      readonly turnId: string;
      readonly presetId: PresetId;
      readonly attempt: number;
    },
    cause: 'gate_failed' | 'heal_launch_failed' | 'writers_running' = 'gate_failed',
  ): Promise<{ readonly needsReview: true; readonly healPrompt: null }> {
    await this.appendAutoVerifyReceipt(
      turn,
      {
        status: 'failed',
        passed: false,
        attempt: Math.min(Math.max(turn.attempt, 0), 6),
        maxRetries: 0,
        command: '',
        summary:
          cause === 'heal_launch_failed'
            ? 'Auto-Verify self-heal could not start — needs review'
            : cause === 'writers_running'
              ? 'Auto-Verify could not run: a workspace writer was still running (verification unavailable) — needs review'
              : 'Auto-Verify could not run (verification unavailable) — needs review',
        willRetry: false,
      },
      // The failed run already wrote `av:<turn>:<attempt>:failed` (willRetry: true); a refused
      // self-heal launch needs its own key or the store would keep only that original receipt.
      cause === 'heal_launch_failed' ? 'heal-launch-failed' : undefined,
    );
    return { needsReview: true, healPrompt: null };
  }

  /**
   * A self-heal retry that an abort (`abortAll()`, or a thread abort while it waited for the
   * verifier to exit) suppressed: the turn was recorded completed on the promise of that retry, so
   * record that it will not run (`willRetry: false` receipt under its own key) and settle the turn
   * `needs_review`; follow-ups queued behind it are cancelled like after an explicit stop. The
   * queue is cleared synchronously, at suppression time, before any await: work a later turn
   * queues afterwards is never touched.
   */
  private async suppressSelfHeal(
    threadId: string,
    origin: { readonly turnId: string; readonly presetId: PresetId },
    attempt: number,
  ): Promise<void> {
    this.turnQueue.clear(threadId);
    await this.settleUnavailableAutoVerify(
      { threadId, turnId: origin.turnId, presetId: origin.presetId, attempt },
      'heal_launch_failed',
    );
    await this.worker
      .turn('finishTurn', {
        principalId: this.principalId,
        threadId,
        turnId: origin.turnId,
        commandId: `heal-suppressed:${origin.turnId}`.slice(0, 64),
        status: 'completed',
        needsReview: true,
        reason: 'completed',
        usage: null,
      })
      .catch(() => undefined);
  }

  /**
   * Cancels a delayed self-heal and suppresses it at once ({@link suppressSelfHeal}): its turn's
   * queued follow-ups are cleared now, before a newer turn can be admitted and queue its own work,
   * and the later verifier-exit callback does nothing. Idempotent.
   */
  private cancelPendingSelfHeal(pending: PendingSelfHeal): void {
    if (pending.cancelled) return;
    pending.cancelled = true;
    this.pendingSelfHealDispatches.delete(pending);
    void this.suppressSelfHeal(pending.threadId, pending.origin, pending.attempt).catch(
      () => undefined,
    );
  }

  /**
   * Dispatches turn `origin`'s self-heal once its verifier `teardown` settles, unless cancelled
   * first (`abortAll()`, a thread abort): a cancelled retry was already suppressed at cancel time.
   */
  private scheduleSelfHealAfterTeardown(
    threadId: string,
    origin: { readonly turnId: string; readonly presetId: PresetId },
    attempt: number,
    teardown: Promise<void>,
    dispatch: () => void,
  ): void {
    const pending: PendingSelfHeal = { threadId, origin, attempt, cancelled: false };
    this.pendingSelfHealDispatches.add(pending);
    void teardown.finally(() => {
      if (pending.cancelled) return;
      if (this.abortingAllCount > 0) {
        this.cancelPendingSelfHeal(pending);
        return;
      }
      this.pendingSelfHealDispatches.delete(pending);
      dispatch();
    });
  }

  /**
   * A write subagent's merge-back that applied files to the parent workspace counts as a mutation
   * of the originating parent turn (which made no brokered edit of its own for them), so its
   * Auto-Verify gate runs. Only while that same turn is still the thread's active turn; no-op
   * merges and edits kept on the child branch never reach the parent tree and are not counted.
   */
  private markParentMutatedByMerge(
    threadId: string,
    parentTurnId: string | undefined,
    merged: { readonly status: string; readonly changedFiles: readonly string[] },
  ): void {
    if (merged.status !== 'applied' || merged.changedFiles.length === 0 || !parentTurnId) return;
    const parentTurn = this.activeTurns.get(threadId);
    if (parentTurn?.turnId === parentTurnId) parentTurn.didMutateFiles = true;
  }

  /** Sends an Auto-Verify self-heal follow-up as a fresh `thread.send` with the original controls. */
  private dispatchSelfHealTurn(
    threadId: string,
    origin: {
      readonly turnId: string;
      readonly presetId: PresetId;
      readonly worktreeRootKey: string | null;
    },
    context: NonNullable<Parameters<DurableChatService['launchTurnExecution']>[0]['autoVerify']>,
    prompt: string,
  ): void {
    const id = randomUUID();
    this.selfHealAttempts.set(id, {
      attempt: context.attempt + 1,
      expectedWorktreeRootKey: origin.worktreeRootKey,
    });
    const onHandoffFailed = async (): Promise<void> => {
      try {
        await this.settleUnavailableAutoVerify(
          {
            threadId,
            turnId: origin.turnId,
            presetId: origin.presetId,
            attempt: context.attempt,
          },
          'heal_launch_failed',
        );
        await this.worker
          .turn('finishTurn', {
            principalId: this.principalId,
            threadId,
            turnId: origin.turnId,
            commandId: `${id}:heal-fail`.slice(0, 64),
            status: 'completed',
            needsReview: true,
            // Same shape as a turn that settles `needs_review` on its own finish.
            reason: 'completed',
            usage: null,
          })
          .catch(() => undefined);
      } finally {
        this.dispatchNextQueuedTurn(threadId);
      }
    };
    // Hold the queue from now until this send settles: the pending entry that held it until the
    // verifier exited is already gone, and the send awaits hooks before it reserves the thread.
    this.selfHealSendsInFlight.set(id, threadId);
    void this.handleCommand({
      v: PROTOCOL_VERSION,
      id,
      type: 'thread.send',
      payload: {
        ...context.sendPayload,
        prompt,
        // The user's original parts (images, refs) belong to the original turn only.
        parts: undefined,
        queueMode: undefined,
      },
    })
      .then((reply) => {
        this.selfHealAttempts.delete(id);
        this.selfHealSendsInFlight.delete(id);
        const cancelled = this.cancelledSelfHealSends.delete(id);
        if (reply.type === 'error' && cancelled) {
          // Cancelled by `abortAll()` before admission: suppressed like a delayed self-heal.
          void this.suppressSelfHeal(threadId, origin, context.attempt).catch(() => undefined);
        } else if (reply.type === 'error') {
          // A refused self-heal send must mark the original turn needs_review and not strand queued follow-ups.
          void onHandoffFailed();
        } else if (
          // Launched: the healed turn's end drains the queue. If it already ended while this hold
          // blocked that drain, drain now so the queue never stalls.
          !this.isThreadOccupied(threadId) &&
          !this.switchingThreads.has(threadId) &&
          !this.rewindingThreads.has(threadId)
        ) {
          this.dispatchNextQueuedTurn(threadId);
        }
      })
      .catch(() => {
        this.selfHealAttempts.delete(id);
        this.selfHealSendsInFlight.delete(id);
        if (this.cancelledSelfHealSends.delete(id)) {
          void this.suppressSelfHeal(threadId, origin, context.attempt).catch(() => undefined);
        } else {
          void onHandoffFailed();
        }
      });
  }

  /**
   * Sends the next queued follow-up for `threadId` as a fresh `thread.send` (hooks re-run). While
   * a rewind holds the thread nothing is taken from the queue; a send refused with `thread_busy`
   * (e.g. a rewind reserved its worktree meanwhile) is put back at the front of the queue (durable
   * mirror too) and re-dispatched once the rewind releases its reservation. While the thread has a
   * registered delayed Auto-Verify self-heal (waiting for its verifier to exit) nothing is taken
   * either: the self-heal goes first, and the queue resumes when the healed turn ends, when its
   * handoff fails (`onHandoffFailed`), or is cleared when it is suppressed. The hold lasts until the
   * dispatched self-heal send settles (`selfHealSendsInFlight`), not just until the verifier exits,
   * so a follow-up cannot reserve the thread while that send still awaits its prompt hooks.
   */
  /** True while Auto-Verify holds a deferred self-heal (awaiting verifier exit or send admission) for `threadId`. */
  private hasPendingSelfHeal(threadId: string): boolean {
    for (const pending of this.pendingSelfHealDispatches) {
      if (pending.threadId === threadId && !pending.cancelled) return true;
    }
    for (const heldThreadId of this.selfHealSendsInFlight.values()) {
      if (heldThreadId === threadId) return true;
    }
    return false;
  }

  /** False while a rewind (the drain resumes after it) or a pending self-heal holds `threadId`. */
  private queuedTurnMayDispatch(threadId: string): boolean {
    if (this.rewindingThreads.has(threadId)) {
      this.deferredQueueThreads.add(threadId);
      return false;
    }
    return !this.hasPendingSelfHeal(threadId);
  }

  private dispatchNextQueuedTurn(threadId: string): void {
    this.turnQueueController.dispatchNext(threadId);
  }

  /**
   * Built-in composer sources for `threadId`'s worktree (files, folders, symbols, git diff, skills,
   * `#thread` handoff slices, `@` targets). Built per expanding send; read-only.
   */
  private composerSkills?: (root: string | null) => Promise<readonly ComposerSkill[]>;
  private agentSkills?: (root: string | null, harnessId: string | null) => Promise<string>;

  /** The folder a chat works in, or a new chat will; null for one without a project. */
  async chatRoot(chat: ChatPlace): Promise<string | null> {
    if (!chat.threadId) return chat.project ?? null;
    const binding = await this.worker
      .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: chat.threadId })
      .catch(() => null);
    return binding?.rootPath ?? this.defaultWorktreeRoot ?? null;
  }

  /** What a composer reference would send from `chat` now, with secrets hidden; nothing is sent or kept. */
  async previewContext(
    chat: ChatPlace,
    source: { readonly ref: string; readonly kind: string; readonly content?: string | undefined },
  ): Promise<{ readonly text: string; readonly tokens: number; readonly secrets: number } | null> {
    if (source.content !== undefined) {
      const { text, findings } = maskSecretsWithPlaceholders(source.content);
      return { text, tokens: this.tokenCounter.countTokens(text), secrets: findings.length };
    }
    const resolver = this.composerMentionResolver ?? (await this.defaultComposerResolver(chat));
    const pill = await resolver.resolve(source.ref, source.kind);
    if (!pill?.content) return null;
    return {
      text: pill.content,
      tokens: pill.tokenCount,
      secrets: pill.secretlintWarnings.length,
    };
  }

  private async defaultComposerResolver(chat: ChatPlace): Promise<ComposerMentionResolver> {
    const { threadId } = chat;
    const binding = threadId
      ? await this.worker
          .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId })
          .catch(() => null)
      : null;
    const listed = await this.worker
      .threadOp<ReturnType<ThreadOpsStore['listThreads']>>('listThreads', {
        principalId: this.principalId,
        cursor: null,
        limit: 200,
      })
      .catch(() => null);
    const threads = (listed?.items ?? []).map((t) => ({ threadId: t.threadId, title: t.title }));
    const root = threadId
      ? (binding?.rootPath ?? this.defaultWorktreeRoot ?? null)
      : (chat.project ?? null);
    const skills = await this.composerSkills?.(root);
    return createDefaultComposerResolver({
      threadId: threadId ?? '',
      root,
      ...(skills ? { skills } : {}),
      // Linux-form WSL roots need the distro for the Windows Git route (`!diff` would be empty).
      ...(binding?.distro ? { distro: binding.distro } : {}),
      tokenCounter: this.tokenCounter,
      handoffCompiler: this.handoffCompiler,
      astLedger: this.astLedger,
      listThreads: () => threads,
      readThreadRows: (tid) => this.readAllThreadRows(tid),
    });
  }

  /** Re-sends a buffered follow-up's original `thread.send` payload with a fresh command id. */
  private dispatchQueuedItem(queued: QueuedTurnInput): void {
    const threadId = queued.threadId;
    const queuedPayload = queued?.metadata?.payload as
      | Extract<Message, { readonly type: 'thread.send' }>['payload']
      | null
      | undefined;
    if (!queuedPayload || typeof queuedPayload !== 'object') {
      this.turnQueue.settleQueuedTurn(threadId, queued);
      return;
    }
    const epochAtSend = this.rewindEpoch;
    const cmdId = DurableChatService.queuedSendCommandId(queued.id);
    this.queuedSendCommandIds.add(cmdId);
    void this.handleCommand({
      v: PROTOCOL_VERSION,
      // Derived from (not equal to) the queued item's id: reusing the id itself could collide with
      // the idempotency key of the original (buffered) `thread.send` frame, while a stable id makes
      // a re-dispatch after a restart (the durable row is removed only once the send settles)
      // replay the admitted turn instead of starting it twice.
      id: cmdId,
      type: 'thread.send',
      // The original payload (not `queued.prompt`): requeued steer notes stored their hook-expanded
      // text, and hooks re-run on this send anyway.
      payload: { ...queuedPayload, queueMode: undefined },
    })
      .finally(() => {
        this.queuedSendCommandIds.delete(cmdId);
      })
      .then(async (reply) => {
        const wasNoLaunchReplay = this.replayedNoLaunchCommandIds.delete(cmdId);
        if (reply.type !== 'error' || reply.payload.code !== 'thread_busy') {
          // Admitted (or failed for good): its cap slot is free now.
          this.turnQueue.settleQueuedTurn(threadId, queued);
          // Failed for good: a turn a busy launch left open for this replay will never launch.
          if (reply.type === 'error') this.retireRetainedQueuedTurn(cmdId, threadId);
          // When `thread.send` returned a no-launch replay (e.g. a recovered queue item whose turn
          // was already admitted before a restart) or a non-busy error (e.g. `prompt_blocked`), no
          // execution completion handler will run to drain the next queued item: continue while idle.
          if (
            (wasNoLaunchReplay || reply.type === 'error') &&
            !this.isThreadOccupied(threadId) &&
            !this.switchingThreads.has(threadId) &&
            !this.rewindingThreads.has(threadId)
          ) {
            this.dispatchNextQueuedTurn(threadId);
          }
          return;
        }
        // Back at the front in its own slot (no extra reservation). Dropped when its reservation
        // is gone (the queue was cleared by a stop meanwhile): a cancelled prompt never returns.
        if (!this.turnQueue.unshiftQueuedTurn(queued)) {
          this.retireRetainedQueuedTurn(cmdId, threadId);
          return;
        }
        this.deferredQueueThreads.add(threadId);
        // Scope the durable check to this thread and its bound/default root so an unfinished
        // rewind in an unrelated checkout does not stall this thread, while failing closed if the
        // binding lookup rejects so this thread never spins against the wrong root.
        const bindingLookup = await this.worker
          .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId })
          .then(
            (b) => ({ ok: true as const, binding: b }),
            () => ({ ok: false as const, binding: null }),
          );
        const threadRoot = bindingLookup.binding?.rootPath ?? this.defaultWorktreeRoot;
        const resolvedThreadRoot = threadRoot
          ? await resolveCanonicalWorktreeKeyDetailed(threadRoot)
          : undefined;
        const durableBlocked =
          !bindingLookup.ok ||
          (await this.isDurableRewindBlocking(
            threadId,
            resolvedThreadRoot?.key,
            threadRoot,
            resolvedThreadRoot?.wslUnresolvedDistro,
          ));
        const unblocked =
          !this.isThreadOccupied(threadId) &&
          !this.switchingThreads.has(threadId) &&
          !this.rewindingThreads.has(threadId) &&
          this.rewindingRoots.size === 0 &&
          !durableBlocked;
        if (!durableBlocked && (this.rewindEpoch !== epochAtSend || unblocked)) {
          this.resumeDeferredQueues();
        }
      })
      .catch(() => {
        this.turnQueue.settleQueuedTurn(threadId, queued);
        this.retireRetainedQueuedTurn(cmdId, threadId);
      });
  }

  /** Re-dispatches follow-ups deferred by a rewind on threads that are idle again. */
  private resumeDeferredQueues(): void {
    for (const threadId of [...this.deferredQueueThreads]) {
      // An active or launching turn dispatches the queue itself when it finishes; a harness
      // switch resumes deferred queues when it releases its fence.
      if (this.isThreadOccupied(threadId) || this.switchingThreads.has(threadId)) continue;
      this.deferredQueueThreads.delete(threadId);
      this.dispatchNextQueuedTurn(threadId);
    }
  }

  /**
   * Runs extension `input.receive` hooks before a turn starts. Returns the text to persist (hook
   * rewritten) and the prompt to send (rewritten text plus host-attributed context blocks).
   * A blocking or failing-required hook rejects the send with `prompt_blocked` (fail closed).
   */
  private async applyPromptHooks(
    prompt: string,
  ): Promise<{ readonly persisted: string; readonly effective: string }> {
    let outcome: Awaited<ReturnType<ExtensionHost['onBeforePrompt']>>;
    try {
      outcome = await this.extensionHost.onBeforePrompt({ text: prompt });
    } catch (err) {
      if (err instanceof ExtensionHookError) throw new DurableChatError('prompt_blocked');
      throw err;
    }
    if (outcome.blocked) throw new DurableChatError('prompt_blocked');
    if (outcome.context.length === 0) return { persisted: outcome.text, effective: outcome.text };
    const blocks = outcome.context.map(
      (b) => `[Extension context: ${b.label} (${b.sourcePluginId ?? 'extension'})]\n${b.text}`,
    );
    return { persisted: outcome.text, effective: `${outcome.text}\n\n${blocks.join('\n\n')}` };
  }

  /**
   * Runs extension `tool.call` hooks for a tool about to execute. Returns the (possibly rewritten)
   * arguments, or a block decision. A failing required hook blocks (fail closed).
   */
  private async applyToolCallHooks(input: {
    readonly callId: string;
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }): Promise<
    | {
        readonly blocked: false;
        readonly arguments: Record<string, unknown>;
        /** True when at least one hook replaced the arguments. */
        readonly rewritten: boolean;
      }
    | { readonly blocked: true; readonly reason: string; readonly answer?: string }
  > {
    try {
      const outcome = await this.extensionHost.onBeforeToolCall(input);
      if (outcome.blocked) {
        return {
          blocked: true,
          reason: outcome.reason ?? 'blocked by extension',
          ...(outcome.answer !== undefined ? { answer: outcome.answer } : {}),
        };
      }
      return {
        blocked: false,
        arguments: outcome.payload.arguments,
        rewritten: outcome.applied.length > 0,
      };
    } catch (err) {
      if (err instanceof ExtensionHookError) {
        return { blocked: true, reason: `required extension "${err.pluginId}" failed` };
      }
      throw err;
    }
  }

  /** Exposes the per-thread mid-stream `'steer'` / `'queue'` buffer. */
  getTurnQueue(): TurnQueue {
    return this.turnQueue;
  }

  /** Steer/queue policy over {@link getTurnQueue} (tool-boundary injection, FIFO dispatch). */
  getTurnQueueController(): TurnQueueController {
    return this.turnQueueController;
  }

  /** Observes typed `turn_steered` / `turn_queued_updated` events. Returns an unsubscribe. */
  subscribeQueueEvents(listener: (event: AgentEvent) => void): () => void {
    this.queueEventListeners.add(listener);
    return () => {
      this.queueEventListeners.delete(listener);
    };
  }

  /** Exposes the extension lifecycle intercept host (`input.receive` & `tool.call`). */
  getExtensionHost(): ExtensionHost {
    return this.extensionHost;
  }

  /** Sets which skills `$name` may use; until then every skill found on disk can be used. */
  setComposerSkills(read: (root: string | null) => Promise<readonly ComposerSkill[]>): void {
    this.composerSkills = read;
  }

  /** Sets the list of skills an agent may pick by itself; it goes out with the instructions of a session. */
  setAgentSkills(read: (root: string | null, harnessId: string | null) => Promise<string>): void {
    this.agentSkills = read;
  }

  /** Replaces the active extension lifecycle intercept host. */
  setExtensionHost(host: ExtensionHost): void {
    this.extensionHost = host;
  }

  /** Exposes the pre-edit turn checkpoint store for non-Git `/rewind`. */
  getCheckpointStore(): TurnCheckpointStore {
    return this.checkpointStore;
  }

  /** The per-turn shadow checkpoint manager (`turn_checkpoints`). */
  getCheckpointManager(): CheckpointManager {
    return this.checkpointManager;
  }

  /**
   * Returns true when `(threadId, turnId)` has a shadow checkpoint captured by this process or a
   * legacy pre-edit file checkpoint. `listCheckpointTurnIds` is the durable (cross-restart) view.
   */
  hasTurnCheckpoint(threadId: string, turnId: string, worktreeRoot?: string): boolean {
    if (this.checkpointManager.hasResolvedCheckpoint(threadId, turnId)) return true;
    const root = worktreeRoot ?? this.defaultWorktreeRoot;
    if (!root) return false;
    return this.checkpointStore.hasTurnCheckpoint(threadId, turnId, root);
  }

  private defaultCheckpointStore(): AsyncCheckpointStore {
    if (typeof (this.worker as { checkpointOp?: unknown }).checkpointOp === 'function') {
      return createWorkerCheckpointStore(this.worker);
    }
    // Worker doubles without SQLite checkpoint support: keep checkpoints in memory for the session.
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    m0030TurnCheckpoints.up(db);
    m0031CheckpointRewindProgress.up(db);
    return asAsyncCheckpointStore(createCheckpointStore(db));
  }

  /** Journals checkpoint lifecycle events into the thread's `EventStore` (`event_log`). */
  private async journalCheckpointEvent(event: CheckpointManagerEvent): Promise<void> {
    const id = randomUUID();
    const { kind, threadId, turnId, ...rest } = event;
    await this.worker.acpOp('appendAcpEvent', {
      principalId: this.principalId,
      threadId,
      turnId,
      presetId: 'builder',
      kind: kind === 'checkpoint_created' ? 'checkpoint.created' : 'checkpoint.rewound',
      eventId: id,
      // One `checkpoint.created` per turn even if a capture is retried after a restart.
      idempotencyKey: kind === 'checkpoint_created' ? `ckpt:${turnId}`.slice(0, 64) : id,
      payload: { ...rest },
    });
  }

  /**
   * Snapshot hooks for one ACP turn: the turn's single shadow checkpoint is taken at the first
   * brokered write, mutating terminal command, or native edit/execute permission request. A
   * capture failure never blocks the mutation.
   *
   * Every capture before a brokered write or native permission is provisional (`release: false`)
   * until the mutation commits; the checkpoint is marked released (`markReleased`) only then.
   *
   * - Brokered writes: `onBeforeWrite` captures the file with `capturePreEditDetailed` (legacy
   *   per-file fallback when no checkpoint exists or the file itself was not captured) and returns
   *   a `WritePreparation`: `commit` (the broker attempted the write) marks the checkpoint
   *   released; `cancel` (a stop won before the write) discards it via `discardIfUnreleased`.
   * - Mutating brokered terminals: `ensureCheckpoint({ release: true })`.
   * - Native permissions (edit/delete/move/mutating execute): `onBeforeApprovedPermission`
   *   finishes all async preparation — `ensureCheckpoint` without release plus a non-releasing
   *   first-touch capture of every file the request names (`call.paths`), for Git and `blobs`
   *   checkpoints alike. `onApprovedPermissionReleased` is synchronous: it marks the checkpoint
   *   released and captures uncaptured named files into the legacy store (which cannot be
   *   discarded, so only then). `onApprovedPermissionCancelled` drops only that request's
   *   preparation.
   * - A cancel discards (`discardIfUnreleased`) only once no other provisional write or native
   *   request of the turn is pending; the manager itself keeps a checkpoint any mutation was
   *   released against, so a later mutation never reuses a stale or missing baseline.
   */
  private buildCheckpointHooks(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly distro?: string;
  }): {
    readonly onBeforeWrite: (safePath: string) => Promise<WritePreparation>;
    readonly onBeforeTerminal: (commandLine: string) => Promise<WritePreparation | undefined>;
    readonly onBeforeApprovedPermission: (call: AcpApprovedPermissionCall) => Promise<void>;
    readonly onApprovedPermissionReleased: (call: AcpApprovedPermissionCall) => void;
    readonly onApprovedPermissionCancelled: (call: AcpApprovedPermissionCall) => Promise<void>;
  } {
    const base = {
      threadId: input.threadId,
      turnId: input.turnId,
      worktreeRoot: input.worktreeRoot,
      ...(input.distro ? { distro: input.distro } : {}),
    };
    /** Provisional captures: `true` when the shadow checkpoint holds the file's pre-edit state. */
    const captureProvisional = async (filePath: string): Promise<boolean> => {
      const res = await this.checkpointManager
        .capturePreEditDetailed({ ...base, filePath, release: false })
        .catch(() => ({ record: null, captured: false }));
      return res.record !== null && res.captured;
    };
    /**
     * The legacy entry's manifest key (its capture-time `relativePath`) and whether this call created
     * it; `null` when the capture failed.
     */
    const captureLegacy = (filePath: string): { key: string; created: boolean } | null => {
      try {
        const res = this.checkpointStore.capturePreEditDetailed({ ...base, filePath });
        return { key: res.snapshot.relativePath, created: res.created };
      } catch {
        // Best effort: the write proceeds; rewind will report the file as not captured.
        return null;
      }
    };
    /**
     * Legacy entries captured for brokered writes not yet committed, per path: the entry is
     * published for good once any write holding it commits, and removed when the last holder is
     * cancelled without a commit (the broker never wrote, so a rewind must not restore it). Keyed by
     * the capture-time manifest key, so a path replaced by a link meanwhile cannot redirect the
     * discard to another file's entry. A released native edit of the same file commits the entry.
     */
    const legacyProvisional = new Map<string, { holders: number; committed: boolean }>();
    const releaseLegacy = (key: string, committed: boolean): void => {
      const entry = legacyProvisional.get(key);
      if (!entry) return;
      entry.holders -= 1;
      if (committed) entry.committed = true;
      if (entry.holders > 0) return;
      legacyProvisional.delete(key);
      if (entry.committed) return;
      try {
        this.checkpointStore.discardPreEdit({ ...base, relativePath: key });
      } catch {
        // Best effort: a leftover entry only means rewind may restore pre-edit bytes.
      }
    };
    /** Provisional writes / native requests prepared but neither committed nor cancelled. */
    let pending = 0;
    const settle = (): void => {
      pending = Math.max(0, pending - 1);
    };
    const commit = (): void => {
      settle();
      this.checkpointManager.markReleased(input.threadId, input.turnId);
    };
    const cancel = async (): Promise<void> => {
      settle();
      // Another write/request may still be about to mutate against this baseline.
      if (pending > 0) return;
      await this.checkpointManager.discardIfUnreleased(input.threadId, input.turnId);
    };
    /** Per native call object (primary) and callId fallback (for tests constructing fresh objects). */
    const nativePreparedByObj = new WeakMap<AcpApprovedPermissionCall, string[]>();
    const nativePreparedById = new Map<string, string[][]>();
    const takePrepared = (call: AcpApprovedPermissionCall): string[] | null => {
      const byObj = nativePreparedByObj.get(call);
      if (byObj !== undefined) {
        nativePreparedByObj.delete(call);
        if (call.callId) {
          const queue = nativePreparedById.get(call.callId);
          if (queue) {
            const idx = queue.indexOf(byObj);
            if (idx >= 0) queue.splice(idx, 1);
            if (queue.length === 0) nativePreparedById.delete(call.callId);
          }
        }
        return byObj;
      }
      if (!call.callId) return null;
      const queue = nativePreparedById.get(call.callId);
      const head = queue?.shift() ?? null;
      if (queue && queue.length === 0) nativePreparedById.delete(call.callId);
      return head;
    };
    const isNativeMutation = (call: AcpApprovedPermissionCall): boolean =>
      DurableChatService.isMutatingToolCall({
        name: call.name,
        arguments: { title: call.title, kind: call.kind },
      });
    return {
      onBeforeWrite: async (safePath) => {
        pending += 1;
        // The legacy fallback runs before the write: it must hold the pre-edit bytes. It stays
        // provisional until the broker commits this write.
        let legacyKey: string | null = null;
        if (!(await captureProvisional(safePath))) {
          const legacy = captureLegacy(safePath);
          const entry = legacy ? legacyProvisional.get(legacy.key) : undefined;
          if (legacy && entry) {
            entry.holders += 1;
            legacyKey = legacy.key;
          } else if (legacy?.created) {
            legacyProvisional.set(legacy.key, { holders: 1, committed: false });
            legacyKey = legacy.key;
          }
        }
        return {
          commit: () => {
            if (legacyKey !== null) releaseLegacy(legacyKey, true);
            commit();
          },
          cancel: async () => {
            if (legacyKey !== null) releaseLegacy(legacyKey, false);
            await cancel();
          },
        };
      },
      onBeforeTerminal: async (commandLine) => {
        if (!isMutatingCommand(commandLine)) return undefined;
        pending += 1;
        await this.checkpointManager.ensureCheckpoint(base);
        return { commit, cancel };
      },
      onBeforeApprovedPermission: async (call) => {
        if (!isNativeMutation(call)) return;
        pending += 1;
        const uncaptured: string[] = [];
        nativePreparedByObj.set(call, uncaptured);
        if (call.callId) {
          const queue = nativePreparedById.get(call.callId) ?? [];
          queue.push(uncaptured);
          nativePreparedById.set(call.callId, queue);
        }
        const record = await this.checkpointManager.ensureCheckpoint(base);
        for (const filePath of call.paths ?? []) {
          if (!record || !(await captureProvisional(filePath))) uncaptured.push(filePath);
        }
      },
      onApprovedPermissionReleased: (call) => {
        if (!isNativeMutation(call)) return;
        const uncaptured = takePrepared(call);
        if (uncaptured === null) {
          this.checkpointManager.markReleased(input.threadId, input.turnId);
          return;
        }
        commit();
        for (const filePath of uncaptured) {
          const legacy = captureLegacy(filePath);
          // The native edit has been applied: a provisional entry a brokered write still holds for
          // this file is now needed by it too, so a later broker cancel must not discard it.
          const entry = legacy ? legacyProvisional.get(legacy.key) : undefined;
          if (entry) entry.committed = true;
        }
      },
      onApprovedPermissionCancelled: async (call) => {
        if (!isNativeMutation(call)) return;
        if (takePrepared(call) === null) return;
        await cancel();
      },
    };
  }

  /** True when a native (non-brokered) tool call is about to edit files or run a mutating command. */
  /**
   * Stable `thread.send` command id for a queued follow-up: a UUID v4-shaped digest of the queued
   * item's id, so every dispatch of the same item (also after a restart) is one idempotent command.
   */
  private static queuedSendCommandId(itemId: string): string {
    const hex = createHash('sha256').update(`queued-followup-send:${itemId}`).digest('hex');
    const variant = '89ab'[Number.parseInt(hex[16] ?? '8', 16) % 4] ?? '8';
    return (
      `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-` +
      `${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    );
  }

  private static isMutatingToolCall(call: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }): boolean {
    const kind = typeof call.arguments.kind === 'string' ? call.arguments.kind : '';
    // Brokered writes/commands are snapshotted by the broker hooks themselves.
    if (kind === 'fs.write' || kind === 'terminal.exec') return false;
    if (kind === 'edit' || kind === 'delete' || kind === 'move') return true;
    if (kind === 'execute') {
      const title = typeof call.arguments.title === 'string' ? call.arguments.title : '';
      // Unwrap backticks only when the entire title is one quoted command; a mixed title such as
      // "Run `cat a.txt` then `rm -f b.txt`" is classified as a whole (fail closed).
      const wholeQuoted = title.trim().match(/^`([^`]+)`$/)?.[1];
      return isMutatingCommand(wholeQuoted ?? title);
    }
    return isFileWriteTool(call.name);
  }

  /**
   * Canonical key for comparing worktree roots across turn admission and rewind reservations
   * (`canonicalWorktreeKey`: `\\?\` prefixes stripped, realpath when it exists, Windows paths
   * case-folded). Keys are compared with `worktreeKeysOverlap` (same root or ancestor/descendant).
   */
  private static normalizeWorktreeKey(root: string): string {
    return canonicalWorktreeKey(root);
  }

  /**
   * Seeds {@link legacyRewindRoots} from `legacyRewindRootsPath`. A missing file is an empty
   * inventory. An existing file that cannot be read or parsed (not a JSON array of non-empty
   * strings) is never treated as empty: {@link legacyRewindRootsUnreadable} is set, durable rewind
   * admission fails closed and no legacy rewind starts (nothing overwrites the file) until a later
   * load succeeds (the file is repaired or removed).
   */
  private loadLegacyRewindRoots(): void {
    if (!this.legacyRewindRootsPath) return;
    let text: string;
    try {
      text = readFileSync(this.legacyRewindRootsPath, 'utf8');
    } catch (err) {
      this.legacyRewindRootsUnreadable = (err as NodeJS.ErrnoException).code !== 'ENOENT';
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.legacyRewindRootsUnreadable = true;
      return;
    }
    if (!Array.isArray(raw) || !raw.every((r) => typeof r === 'string' && r.length > 0)) {
      this.legacyRewindRootsUnreadable = true;
      return;
    }
    for (const root of raw as string[]) this.legacyRewindRoots.add(root);
    this.legacyRewindRootsUnreadable = false;
  }

  /**
   * Writes {@link legacyRewindRoots} to `legacyRewindRootsPath` atomically. Returns `false` when
   * the write failed, or when the existing inventory is unreadable (it is never overwritten).
   */
  private persistLegacyRewindRoots(): boolean {
    if (!this.legacyRewindRootsPath) return true;
    if (this.legacyRewindRootsUnreadable) return false;
    try {
      mkdirSync(dirname(this.legacyRewindRootsPath), { recursive: true });
      const tmp = `${this.legacyRewindRootsPath}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify([...this.legacyRewindRoots]));
      renameSync(tmp, this.legacyRewindRootsPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Durably registers `root` before a legacy rewind may write to it. Returns `false` (and leaves no
   * in-memory entry, so a retry persists again) when the registration could not be written; the
   * caller must then refuse the rewind. A root already present is already registered. An
   * unreadable inventory is reloaded first, so a repaired index unblocks registration; if the
   * reload still fails, registration is refused.
   */
  private trackLegacyRewindRoot(root: string): boolean {
    if (this.legacyRewindRootsUnreadable) {
      this.loadLegacyRewindRoots();
      if (this.legacyRewindRootsUnreadable) return false;
    }
    if (this.legacyRewindRoots.has(root)) return true;
    this.legacyRewindRoots.add(root);
    if (this.persistLegacyRewindRoots()) return true;
    this.legacyRewindRoots.delete(root);
    return false;
  }

  private untrackLegacyRewindRoot(root: string): void {
    if (!this.legacyRewindRoots.delete(root)) return;
    this.persistLegacyRewindRoots();
  }

  /** Registers a {@link WorktreeHold}; returns its idempotent release. */
  private acquireWorktreeHold(hold: WorktreeHold): () => void {
    this.nextWorktreeHoldId += 1;
    const id = this.nextWorktreeHoldId;
    this.worktreeHolds.set(id, hold);
    return () => {
      this.worktreeHolds.delete(id);
    };
  }

  /** True when a turn of `threadId` sits between admission and active registration. */
  private hasLaunchHold(threadId: string): boolean {
    for (const hold of this.worktreeHolds.values()) {
      if (hold.kind === 'launch' && hold.threadId === threadId) return true;
    }
    return false;
  }

  /** True while a turn is active or launching, or a rewind runs, on `threadId`. */
  private isThreadOccupied(threadId: string): boolean {
    return (
      this.isTurnActive(threadId) ||
      this.rewindingThreads.has(threadId) ||
      this.hasLaunchHold(threadId)
    );
  }

  /** True when a rewind holds `threadId`, a root overlapping `rootKey`, or any root in an unresolved WSL distro. */
  private isRewindBlocking(
    threadId: string | undefined,
    rootKey: string | undefined,
    unresolvedWslDistro?: string,
  ): boolean {
    if (threadId && this.rewindingThreads.has(threadId)) return true;
    const distroPrefix = unresolvedWslDistro ? `wsl:${unresolvedWslDistro}:` : null;
    if (!rootKey && !distroPrefix) return false;
    for (const reserved of this.rewindingRoots) {
      if (rootKey && worktreeKeysOverlap(reserved, rootKey)) return true;
      if (distroPrefix && reserved.startsWith(distroPrefix)) return true;
    }
    for (const distros of this.rewindingUnresolvedDistros.values()) {
      for (const distro of distros) {
        if (rootKey?.startsWith(`wsl:${distro}:`)) return true;
        if (unresolvedWslDistro === distro) return true;
      }
    }
    return false;
  }

  /**
   * True when an unfinished durable rewind attempt (`checkpoint_rewind_attempts` OR legacy
   * `TurnCheckpointStore` progress files, both of which survive partial returns and restarts)
   * holds `threadId` or a root overlapping `rootKey`. Fails closed if either store read throws or
   * if a WSL root could not be resolved while an open attempt exists in the same distro.
   */
  private async isDurableRewindBlocking(
    threadId: string | undefined,
    rootKey: string | undefined,
    worktreeRoot?: string,
    unresolvedWslDistro?: string,
  ): Promise<boolean> {
    // Check legacy-only unfinished rewind attempts on the target worktree, its ancestors, any
    // overlapping default root, and any tracked legacy rewind roots (keeping unrelated roots free).
    // Tracked roots are persisted (`legacyRewindRootsPath`), so a descendant root's unfinished
    // rewind still overlaps after a restart. An unreadable inventory is unknown, never empty: retry
    // the load, and fail closed while it stays unreadable.
    if (this.legacyRewindRootsUnreadable) {
      this.loadLegacyRewindRoots();
      if (this.legacyRewindRootsUnreadable) return true;
    }
    const legacyOverlapRoots = new Set<string>();
    const addAncestors = (start: string): void => {
      let cur = start;
      while (cur.length > 0) {
        legacyOverlapRoots.add(cur);
        const parent = dirname(cur);
        if (parent === cur || (parent === '.' && !cur.startsWith('.'))) break;
        cur = parent;
      }
    };
    if (worktreeRoot) {
      addAncestors(worktreeRoot);
    }
    const unresolvedPrefix = unresolvedWslDistro ? `wsl:${unresolvedWslDistro}:` : null;
    const rootOverlaps = async (candidateRoot: string): Promise<boolean> => {
      if (!rootKey && !unresolvedPrefix) return true;
      const resolved = await resolveCanonicalWorktreeKeyDetailed(candidateRoot);
      if (
        rootKey &&
        (worktreeKeysOverlap(resolved.key, rootKey) ||
          worktreeKeysOverlap(resolved.lexicalKey, rootKey))
      ) {
        return true;
      }
      if (
        unresolvedPrefix &&
        (resolved.key.startsWith(unresolvedPrefix) ||
          resolved.lexicalKey.startsWith(unresolvedPrefix))
      ) {
        return true;
      }
      if (
        rootKey &&
        resolved.wslUnresolvedDistro &&
        rootKey.startsWith(`wsl:${resolved.wslUnresolvedDistro}:`)
      ) {
        return true;
      }
      return false;
    };

    // Re-run the full check if a rewind finishes (`rewindEpoch` advances) or a new legacy rewind
    // root is recorded while we are awaiting SQLite or WSL resolution, and perform a final
    // synchronous legacy re-check with zero awaits before returning `false`.
    for (let attemptIdx = 0; attemptIdx < 4; attemptIdx += 1) {
      const startEpoch = this.rewindEpoch;
      const seenLegacyRoots = new Set(this.legacyRewindRoots);
      const defaultRoot = this.defaultWorktreeRoot;
      const defaultOverlaps =
        defaultRoot && !legacyOverlapRoots.has(defaultRoot)
          ? await rootOverlaps(defaultRoot)
          : false;
      const overlappingTrackedLegacy: string[] = [];
      for (const legacyRoot of seenLegacyRoots) {
        if (legacyOverlapRoots.has(legacyRoot)) continue;
        if (!this.checkpointStore.hasOpenRewindAttempt(legacyRoot)) {
          this.untrackLegacyRewindRoot(legacyRoot);
          continue;
        }
        if (
          (threadId !== undefined &&
            this.checkpointStore.hasOpenRewindAttempt(legacyRoot, threadId)) ||
          (await rootOverlaps(legacyRoot))
        ) {
          overlappingTrackedLegacy.push(legacyRoot);
        }
      }
      if (overlappingTrackedLegacy.length > 0) return true;

      if (typeof this.checkpointManager.listOpenRewindAttempts === 'function') {
        let open: Awaited<ReturnType<CheckpointManager['listOpenRewindAttempts']>>;
        try {
          open = await this.checkpointManager.listOpenRewindAttempts();
          if (!Array.isArray(open)) return true;
        } catch {
          return true;
        }
        if (threadId === undefined && rootKey === undefined) {
          if (open.length > 0) return true;
        } else {
          for (const attempt of open) {
            if (threadId && attempt.threadId === threadId) return true;
            if (rootKey || unresolvedPrefix) {
              const resolvedAttempt = await resolveCanonicalWorktreeKeyDetailed(
                attempt.worktreeRoot,
              );
              if (
                rootKey &&
                (worktreeKeysOverlap(resolvedAttempt.key, rootKey) ||
                  worktreeKeysOverlap(resolvedAttempt.lexicalKey, rootKey))
              ) {
                return true;
              }
              if (
                unresolvedPrefix &&
                (resolvedAttempt.key.startsWith(unresolvedPrefix) ||
                  resolvedAttempt.lexicalKey.startsWith(unresolvedPrefix))
              ) {
                return true;
              }
              if (
                rootKey &&
                resolvedAttempt.wslUnresolvedDistro &&
                rootKey.startsWith(`wsl:${resolvedAttempt.wslUnresolvedDistro}:`)
              ) {
                return true;
              }
            }
          }
        }
      }

      // Synchronous legacy check after all awaits so a partial legacy rewind that wrote its header
      // during `listOpenRewindAttempts()` cannot slip past admission.
      for (const root of legacyOverlapRoots) {
        if (this.checkpointStore.hasOpenRewindAttempt(root)) return true;
      }
      if (defaultRoot && !legacyOverlapRoots.has(defaultRoot)) {
        if (defaultOverlaps) {
          if (this.checkpointStore.hasOpenRewindAttempt(defaultRoot)) return true;
        } else if (
          threadId !== undefined &&
          this.checkpointStore.hasOpenRewindAttempt(defaultRoot, threadId)
        ) {
          return true;
        }
      }
      let newLegacyRootAdded = false;
      for (const legacyRoot of this.legacyRewindRoots) {
        if (!seenLegacyRoots.has(legacyRoot)) {
          newLegacyRootAdded = true;
          break;
        }
      }
      if (this.rewindEpoch === startEpoch && !newLegacyRootAdded) {
        return false;
      }
    }
    // Rewinds kept churning across all retries: fail closed.
    return true;
  }

  /**
   * True when an in-progress rewind, an active turn, or a launch / settle / subagent hold claims a
   * root overlapping any of `rootKeys` (same root, or one an ancestor of the other), or any root
   * inside an unresolved WSL distro (either on the caller or on the active writer/hold/rewind).
   */
  private isWorktreeBusy(
    rootKeys: readonly string[],
    unresolvedDistros?: ReadonlySet<string>,
  ): boolean {
    const hit = (key: string | undefined, holderUnresolvedDistro?: string): boolean => {
      if (key !== undefined) {
        if (rootKeys.some((k) => worktreeKeysOverlap(k, key))) return true;
        if (unresolvedDistros && unresolvedDistros.size > 0) {
          for (const distro of unresolvedDistros) {
            if (key.startsWith(`wsl:${distro}:`)) return true;
          }
        }
      }
      if (holderUnresolvedDistro) {
        const prefix = `wsl:${holderUnresolvedDistro}:`;
        if (rootKeys.some((k) => k.startsWith(prefix))) return true;
        if (unresolvedDistros?.has(holderUnresolvedDistro)) return true;
      }
      return false;
    };
    for (const reserved of this.rewindingRoots) if (hit(reserved)) return true;
    for (const distros of this.rewindingUnresolvedDistros.values()) {
      for (const distro of distros) if (hit(undefined, distro)) return true;
    }
    for (const active of this.activeTurns.values()) {
      if (hit(active.worktreeRootKey, active.unresolvedWslDistro)) return true;
    }
    for (const hold of this.worktreeHolds.values()) {
      if (hit(hold.key, hold.unresolvedWslDistro)) return true;
    }
    return false;
  }

  /**
   * Admits a turn launch before anything durable is written: refuses (`thread_busy`) while a turn
   * is active or launching on the thread, or a rewind holds the thread or an overlapping root, and
   * otherwise holds the thread + root until released (after active registration or on failure).
   */
  private admitTurnLaunch(
    threadId: string,
    root: string | undefined,
    precomputedKey?: string,
    unresolvedWslDistro?: string,
  ): () => void {
    const key = precomputedKey ?? (root ? canonicalWorktreeKey(root) : undefined);
    if (
      // `abortAll()` in progress: no new turn may start until it settles.
      this.abortingAllCount > 0 ||
      this.deletingThreads.has(threadId) ||
      this.isThreadOccupied(threadId) ||
      this.isRewindBlocking(threadId, key, unresolvedWslDistro)
    ) {
      throw new DurableChatError('thread_busy');
    }
    return this.acquireWorktreeHold({
      kind: 'launch',
      threadId,
      ...(key ? { key } : {}),
      ...(unresolvedWslDistro ? { unresolvedWslDistro } : {}),
    });
  }

  /** Starts a rewind on `threadId` (refused while a turn is active/launching, a rewind runs, or a rebind is in flight). */
  private beginRewind(threadId: string): void {
    if (
      this.isThreadOccupied(threadId) ||
      this.rebindingThreads.has(threadId) ||
      this.deletingThreads.has(threadId)
    ) {
      throw new DurableChatError('thread_busy');
    }
    this.rewindingThreads.add(threadId);
  }

  /**
   * Refuses (`not_found`) a rewind of a deleted session. Called once {@link beginRewind} holds the
   * thread, which a delete refuses, so the session can't be deleted between this check and the
   * rewind's writes. Without it a request that arrives after the delete finished could read the
   * retained checkpoints and rewrite the workspace for a session the person deleted.
   */
  private async assertRewindThreadLive(threadId: string): Promise<void> {
    if (!(await this.hasThread(threadId))) throw new DurableChatError('not_found');
  }

  /**
   * True while `threadId` has an unfinished durable rewind attempt (shadow checkpoint attempts, or
   * a legacy progress file under a tracked rewind root or the default root). Fails closed when
   * either store can't be read.
   */
  private async hasOpenRewindAttemptForThread(threadId: string): Promise<boolean> {
    if (this.legacyRewindRootsUnreadable) {
      this.loadLegacyRewindRoots();
      if (this.legacyRewindRootsUnreadable) return true;
    }
    const legacyRoots = new Set(this.legacyRewindRoots);
    if (this.defaultWorktreeRoot) legacyRoots.add(this.defaultWorktreeRoot);
    for (const root of legacyRoots) {
      if (this.checkpointStore.hasOpenRewindAttempt(root, threadId)) return true;
    }
    if (typeof this.checkpointManager.listOpenRewindAttempts === 'function') {
      try {
        const open = await this.checkpointManager.listOpenRewindAttempts();
        if (!Array.isArray(open)) return true;
        if (open.some((attempt) => attempt.threadId === threadId)) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  /**
   * Reserves every root a rewind reads or writes (checkpoint root and bound root). Waits (bounded
   * by `REWIND_SETTLE_WAIT_MS`) for overlapping finished turns whose adapter is still tearing
   * down, then refuses with `thread_busy` while anything else claims an overlapping root (or any
   * root in an unresolved WSL distro).
   */
  private async reserveRewindRoots(
    threadId: string,
    roots: readonly (string | null | undefined)[],
  ): Promise<string[]> {
    const nonEmpty = roots.filter((r): r is string => typeof r === 'string' && r.length > 0);
    const resolved = await Promise.all(nonEmpty.map((r) => resolveCanonicalWorktreeKeyDetailed(r)));
    const keys = [...new Set(resolved.flatMap((r) => [r.key, r.lexicalKey]))];
    const unresolvedDistros = new Set(
      resolved
        .map((r) => r.wslUnresolvedDistro)
        .filter((d): d is string => typeof d === 'string' && d.length > 0),
    );
    const matchesTarget = (hold: WorktreeHold): boolean => {
      if (hold.key) {
        const holdKey = hold.key;
        if (keys.some((k) => worktreeKeysOverlap(k, holdKey))) return true;
        for (const distro of unresolvedDistros) {
          if (holdKey.startsWith(`wsl:${distro}:`)) return true;
        }
      }
      if (hold.unresolvedWslDistro) {
        const prefix = `wsl:${hold.unresolvedWslDistro}:`;
        if (keys.some((k) => k.startsWith(prefix))) return true;
        if (unresolvedDistros.has(hold.unresolvedWslDistro)) return true;
      }
      return false;
    };
    const settling = [...this.worktreeHolds.values()]
      .filter((h) => h.kind === 'settle' && matchesTarget(h))
      .map((h) => h.settled ?? Promise.resolve());
    if (settling.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(settling),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, REWIND_SETTLE_WAIT_MS);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    if (
      this.isTurnActive(threadId) ||
      this.hasLaunchHold(threadId) ||
      this.isWorktreeBusy(keys, unresolvedDistros)
    ) {
      throw new DurableChatError('thread_busy');
    }
    for (const key of keys) this.rewindingRoots.add(key);
    if (unresolvedDistros.size > 0) {
      this.rewindingUnresolvedDistros.set(threadId, unresolvedDistros);
    }
    return keys;
  }

  /** Releases a rewind's thread + root reservation and resumes follow-ups it deferred. */
  private endRewind(threadId: string, rootKeys: readonly string[]): void {
    for (const key of rootKeys) this.rewindingRoots.delete(key);
    this.rewindingUnresolvedDistros.delete(threadId);
    this.rewindingThreads.delete(threadId);
    // Also after a refused or partial rewind: files may have changed, and a full re-read is cheap.
    this.readHashTracker.invalidateThread(threadId, 'rewind');
    this.rewindEpoch += 1;
    this.resumeDeferredQueues();
  }

  /**
   * AST-scoped rollback of one symbol to its state before `turnId` (Diff Walkthrough action).
   * `worktreePath` (the worktree the caller's diff was read from) must be the checkpoint's root or
   * inside it, else `worktree_mismatch` is returned before any write. Independently of
   * `worktreePath` (also when it is omitted), the target file — `filePath` under the checkpoint
   * root, which may be the Git top level rather than the thread's folder — must lie inside the
   * thread's bound folder (its worktree binding; the configured default root only when the read
   * succeeds and the thread is unbound), resolved through its nearest existing ancestor (junctions,
   * symlinks). The folder is read and checked again once the rewind reservation is held (a rebind
   * meanwhile refuses) and enforced once more on the target resolved at the write. Otherwise, with
   * no known bound folder, or when the binding read fails, `worktree_mismatch` is returned before
   * any write. Under the reservation, an unfinished durable rewind attempt of this thread or of an
   * overlapping root (`isDurableRewindBlocking`) refuses with `thread_busy` before any write: the
   * full rewind's retry skips files it already restored, so a symbol restore in between would
   * survive it.
   */
  async rewindThreadSymbol(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly filePath: string;
    readonly symbolName: string;
    readonly kind?: string;
    readonly worktreePath?: string;
  }): Promise<SymbolRewindResult> {
    this.beginRewind(input.threadId);
    let reserved: string[] = [];
    try {
      await this.assertRewindThreadLive(input.threadId);
      const shadow = await this.checkpointManager
        .getCheckpoint(input.threadId, input.turnId)
        .catch(() => null);
      if (!shadow) return { reverted: false, reason: 'no_checkpoint' };
      if (
        input.worktreePath &&
        (await this.checkoutRelation(
          shadow.worktreeRoot,
          input.worktreePath,
          shadow.kind === 'git',
        )) !== 'same'
      ) {
        // `unknown` (a failed Git probe) is refused too: identity must be proven before a write.
        return { reverted: false, reason: 'worktree_mismatch' };
      }
      // The client picks the file relative to the checkpoint root (possibly the Git top level of a
      // thread bound to a subfolder): it must not reach files outside the thread's own folder.
      // A failed binding read refuses (only a confirmed unbound thread uses the default root).
      const readBoundRoot = async (): Promise<string | null> => {
        let binding: WorktreeBinding | null;
        try {
          binding = await this.worker.acpOp<WorktreeBinding | null>('getThreadWorktree', {
            threadId: input.threadId,
          });
        } catch {
          return null;
        }
        return binding?.rootPath ?? this.defaultWorktreeRoot ?? null;
      };
      const inFolder = (boundRoot: string | null, target: string): boolean =>
        boundRoot !== null &&
        DurableChatService.symbolTargetInBoundRoot(shadow.worktreeRoot, target, boundRoot);
      const boundRoot = await readBoundRoot();
      if (!inFolder(boundRoot, input.filePath)) {
        return { reverted: false, reason: 'worktree_mismatch' };
      }
      reserved = await this.reserveRewindRoots(input.threadId, [shadow.worktreeRoot]);
      // The thread may have been rebound while the reservation was awaited: the folder is read and
      // checked again under the reservation, and once more on the target resolved at the write.
      const heldRoot = await readBoundRoot();
      if (heldRoot !== boundRoot || !inFolder(heldRoot, input.filePath)) {
        return { reverted: false, reason: 'worktree_mismatch' };
      }
      // An unfinished full rewind (durable attempt) on this thread or an overlapping root may have
      // marked this file restored already; a symbol rewind now would put other bytes back that its
      // retry then skips. Checked under the live reservation (no new full rewind can start).
      const resolvedShadowRoot = await resolveCanonicalWorktreeKeyDetailed(shadow.worktreeRoot);
      if (
        await this.isDurableRewindBlocking(
          input.threadId,
          resolvedShadowRoot.key,
          shadow.worktreeRoot,
          resolvedShadowRoot.wslUnresolvedDistro,
        )
      ) {
        throw new DurableChatError('thread_busy');
      }
      return await this.checkpointManager.rewindSymbol(
        input.threadId,
        input.turnId,
        input.filePath,
        input.symbolName,
        {
          ...(input.kind ? { kind: input.kind } : {}),
          targetAllowed: (absPath) => inFolder(heldRoot, absPath),
        },
      );
    } finally {
      this.endRewind(input.threadId, reserved);
    }
  }

  /**
   * True when `filePath` (relative to `checkpointRoot`) resolves inside `boundRoot`. The target's
   * directory is resolved through its nearest existing ancestor and an existing leaf through its
   * own link, so a junction or symlink cannot carry it out of the folder. A Linux-form
   * `boundRoot` is read in the checkpoint's WSL distro, as in `checkoutRelation`.
   */
  private static symbolTargetInBoundRoot(
    checkpointRoot: string,
    filePath: string,
    boundRoot: string,
  ): boolean {
    let bound = boundRoot;
    try {
      const rootClass = classifyPath(checkpointRoot);
      if (rootClass.kind === 'wsl' && classifyPath(boundRoot).kind === 'posix') {
        bound = toWslUnc(rootClass.distro, boundRoot);
      }
    } catch {
      // Unclassifiable spellings fall through to the key comparison (which then fails).
    }
    const lexical = resolvePath(checkpointRoot, filePath);
    const missing: string[] = [];
    let cursor = dirname(lexical);
    // No existing ancestor at all (e.g. an unreachable share): nothing on disk can redirect the
    // path, so its lexical spelling is what any later write would use.
    let realDir = dirname(lexical);
    for (;;) {
      try {
        realDir = resolvePath(realpathSync.native(cursor), ...missing);
        break;
      } catch {
        const parent = dirname(cursor);
        if (parent === cursor) break;
        missing.unshift(basename(cursor));
        cursor = parent;
      }
    }
    // `canonicalWorktreeKey` also resolves an existing leaf (a link is judged by its target).
    const targetKey = canonicalWorktreeKey(join(realDir, basename(lexical)));
    return worktreeKeyContains(canonicalWorktreeKey(bound), targetKey);
  }

  /**
   * `same` when `callerPath` (the worktree a diff was read from) is `checkpointRoot` or a
   * directory of the same checkout under it. A Linux-form `callerPath` is read in the checkpoint's
   * WSL distro (its `\\wsl.localhost\<distro>` spelling). An exact canonical match needs no Git
   * probe. Inside the root, the caller's Git top-level must be the checkpoint's own (both confirmed
   * non-Git for a non-Git root), so a distinct nested checkout (nested repository, submodule,
   * linked worktree placed inside) is `different`. When either probe fails, or a Git checkpoint's
   * root is not a confirmed repository, identity cannot be established: `unknown`, which callers
   * must refuse rather than treat as either answer.
   */
  private async checkoutRelation(
    checkpointRoot: string,
    callerPath: string,
    requireGit = false,
  ): Promise<'same' | 'different' | 'unknown'> {
    let caller = callerPath;
    try {
      const rootClass = classifyPath(checkpointRoot);
      if (rootClass.kind === 'wsl' && classifyPath(callerPath).kind === 'posix') {
        caller = toWslUnc(rootClass.distro, callerPath);
      }
    } catch {
      // Unclassifiable spellings fall through to the key comparison (which then fails).
    }
    const rootKey = canonicalWorktreeKey(checkpointRoot);
    const callerKey = canonicalWorktreeKey(caller);
    if (rootKey === callerKey) return 'same';
    if (!worktreeKeyContains(rootKey, callerKey)) return 'different';
    const unknown = { state: 'unknown' } as const;
    const [rootTop, callerTop] = await Promise.all([
      this.checkpointManager.probeGitTopLevel(checkpointRoot).catch(() => unknown),
      this.checkpointManager.probeGitTopLevel(caller).catch(() => unknown),
    ]);
    if (rootTop.state === 'unknown' || callerTop.state === 'unknown') return 'unknown';
    if (requireGit && rootTop.state !== 'repo') return 'unknown';
    if (rootTop.state === 'none' && callerTop.state === 'none') return 'same';
    if (rootTop.state === 'repo' && callerTop.state === 'repo') {
      return canonicalWorktreeKey(rootTop.top) === canonicalWorktreeKey(callerTop.top)
        ? 'same'
        : 'different';
    }
    return 'different';
  }

  /** Rewinds pre-edit file snapshots for `(threadId, turnId)` without mutating Git history. */
  rewindTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot?: string;
  }): RewindTurnResult {
    const root = input.worktreeRoot ?? this.defaultWorktreeRoot;
    if (!root) {
      // No known worktree root: never guess `process.cwd()` and touch unrelated files.
      return { rewound: false, restoredFiles: [], removedFiles: [] };
    }
    // Restore only once the root is durably registered, so a crash mid-rewind stays discoverable.
    if (!this.trackLegacyRewindRoot(root)) {
      return {
        rewound: false,
        restoredFiles: [],
        removedFiles: [],
        skippedFiles: [],
        skippedReasons: { _: 'rewind_registration_failed' },
        attemptReason: 'rewind_registration_failed',
      };
    }
    try {
      return this.checkpointStore.rewindTurn({
        threadId: input.threadId,
        turnId: input.turnId,
        worktreeRoot: root,
      });
    } finally {
      if (!this.checkpointStore.hasOpenRewindAttempt(root)) {
        this.untrackLegacyRewindRoot(root);
      }
    }
  }

  /** Rewinds all checkpoints from `turnId` through the latest recorded turn in `threadId`. */
  rewindFromTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot?: string;
    readonly scope?: RewindScope;
  }): RewindTurnResult & { readonly scope: RewindScope; readonly turnsIncluded: number } {
    const scope: RewindScope = input.scope ?? 'both';
    const root = input.worktreeRoot ?? this.defaultWorktreeRoot;
    if (!root) {
      // No known worktree root: never guess `process.cwd()` and touch unrelated files.
      return { rewound: false, restoredFiles: [], removedFiles: [], scope, turnsIncluded: 0 };
    }
    // Restore only once the root is durably registered, so a crash mid-rewind stays discoverable.
    if (!this.trackLegacyRewindRoot(root)) {
      return {
        rewound: false,
        restoredFiles: [],
        removedFiles: [],
        skippedFiles: [],
        skippedReasons: { _: 'rewind_registration_failed' },
        attemptReason: 'rewind_registration_failed',
        scope,
        turnsIncluded: 0,
      };
    }
    try {
      return this.checkpointStore.rewindFromTurn({
        threadId: input.threadId,
        turnId: input.turnId,
        worktreeRoot: root,
        scope: input.scope,
      });
    } finally {
      if (!this.checkpointStore.hasOpenRewindAttempt(root)) {
        this.untrackLegacyRewindRoot(root);
      }
    }
  }

  /**
   * Production `/rewind` entry: resolves the thread's bound worktree (falling back to the
   * configured default, never `process.cwd()`), reserves every root the rewind touches (the shadow
   * checkpoint's root, which is the Git top-level, and the bound root; see `reserveRewindRoots`),
   * and restores code checkpoints from `turnId` through the latest captured turn across both the
   * shadow (`CheckpointManager`) and legacy (`TurnCheckpointStore`) stores:
   *
   * - The earliest applicable snapshot per path wins across both stores (turn order by capture
   *   time); a legacy snapshot of the target turn always wins for its paths. Legacy snapshots are
   *   read and restored under the bound root they were captured in and mapped into the shadow
   *   root's coordinates (a thread bound to a subdirectory of a checkout) before comparing.
   * - A `blobs` shadow target with no stored file (e.g. a native edit whose files were unknown)
   *   and no legacy snapshot is not a usable rewind point: `rewound: false` with
   *   `skippedReasons._ = 'no_checkpoint'`, nothing written (also hidden by
   *   `listCheckpointTurnIds`).
   * - Legacy snapshots are merged only when the bound root lies in the shadow checkpoint's own
   *   checkout (`checkoutRelation`: a subdirectory is fine, a distinct nested checkout is not). When
   *   a Git probe fails so that relation is unknown, the rewind is refused before any write
   *   (`rewound: false`, `skippedReasons._ = 'checkout_unknown'`).
   * - The shadow restore runs with `deferCompletion` and the requested `turnId` as the attempt's
   *   target. A refusal before any write (`_` reason, including `conflicting_rewind_attempt` when
   *   an unfinished attempt of the same shadow checkpoint targets another turn) returns without
   *   touching legacy snapshots; checkpoints are marked rewound (`completeRewind`) only once both
   *   stores succeeded, so a partial rewind stays retryable. A refusal is read from the shadow
   *   result's `refusal` field, never its `_` key, which may name a skipped file called `_`.
   * - Git coverage of a legacy path is probed strictly: a failed probe refuses the rewind
   *   (`checkpoint_read_failed`) before either store writes, never reads as "not covered".
   * - The bound root's filesystem identity (realpath) is pinned with the legacy inventory read and
   *   re-checked under the reservation (`worktree_mismatch`), before planning reads legacy files,
   *   and synchronously before each legacy snapshot is restored; a change mid-restore stops the
   *   legacy restore (`worktree_changed` for that path, `rewound: false`) and reports the shadow
   *   changes already made.
   *
   * Retries:
   * - Shadow + legacy: everything is durable with the shadow attempt (CheckpointStore v31/v32):
   *   finished shadow steps are skipped, a step whose outcome was never recorded is not replayed
   *   (`rewind_step_conflict` unless already in its target state), and each legacy path is
   *   recorded once restored, so a retry — also after a restart — never rewrites a finished
   *   path. If the durable completion fails the result is `rewound: false` with
   *   `_: 'completion_failed'` and all progress kept: a retry restores nothing again and only
   *   completes the transition.
   * - Legacy only (no shadow checkpoint in the range): `TurnCheckpointStore.rewindFromTurn` keeps
   *   its own progress file in the legacy store, with the same target binding and skip rules.
   */
  async rewindThreadFromTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly scope?: RewindScope;
  }): Promise<RewindTurnResult & { readonly scope: RewindScope; readonly turnsIncluded: number }> {
    const scope: RewindScope = input.scope ?? 'code';
    this.beginRewind(input.threadId);
    let reserved: string[] = [];
    try {
      await this.assertRewindThreadLive(input.threadId);
      const [bindingLookup, allShadow] = await Promise.all([
        this.worker
          .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: input.threadId })
          .then(
            (binding) => ({ ok: true as const, binding }),
            () => ({ ok: false as const, binding: null }),
          ),
        // `null` = the shadow inventory could not be read (never mistaken for "no checkpoints").
        this.checkpointManager.listCheckpoints(input.threadId).catch(() => null),
      ]);
      if (allShadow === null) {
        // Refused before either store writes: a legacy-only restore would otherwise run while
        // later shadow checkpoints of the range stay unrestored.
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'checkpoint_read_failed' },
          attemptReason: 'checkpoint_read_failed',
          scope,
          turnsIncluded: 0,
        };
      }
      if (!bindingLookup.ok) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'checkout_unknown' },
          attemptReason: 'checkout_unknown',
          scope,
          turnsIncluded: 0,
        };
      }
      const binding = bindingLookup.binding;
      const legacyRoot = binding?.rootPath ?? this.defaultWorktreeRoot;
      // Snapshot the canonical key from this binding read so a symlink retarget during
      // `reserveRewindRoots` is detected even when the raw binding string stays the same.
      const legacyRootKey = legacyRoot ? canonicalWorktreeKey(legacyRoot) : undefined;
      // Filesystem identity of the bound root (junctions / symlinks resolved), pinned in the same
      // synchronous step as the legacy inventory read below. Every later legacy read or write
      // re-checks it with no `await` in between, so a junction retargeted to another checkout
      // during the awaits never lets a snapshot of this checkout delete or overwrite files there.
      const legacyIdentity = (): string | null => {
        if (!legacyRoot) return null;
        try {
          return canonicalWorktreeKey(realpathSync.native(legacyRoot));
        } catch {
          return null;
        }
      };
      const pinnedLegacyIdentity = legacyIdentity();
      const legacyRootStillPinned = (): boolean => legacyIdentity() === pinnedLegacyIdentity;
      const legacyManifests = legacyRoot
        ? this.checkpointStore.listTurnCheckpoints(input.threadId, legacyRoot)
        : [];
      const targetLegacy = legacyManifests.find((m) => m.turnId === input.turnId) ?? null;
      const targetShadow = allShadow.find((c) => c.turnId === input.turnId) ?? null;
      // First shadow checkpoint of the range: the target's own, else (legacy-only target: pre-v30
      // or failed capture) the first later, not-yet-rewound one of the bound root's own checkout.
      let shadowStart: CheckpointRecord | null = targetShadow;
      // Set when a Git probe failed, so whether the bound root shares the shadow checkout is not
      // known: the rewind is refused before any write rather than guessing either way.
      let checkoutUnknown = false;
      if (!shadowStart && targetLegacy && legacyRoot && scope !== 'conversation') {
        for (const c of allShadow) {
          if (c.rewoundAt !== null || c.createdAt < targetLegacy.createdAt) continue;
          const relation = await this.checkoutRelation(
            c.worktreeRoot,
            legacyRoot,
            c.kind === 'git',
          );
          if (relation === 'unknown') {
            checkoutUnknown = true;
            break;
          }
          if (relation === 'same') {
            shadowStart = c;
            break;
          }
        }
      }
      // Legacy snapshots are merged only when the bound root lies in the shadow checkpoint's own
      // checkout (a subdirectory of it is fine; a distinct nested or unrelated checkout is not).
      const relation =
        shadowStart !== null && legacyRoot !== undefined
          ? await this.checkoutRelation(
              shadowStart.worktreeRoot,
              legacyRoot,
              shadowStart.kind === 'git',
            )
          : 'different';
      if (relation === 'unknown') checkoutUnknown = true;
      const legacyInCheckout = relation === 'same';
      if (checkoutUnknown) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'checkout_unknown' },
          attemptReason: 'checkout_unknown',
          scope,
          turnsIncluded: 0,
        };
      }
      // A directly targeted shadow checkpoint from a previous checkout (after the thread was
      // rebound to a different checkout, or with no bound root) must not silently rewrite the old
      // checkout without naming it in confirmation: refuse before writing.
      if (shadowStart !== null && !legacyInCheckout) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'worktree_mismatch' },
          attemptReason: 'worktree_mismatch',
          scope,
          turnsIncluded: 0,
        };
      }
      reserved = await this.reserveRewindRoots(input.threadId, [
        shadowStart?.worktreeRoot,
        legacyRoot,
      ]);
      // Re-read the thread's bound folder under the reservation: a rebind that completed while the
      // reservation was awaited must not leave this restore authorized against the old checkout.
      const heldLookup = await this.worker
        .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: input.threadId })
        .then(
          (b) => ({ ok: true as const, binding: b }),
          () => ({ ok: false as const, binding: null }),
        );
      if (!heldLookup.ok) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'checkout_unknown' },
          attemptReason: 'checkout_unknown',
          scope,
          turnsIncluded: 0,
        };
      }
      const heldRoot = heldLookup.binding?.rootPath ?? this.defaultWorktreeRoot;
      const rootChanged =
        (heldRoot ? canonicalWorktreeKey(heldRoot) : undefined) !== legacyRootKey ||
        !legacyRootStillPinned();
      if (rootChanged) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'worktree_mismatch' },
          attemptReason: 'worktree_mismatch',
          scope,
          turnsIncluded: 0,
        };
      }

      if (!shadowStart) {
        return this.rewindFromTurn({
          threadId: input.threadId,
          turnId: input.turnId,
          scope: input.scope,
          ...(legacyRoot ? { worktreeRoot: legacyRoot } : {}),
        });
      }
      if (
        targetShadow &&
        targetShadow.rewoundAt === null &&
        targetShadow.kind === 'blobs' &&
        targetShadow.blobCount === 0 &&
        !(targetLegacy && Object.keys(targetLegacy.files).length > 0)
      ) {
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: 'no_checkpoint' },
          attemptReason: 'no_checkpoint',
          scope,
          turnsIncluded: 0,
        };
      }

      let plan: Awaited<ReturnType<DurableChatService['planLegacyFallback']>>;
      try {
        plan = await this.planLegacyFallback({
          threadId: input.threadId,
          turnId: input.turnId,
          shadowStart,
          allShadow,
          legacyRoot: legacyInCheckout ? legacyRoot : undefined,
          legacyManifests: legacyInCheckout ? legacyManifests : [],
          targetLegacy: legacyInCheckout ? targetLegacy : null,
          legacyRootPinned: legacyRootStillPinned,
        });
      } catch {
        // A checkpoint read failed while planning (or the bound root's filesystem identity changed
        // under it): refuse before either store writes.
        const reason = legacyRootStillPinned() ? 'checkpoint_read_failed' : 'worktree_mismatch';
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: { _: reason },
          attemptReason: reason,
          scope,
          turnsIncluded: 0,
        };
      }

      // A legacy restore was interrupted and the file no longer matches its snapshot: the user may
      // have edited it since, so nothing is written; the attempt is reset and the next request
      // runs fresh (with the usual confirmation).
      if (plan.unverifiedPending.length > 0) {
        const reset = await this.checkpointManager.resetRewindAttempt(shadowStart.checkpointId);
        return {
          rewound: false,
          restoredFiles: [],
          removedFiles: [],
          // Every path the cleared attempt restored (or may have) loses its retry protection.
          skippedFiles: reset ? rewindResetPaths(plan.priorShadowPaths, plan.priorLegacyPaths) : [],
          skippedReasons: { _: reset ? 'rewind_attempt_reset' : 'rewind_attempt_reset_failed' },
          attemptReason: reset ? 'rewind_attempt_reset' : 'rewind_attempt_reset_failed',
          scope,
          turnsIncluded: 0,
        };
      }

      // The attempt is bound to the requested target: a stuck attempt (another target, a new
      // downstream checkpoint, an unverifiable pending step) is reset before anything is written,
      // dropping its legacy progress too; the next request runs a fresh attempt.
      const shadowResult = await this.checkpointManager.rewindToTurn(
        input.threadId,
        shadowStart.turnId,
        { deferCompletion: true, targetTurnId: input.turnId },
      );
      // `refusal`, never the `_` key: a file named `_` skipped by the shadow restore (e.g.
      // `now_a_directory`) is a file-specific skip and the legacy snapshots must still be restored.
      if (shadowResult.refusal !== undefined) {
        // Refused before writing (`already_rewound`, `untracked_conflict`, `git_failed`,
        // `rewind_attempt_reset`, ...): legacy snapshots must not be applied on their own. A reset
        // also lists the cleared attempt's legacy paths (in shadow coordinates).
        const skippedFiles =
          shadowResult.refusal === 'rewind_attempt_reset'
            ? rewindResetPaths(shadowResult.skippedFiles, plan.priorLegacyPaths)
            : shadowResult.skippedFiles;
        return {
          rewound: false,
          restoredFiles: shadowResult.restoredFiles,
          removedFiles: shadowResult.removedFiles,
          skippedFiles,
          skippedReasons: shadowResult.skippedReasons,
          attemptReason: shadowResult.refusal,
          scope,
          turnsIncluded: shadowResult.rewoundTurnIds.length,
        };
      }

      // One snapshot at a time, each recorded durably with the shadow attempt once restored, so a
      // retry (also after a restart) never rewrites a legacy path an earlier attempt finished.
      const legacyRestored: string[] = [];
      const legacyRemoved: string[] = [];
      const legacySkipped: Record<string, string> = Object.create(null);
      // Interrupted steps already at their snapshot finished before the stop: record them.
      await this.checkpointManager.recordLegacyRewindProgress(
        shadowStart.checkpointId,
        plan.verifiedPending,
      );
      // Write-ahead per snapshot: pending (durable) before the file is touched, done after. A failed
      // pending write aborts before the file changes; a failed done write leaves it pending, which a
      // retry verifies against the snapshot instead of rewriting blindly, and returns a structured
      // partial result reporting everything already restored/removed plus the progress error.
      for (const snap of legacyRoot ? plan.toApply : []) {
        const key = plan.toShadowRel(snap.relativePath) ?? snap.relativePath;
        try {
          await this.checkpointManager.recordLegacyRewindPending(shadowStart.checkpointId, [key]);
        } catch (err) {
          legacySkipped[snap.relativePath] =
            `progress_record_failed: ${err instanceof Error ? err.message : String(err)}`;
          break;
        }
        // Synchronously before the (synchronous) restore: the bound root must still be the
        // checkout the inventory was read from. Otherwise stop; shadow changes already made are
        // reported below and the rewind stays incomplete (retryable).
        if (!legacyRootStillPinned()) {
          legacySkipped[snap.relativePath] = 'worktree_changed';
          await this.checkpointManager
            .clearLegacyRewindPending(shadowStart.checkpointId, [key])
            .catch(() => undefined);
          break;
        }
        const one = this.checkpointStore.restoreSelectedSnapshots(legacyRoot as string, [snap]);
        legacyRestored.push(...one.restoredFiles);
        legacyRemoved.push(...one.removedFiles);
        Object.assign(legacySkipped, one.skippedReasons ?? {});
        if ((one.skippedFiles ?? []).length === 0) {
          try {
            await this.checkpointManager.recordLegacyRewindProgress(shadowStart.checkpointId, [
              key,
            ]);
          } catch (err) {
            legacySkipped[snap.relativePath] =
              `progress_record_failed: ${err instanceof Error ? err.message : String(err)}`;
            break;
          }
        } else {
          // Skipped before the file changed (missing blob, atomic write failed, ...).
          try {
            await this.checkpointManager.clearLegacyRewindPending(shadowStart.checkpointId, [key]);
          } catch (err) {
            legacySkipped[snap.relativePath] =
              `${legacySkipped[snap.relativePath] ?? 'restore_failed'} (progress_clear_failed: ${err instanceof Error ? err.message : String(err)})`;
            break;
          }
        }
      }
      const legacyResult: RewindTurnResult = {
        rewound: Object.keys(legacySkipped).length === 0,
        restoredFiles: legacyRestored,
        removedFiles: legacyRemoved,
        skippedFiles: Object.keys(legacySkipped),
        skippedReasons: legacySkipped,
      };
      const toShadowCoords = (rel: string): string => plan.toShadowRel(rel) ?? rel;
      const restoredFiles = [
        ...new Set([
          ...shadowResult.restoredFiles,
          ...legacyResult.restoredFiles.map(toShadowCoords),
        ]),
      ].sort();
      const removedFiles = [
        ...new Set([
          ...shadowResult.removedFiles,
          ...legacyResult.removedFiles.map(toShadowCoords),
        ]),
      ].sort();
      // Null prototype: a path named `__proto__` must stay an own key.
      const skippedReasons: Record<string, string> = Object.assign(
        Object.create(null),
        shadowResult.skippedReasons,
      );
      for (const [rel, reason] of Object.entries(legacyResult.skippedReasons ?? {})) {
        skippedReasons[toShadowCoords(rel)] = reason;
      }
      let rewound = shadowResult.rewound && legacyResult.rewound;
      let attemptReason: string | undefined;
      // Durable completion marks the checkpoints rewound and drops all progress at once. If it
      // fails, the rewind is reported incomplete with its progress kept: a retry restores nothing
      // again and only finishes the transition.
      if (
        rewound &&
        !(await this.completeShadowRewind(input.threadId, shadowStart, shadowResult, {
          restoredCount: restoredFiles.length,
          removedCount: removedFiles.length,
        }))
      ) {
        rewound = false;
        skippedReasons._ = 'completion_failed';
        attemptReason = 'completion_failed';
      }
      return {
        rewound,
        ...(attemptReason ? { attemptReason } : {}),
        restoredFiles,
        removedFiles,
        // Built from the per-store file lists, not `skippedReasons` keys: `_` there may be the
        // whole-rewind `completion_failed` reason, yet a file named `_` must stay listed.
        skippedFiles: [
          ...new Set([
            ...shadowResult.skippedFiles,
            ...(legacyResult.skippedFiles ?? []).map(toShadowCoords),
          ]),
        ].sort(),
        skippedReasons,
        scope,
        turnsIncluded: new Set([...plan.legacyTurnIds, ...shadowResult.rewoundTurnIds]).size,
      };
    } finally {
      this.endRewind(input.threadId, reserved);
    }
  }

  /**
   * Marks a deferred shadow rewind complete. Never throws; `false` when the durable completion
   * failed (checkpoints not marked rewound, progress kept for a retry).
   */
  private async completeShadowRewind(
    threadId: string,
    shadowStart: CheckpointRecord,
    result: CheckpointRewindResult,
    counts: { readonly restoredCount: number; readonly removedCount: number },
  ): Promise<boolean> {
    return this.checkpointManager
      .completeRewind(threadId, shadowStart.turnId, result.downstreamCheckpointIds ?? [], counts)
      .then(
        () => true,
        () => false,
      );
  }

  /**
   * Picks the legacy (`TurnCheckpointStore`) snapshots a mixed rewind starting at `shadowStart`
   * must apply after the shadow restore: per path the earliest snapshot across both stores wins
   * (legacy of the target turn always; legacy of the same turn as the shadow coverage too, since
   * it is that turn's per-file fallback). Shadow coverage of a path is the start checkpoint's Git
   * snapshot (`coversPath`) or the earliest first-touch blob among the same-root downstream
   * checkpoints. Legacy paths are compared in the shadow root's coordinates; the caller passes no
   * legacy manifests unless the bound root is in the shadow checkpoint's own checkout. Paths the
   * attempt's durable progress lists as restored (same target) are not applied again.
   */
  private async planLegacyFallback(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly shadowStart: CheckpointRecord;
    readonly allShadow: readonly CheckpointRecord[];
    readonly legacyRoot: string | undefined;
    readonly legacyManifests: readonly TurnCheckpointManifest[];
    readonly targetLegacy: TurnCheckpointManifest | null;
    /** False once the bound root's filesystem identity changed since the inventory read: throws. */
    readonly legacyRootPinned?: () => boolean;
  }): Promise<{
    readonly toApply: PreEditFileSnapshot[];
    readonly legacyTurnIds: readonly string[];
    readonly toShadowRel: (legacyRel: string) => string | null;
    /** Legacy paths (shadow coordinates) the shadow attempt's stored progress lists, any target. */
    readonly priorLegacyPaths: readonly string[];
    /** Shadow paths (completed + pending) the attempt's stored progress lists, any target. */
    readonly priorShadowPaths: readonly string[];
    /** Pending legacy steps (shadow coordinates) already at their snapshot: finished. */
    readonly verifiedPending: readonly string[];
    /** Pending legacy steps whose interrupted outcome cannot be verified: reset the attempt. */
    readonly unverifiedPending: readonly string[];
  }> {
    const { shadowStart } = input;
    const shadowKey = canonicalWorktreeKey(shadowStart.worktreeRoot);
    const offset = input.legacyRoot
      ? DurableChatService.legacyRootOffset(shadowStart.worktreeRoot, input.legacyRoot)
      : null;
    const toShadowRel = (legacyRel: string): string | null =>
      offset === null ? null : offset ? `${offset}/${legacyRel}` : legacyRel;
    // Windows (drive / UNC) roots are case-insensitive: compare paths case-folded there.
    const foldCase = /^[a-z]:|^\/\//.test(shadowKey);
    const ident = (rel: string): string => (foldCase ? rel.toLowerCase() : rel);

    const startIdx = input.allShadow.findIndex((c) => c.checkpointId === shadowStart.checkpointId);
    const downstream = input.allShadow
      .slice(Math.max(0, startIdx))
      .filter((c) => c.rewoundAt === null && canonicalWorktreeKey(c.worktreeRoot) === shadowKey);
    const downstreamTurnIds = new Set(downstream.map((c) => c.turnId));
    const rangeStart = Math.min(
      shadowStart.createdAt,
      input.targetLegacy?.createdAt ?? Number.POSITIVE_INFINITY,
    );
    const relevant = input.legacyManifests.filter(
      (m) =>
        m.turnId === input.turnId || downstreamTurnIds.has(m.turnId) || m.createdAt >= rangeStart,
    );
    const turnTime = new Map<string, number>();
    const noteTime = (turnId: string, at: number): void => {
      const prev = turnTime.get(turnId);
      if (prev === undefined || at < prev) turnTime.set(turnId, at);
    };
    for (const c of downstream) noteTime(c.turnId, c.createdAt);
    for (const m of relevant) noteTime(m.turnId, m.createdAt);

    // Earliest legacy snapshot per path; the target turn's own manifest first.
    const ordered = [
      ...relevant.filter((m) => m.turnId === input.turnId),
      ...relevant.filter((m) => m.turnId !== input.turnId),
    ];
    const earliest = new Map<
      string,
      {
        readonly snap: PreEditFileSnapshot;
        readonly turnId: string;
        readonly shadowRel: string | null;
      }
    >();
    for (const manifest of ordered) {
      for (const snap of Object.values(manifest.files)) {
        const shadowRel = toShadowRel(snap.relativePath);
        const id = shadowRel === null ? `\u0000${snap.relativePath}` : ident(shadowRel);
        if (!earliest.has(id)) earliest.set(id, { snap, turnId: manifest.turnId, shadowRel });
      }
    }

    // Legacy paths an unfinished attempt for this same target already restored (durable, keyed by
    // the shadow checkpoint's attempt and its target turn; another target's attempt is refused by
    // `rewindToTurn` before anything is applied). Progress is in shadow-root coordinates, so a
    // thread rebound to another folder of the same checkout never matches a path it did not write.
    const progress = await this.checkpointManager.getRewindProgress(shadowStart.checkpointId);
    const sameTarget =
      progress !== null &&
      (progress.targetTurnId === null || progress.targetTurnId === input.turnId);
    const done = new Set(sameTarget ? progress.legacyCompletedPaths.map(ident) : []);
    // Write-ahead pending steps: at the snapshot already => finished; otherwise the outcome is
    // unknown (the user may have edited the file since) and the attempt must be reset unwritten.
    const verifiedPending: string[] = [];
    const unverifiedPending: string[] = [];
    // Legacy files are read below (no `await` until the loop ends): the root must still be pinned.
    if (input.legacyRootPinned && !input.legacyRootPinned()) {
      throw new Error('legacy root identity changed');
    }
    if (sameTarget) {
      for (const rel of progress.legacyPendingPaths) {
        const pick = earliest.get(ident(rel));
        if (
          pick &&
          input.legacyRoot !== undefined &&
          this.checkpointStore.isAtSnapshot(input.legacyRoot, pick.snap)
        ) {
          verifiedPending.push(rel);
          done.add(ident(rel));
        } else {
          unverifiedPending.push(rel);
        }
      }
    }
    const shadowFirst = new Map<string, string>();
    if (earliest.size > 0 && offset !== null) {
      for (const cp of downstream) {
        if (cp.blobCount === 0) continue;
        // A failed read propagates (the rewind is refused before any write): treating it as
        // "no shadow coverage" would let a legacy snapshot overwrite the shadow restore.
        const blobs = await this.checkpointManager.listCheckpointBlobs(cp.checkpointId);
        for (const blob of blobs) {
          const id = ident(blob.relPath);
          if (!shadowFirst.has(id)) shadowFirst.set(id, cp.turnId);
        }
      }
    }
    const toApply: PreEditFileSnapshot[] = [];
    for (const [id, pick] of earliest) {
      if (pick.shadowRel !== null && done.has(ident(pick.shadowRel))) continue;
      let shadowTurn: string | undefined;
      if (pick.shadowRel !== null) {
        shadowTurn =
          shadowStart.kind === 'git' &&
          // `strict`: a failed Git probe throws (refused as `checkpoint_read_failed` before either
          // store writes) instead of reading as "not covered" and letting a later legacy snapshot
          // overwrite the Git restore.
          (await this.checkpointManager.coversPath(shadowStart, pick.shadowRel, { strict: true }))
            ? shadowStart.turnId
            : shadowFirst.get(id);
      }
      const legacyWins =
        shadowTurn === undefined ||
        pick.turnId === input.turnId ||
        pick.turnId === shadowTurn ||
        (turnTime.get(pick.turnId) ?? Number.POSITIVE_INFINITY) <
          (turnTime.get(shadowTurn) ?? Number.POSITIVE_INFINITY);
      if (legacyWins) toApply.push(pick.snap);
    }
    return {
      toApply,
      legacyTurnIds: relevant.map((m) => m.turnId),
      toShadowRel,
      priorLegacyPaths: [
        ...(progress?.legacyCompletedPaths ?? []),
        ...(progress?.legacyPendingPaths ?? []),
      ],
      priorShadowPaths: [...(progress?.completedPaths ?? []), ...(progress?.pendingPaths ?? [])],
      verifiedPending,
      unverifiedPending,
    };
  }

  /**
   * `legacyRoot` relative to `shadowRoot` (`/`-separated, `''` when they are the same root), or
   * `null` when `legacyRoot` is not inside `shadowRoot`. Keeps the on-disk spelling when possible.
   */
  private static legacyRootOffset(shadowRoot: string, legacyRoot: string): string | null {
    const shadowKey = canonicalWorktreeKey(shadowRoot);
    const legacyKey = canonicalWorktreeKey(legacyRoot);
    if (!worktreeKeyContains(shadowKey, legacyKey)) return null;
    if (shadowKey === legacyKey) return '';
    const real = (p: string): string => {
      try {
        return realpathSync.native(p);
      } catch {
        return p;
      }
    };
    const rel = relative(real(shadowRoot), real(legacyRoot)).replaceAll('\\', '/');
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
    return legacyKey.slice(shadowKey.length).replace(/^\/+/, '');
  }

  /**
   * Turn ids of `threadId` with a usable code checkpoint, oldest first by capture time across the
   * legacy and shadow stores (deduped; the newest `CHECKPOINT_TURN_LIST_CAP` kept). Shadow rows
   * that are rewound (and a legacy manifest of the same turn), or `blobs` rows without any stored
   * file (see `rewindThreadFromTurn`), are not listed; legacy-only turns stay listed. Resolves the
   * bound worktree like `rewindThreadFromTurn`; with no known root only shadow
   * checkpoints are listed (`process.cwd()` is never scanned).
   */
  async listCheckpointTurnIds(threadId: string): Promise<string[]> {
    const binding = await this.worker
      .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId })
      .catch(() => null);
    const root = binding?.rootPath ?? this.defaultWorktreeRoot;
    const firstAt = new Map<string, number>();
    const note = (turnId: string, at: number): void => {
      if (!UUID_LIKE.test(turnId)) return;
      const prev = firstAt.get(turnId);
      if (prev === undefined || at < prev) firstAt.set(turnId, at);
    };
    const shadow = await this.checkpointManager.listCheckpoints(threadId).catch(() => []);
    // A turn whose shadow row is rewound is no rewind point, even if its legacy manifest remains.
    const rewound = new Set(shadow.filter((c) => c.rewoundAt !== null).map((c) => c.turnId));
    if (root) {
      for (const m of this.checkpointStore.listTurnCheckpoints(threadId, root)) {
        if (rewound.has(m.turnId)) continue;
        if (Object.keys(m.files).length > 0) note(m.turnId, m.createdAt);
      }
    }
    for (const c of shadow) {
      if (c.rewoundAt !== null) continue;
      if (c.kind === 'blobs' && c.blobCount === 0) continue;
      note(c.turnId, c.createdAt);
    }
    // Stable sort: equal timestamps keep insertion order (legacy, then shadow).
    const ids = [...firstAt.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
    return ids.slice(-CHECKPOINT_TURN_LIST_CAP);
  }

  /** Buffers a mid-stream user prompt when `threadId` has an active turn. */
  enqueueMidStreamTurn(input: {
    readonly id: string;
    readonly threadId: string;
    readonly prompt: string;
    readonly mode: SendQueueMode;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): { readonly accepted: boolean; readonly position: number; readonly mode: SendQueueMode } {
    return this.turnQueueController.enqueue({
      id: input.id,
      threadId: input.threadId,
      prompt: input.prompt,
      mode: input.mode,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
  }

  /**
   * Promotes a buffered `'queue'` follow-up to `'steer'` so it injects at the next tool boundary.
   * Refused (false, no mutation) on an idle thread: steer notes are not persisted and never
   * auto-dispatch, so promoting there would strand the item or leak it into an unrelated turn.
   */
  promoteQueuedTurnToSteer(threadId: string, itemId: string): boolean {
    return this.turnQueueController.promoteToSteer(threadId, itemId);
  }

  /** Cancels a buffered `'steer'` or `'queue'` follow-up for `threadId`. */
  cancelQueuedTurn(threadId: string, itemId: string): boolean {
    const cancelled = this.turnQueueController.cancel(threadId, itemId);
    if (cancelled) {
      this.retireRetainedQueuedTurn(DurableChatService.queuedSendCommandId(itemId), threadId);
    }
    return cancelled;
  }

  /** Drops the retained prompts of `threadId`'s other sends: a new start closed their turns. */
  private evictRetainedTurnsOfThread(threadId: string, exceptCmdId: string): void {
    for (const [cmdId, retained] of this.retainedQueuedTurns) {
      if (cmdId !== exceptCmdId && retained.threadId === threadId) {
        this.retainedQueuedTurns.delete(cmdId);
      }
    }
  }

  /**
   * Closes (`stopped`, `interrupted`) the admitted-but-unlaunched turn retained for queued send
   * `cmdId`, if any: once its delivery is cancelled or settled without a launch, no replay will
   * ever launch it, so it must not stay open. The retirement stays pending (`retiringQueuedTurns`:
   * a send with that command id is refused, never launched) until the worker confirms
   * `finishTurn`; a failed write is retried with the same command id (`retireRetryDelaysMs`). When
   * every retry fails the send stays refused; engine-start recovery closes the open turn. Idempotent.
   */
  private retireRetainedQueuedTurn(cmdId: string, threadId: string): void {
    const retained = this.retainedQueuedTurns.get(cmdId);
    if (!retained || retained.threadId !== threadId) return;
    this.retainedQueuedTurns.delete(cmdId);
    this.retiringQueuedTurns.set(cmdId, { threadId, turnId: retained.turnId });
    const attempt = (retry: number): void => {
      void this.worker
        .turn('finishTurn', {
          principalId: this.principalId,
          threadId,
          turnId: retained.turnId,
          commandId: `${cmdId}:cancel`.slice(0, 64),
          status: 'stopped',
          needsReview: false,
          reason: 'interrupted',
          usage: null,
        })
        .then(
          () => {
            this.retiringQueuedTurns.delete(cmdId);
          },
          () => {
            const delay = this.retireRetryDelaysMs[retry];
            if (delay === undefined) return;
            setTimeout(() => attempt(retry + 1), delay).unref?.();
          },
        );
    };
    attempt(0);
  }

  /** Lists pending buffered `'steer'` and `'queue'` follow-ups for `threadId`. */
  listQueuedTurns(threadId: string) {
    return this.turnQueue.list(threadId);
  }

  /**
   * Serializes buffered `'steer'` and `'queue'` items into strict wire `QueuedFollowUpItem[]`.
   * The wire `prompt` is always the user's original text (`metadata.payload.prompt`), never the
   * hook-expanded steer text: extension context must not reach the UI or be re-drafted by Edit.
   */
  private serializeQueueItems(threadId: string): QueuedFollowUpItem[] {
    return serializeQueuedFollowUps(this.turnQueue, threadId);
  }

  /** Pushes `queue.updated` to subscribed IPC pipe clients whenever a thread's queue changes. */
  private emitQueueUpdated(threadId: string): void {
    this.emitGenUiFrame({
      v: PROTOCOL_VERSION,
      id: `qu-${randomUUID()}`,
      type: 'queue.updated',
      payload: {
        threadId,
        items: this.serializeQueueItems(threadId),
      },
    });
  }

  private readThreadProgress(threadId: string): Promise<ThreadProgressFacts> {
    return this.worker.threadOp<ThreadProgressFacts>('getThreadProgress', {
      principalId: this.principalId,
      threadId,
    });
  }

  private async threadRoot(
    threadId: string,
  ): Promise<{ readonly root: string | null; readonly distro?: string }> {
    const binding = await this.worker
      .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId })
      .catch(() => null);
    return {
      root: binding?.rootPath ?? this.defaultWorktreeRoot ?? null,
      ...(binding?.distro ? { distro: binding.distro } : {}),
    };
  }

  private async buildRecap(
    threadId: string,
    facts: ThreadProgressFacts,
  ): Promise<SessionRecap | null> {
    const { root, distro } = await this.threadRoot(threadId);
    return buildSessionRecap({
      profileId: this.principalId,
      threadId,
      facts,
      status: root ? await this.worktreeStatus.read(root, distro) : null,
      now: Date.now(),
    });
  }

  /** Stores an automatic title when the setting and `title_source` allow it, then pushes it. */
  private async applyAutoTitle(
    threadId: string,
    title: string,
    source: 'auto_draft' | 'auto_refined' | 'acp_native',
  ): Promise<boolean> {
    try {
      if (!(await this.worker.threadOp<boolean>('getAutoTitles', {}))) return false;
      const saved = await this.worker.threadOp<ReturnType<ThreadOpsStore['setThreadTitle']>>(
        'setThreadTitle',
        { principalId: this.principalId, threadId, title, source },
      );
      if (saved.changed && UUID_LIKE.test(threadId)) {
        this.emitGenUiFrame({
          v: PROTOCOL_VERSION,
          id: `tt-${randomUUID()}`,
          type: 'thread_title_updated',
          payload: { threadId, title: saved.title, titleSource: saved.titleSource },
        });
      }
      return saved.changed;
    } catch {
      // A title is never worth failing a turn for.
      return false;
    }
  }

  /**
   * Titling phase 1. Runs beside the turn: it reads the submitted text and never changes it. The
   * store refuses it on any later turn, so this only decides whether phase 2 has work to do.
   */
  private startAutoTitle(threadId: string, turnId: string, submitted: string): void {
    const draft = draftThreadTitle(submitted);
    if (!draft) return;
    const stored = this.applyAutoTitle(threadId, draft.title, 'auto_draft');
    if (draft.confidence === 'high') return;
    this.lowConfidenceTitles.set(turnId, stored);
    evictOldest(this.lowConfidenceTitles, 64);
  }

  /** Titling phase 2: improves a low-confidence draft from what its turn produced. */
  private async refineAutoTitle(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly completed: boolean;
    readonly firstChecklistItem: string | null;
    readonly editedPath: string | null;
    readonly root: string | undefined;
    readonly assistantText: string;
  }): Promise<void> {
    const stored = this.lowConfidenceTitles.get(input.turnId);
    this.lowConfidenceTitles.delete(input.turnId);
    if (!input.completed || !(await stored)) return;
    const editedPath =
      input.editedPath && input.root && isAbsolute(input.editedPath)
        ? relative(input.root, input.editedPath).replaceAll('\\', '/')
        : input.editedPath;
    const symbols = editedPath
      ? this.astLedger.getSymbols(input.threadId, editedPath, input.root)
      : [];
    const title = refineThreadTitle({
      firstChecklistItem: input.firstChecklistItem,
      editedFile: editedPath
        ? { path: editedPath, symbol: symbols.length === 1 ? symbols[0]?.name : null }
        : null,
      assistantText: input.assistantText,
    });
    if (title) await this.applyAutoTitle(input.threadId, title, 'auto_refined');
  }

  /** Offers a pending rename to a live agent once; it stays pending until an agent accepts it. */
  private async forwardTitleToAgent(
    threadId: string,
    adapter: AdapterContract | undefined,
  ): Promise<void> {
    const title = this.pendingAgentTitles.get(threadId);
    if (title === undefined || !adapter?.setSessionTitle) return;
    if (this.offeredAgentTitles.get(adapter) === title) return;
    this.offeredAgentTitles.set(adapter, title);
    const sent = await adapter.setSessionTitle(title).catch(() => false);
    if (sent && this.pendingAgentTitles.get(threadId) === title) {
      this.pendingAgentTitles.delete(threadId);
    }
  }

  /** Pushes `context.compaction.state` so the timeline can show a live Compacting block. */
  private emitCompactionState(
    threadId: string,
    state: 'running' | 'done' | 'failed',
    manual: boolean,
    summaryMd?: string,
  ): void {
    if (!UUID_LIKE.test(threadId)) return;
    this.emitGenUiFrame({
      v: PROTOCOL_VERSION,
      id: `ccs-${randomUUID()}`,
      type: 'context.compaction.state',
      payload:
        state === 'running' && summaryMd
          ? { threadId, state, manual, summaryMd }
          : { threadId, state, manual },
    });
  }

  /** Pushes unsolicited `subagent.update` frames to subscribed IPC pipe clients (R10). */
  private emitSubagentUpdate(run: SubagentRunState): void {
    if (!run.parentThreadId || !run.parentTurnId) return;
    if (!UUID_LIKE.test(run.parentThreadId) || !UUID_LIKE.test(run.parentTurnId)) {
      // The wire schema requires UUID-like ids; log the drop by run id only (no ids/content).
      console.warn(
        `[durable-chat] subagent.update dropped: non-UUID parent ids (runId=${run.runId})`,
      );
      return;
    }
    this.emitGenUiFrame({
      v: PROTOCOL_VERSION,
      id: `su-${randomUUID()}`,
      type: 'subagent.update',
      payload: {
        threadId: run.parentThreadId,
        turnId: run.parentTurnId,
        run,
      },
    });
  }

  /**
   * Resolves whether subagents are on for the next turn/spawn: the persisted `enableSubagents` setting or
   * the dev env override. A failed settings read counts as disabled and is logged once (no content).
   * Also returns the live concurrency cap for the spawn tool description.
   *
   * `scope: 'exposure'` (default, turn launch) also counts subagents as off when every profile is
   * switched off, so no `spawn_subagent` tool is offered. `scope: 'request'` (spawn/dispatch
   * handling) checks only the master setting, so a request for a switched-off profile reaches the
   * per-profile check and is refused with `profile_disabled` and the enabled-profile summary.
   */
  private async resolveSubagentGate(
    scope: 'exposure' | 'request',
    root: string | null | undefined,
  ): Promise<{
    readonly enabled: boolean;
    readonly maxParallel: number;
  }> {
    const own = await this.projectOverrides?.get(root);
    const maxParallel = own?.subagentLimit ?? this.subagentOrchestrator.getEffectiveMaxParallel();
    if (this.subagentBridgeEnvOverride) return { enabled: true, maxParallel };
    try {
      const state = await this.subagentOrchestrator.getSettings();
      return {
        enabled: resolveSubagentsEnabled(
          scope === 'request'
            ? { enableSubagents: own?.subagents ?? state.settings.enableSubagents }
            : {
                ...state.settings,
                enableSubagents: own?.subagents ?? state.settings.enableSubagents,
                profiles: state.settings.profiles.map((profile) => inProject(profile, own)),
              },
          this.subagentBridgeEnvOverride,
        ),
        maxParallel,
      };
    } catch {
      if (!this.subagentSettingsReadFailureLogged) {
        this.subagentSettingsReadFailureLogged = true;
        console.warn(
          '[durable-chat] subagent settings read failed; treating subagents as disabled',
        );
      }
      return { enabled: false, maxParallel };
    }
  }

  /** The project's own environment variables for a program that starts in `root`. */
  private async projectEnv(
    root: string | null | undefined,
  ): Promise<Readonly<Record<string, string>>> {
    return (await this.projectOverrides?.env(root)) ?? {};
  }

  /** The context settings in effect in `root`: the app's, with the project's own on top. */
  private async contextSettingsIn(root: string | null | undefined): Promise<ContextSettings> {
    const app = await this.worker.contextOp<ContextSettings>('getContextSettings');
    return (await this.projectOverrides?.contextSettings(app, root)) ?? app;
  }

  /** Returns the orchestrator owned or attached to this chat service. */
  getSubagentOrchestrator(): SubagentOrchestrator {
    return this.subagentOrchestrator;
  }

  /** Returns the resolved GenUI tier and optional degradation reason recorded for `turnId`. */
  getTurnGenUiMetadata(turnId: string):
    | {
        readonly effectiveTier: UiCapabilityTier;
        readonly degradedReason?: 'acp_guided_tools_unbridged';
      }
    | undefined {
    return this.turnGenUiMeta.get(turnId);
  }

  /** Returns the loopback mock preview server base URL if already started. */
  getMockPreviewBaseUrl(): string | null {
    return this.mockPreviewServer.getBaseUrl();
  }

  /** Lazily starts the loopback mock preview server for Tier 1 / Tier 2 mocks. */
  ensureMockPreviewServer(worktreeRoot?: string): string {
    return this.mockPreviewServer.ensureStarted(worktreeRoot ?? this.defaultWorktreeRoot);
  }

  private emitOpenMockPreviewIfNeeded(
    threadId: string,
    turnId: string,
    paths: readonly string[] | undefined,
    worktreeRoot?: string,
  ): void {
    if (!paths || paths.length === 0) return;
    const root = worktreeRoot ?? this.defaultWorktreeRoot;
    for (const candidate of paths) {
      const subPath = extractTier2MockSubPath(candidate, root);
      if (!subPath) continue;
      const url = this.mockPreviewServer.getMockUrl(subPath, root);
      this.mockPreviewServer.notifyReload(subPath, root);
      const rawTitle = subPath
        .replace(/\.(?:html?|htm)$/i, '')
        .split('/')
        .pop()
        ?.replace(/[-_]+/g, ' ')
        .trim();
      const title =
        rawTitle && rawTitle.length > 0
          ? rawTitle.replace(/\b\w/g, (ch) => ch.toUpperCase())
          : 'Mock Preview';
      this.emitGenUiFrame({
        v: PROTOCOL_VERSION,
        id: `mock-open-${randomUUID().slice(0, 8)}`,
        type: 'open_mock_preview',
        payload: {
          threadId,
          turnId,
          url,
          title,
          filePath: `.usagii/mocks/${subPath}`,
        },
      });
    }
  }

  private emitGenUiFrame(msg: Message): void {
    for (const listener of this.genUiListeners) {
      try {
        listener(msg);
      } catch {
        // Outbound listeners must never break turn execution.
      }
    }
  }

  /**
   * Stops every active turn, cancels (and suppresses) delayed self-heals, and marks every dispatched
   * self-heal send still in flight (e.g. awaiting its prompt hooks) cancelled, so it never admits a
   * turn, also when its hooks return after this resolves. The mock preview server stays up so
   * existing receipt URLs keep working (disposed only by {@link disposeMockPreviewServer}).
   */
  async abortAll(): Promise<void> {
    this.abortingAllCount += 1;
    const cancelPendingSelfHeals = (): void => {
      for (const pending of [...this.pendingSelfHealDispatches]) {
        this.cancelPendingSelfHeal(pending);
      }
      // A dispatched self-heal still awaiting its prompt hooks could admit a turn once this
      // returns: mark it cancelled so admission refuses it.
      for (const id of this.selfHealSendsInFlight.keys()) this.cancelledSelfHealSends.add(id);
    };
    cancelPendingSelfHeals();
    this.subagentBridgeSessions.clear();
    // Mark every active turn stopped *before* the first await so no turn finishing while subagents
    // tear down can slip past and register a post-abort self-heal or queued follow-up.
    const entries = [...this.activeTurns.values()];
    for (const active of entries) {
      active.stopRequested = true;
      active.abortController.abort();
      active.verifyAbort.abort();
      this.genUiCoordinator.abortTurn(active.threadId, active.turnId);
      active.approvals?.cancelAllPending('shutdown');
    }
    try {
      await this.subagentOrchestrator.abortAll().catch(() => undefined);
      await Promise.all(
        entries.map(async (active) => {
          await active.adapter.requestStop().catch(() => undefined);
          await active.done.catch(() => undefined);
        }),
      );
    } finally {
      cancelPendingSelfHeals();
      this.abortingAllCount = Math.max(0, this.abortingAllCount - 1);
    }
  }

  /** Final engine shutdown: closes the loopback mock preview server (receipt URLs stop resolving). */
  async disposeMockPreviewServer(): Promise<void> {
    await this.mockPreviewServer.close().catch(() => undefined);
  }

  /**
   * Immediate abort hook (AHP `abort_turn`): marks the thread's turn stopped, cancels its pending
   * approvals and starts adapter teardown (process-tree kill) without awaiting it. Returns false
   * when no turn is running on the thread.
   */
  requestAbortThread(threadId: string): boolean {
    for (const pending of [...this.pendingSelfHealDispatches]) {
      if (pending.threadId === threadId) this.cancelPendingSelfHeal(pending);
    }
    const active = this.activeTurns.get(threadId);
    if (!active || active.finished) return false;
    active.stopRequested = true;
    active.abortController.abort();
    active.verifyAbort.abort();
    this.genUiCoordinator.abortTurn(active.threadId, active.turnId);
    active.approvals?.cancelAllPending('stop');
    void active.adapter.requestStop().catch(() => undefined);
    return true;
  }

  /** True when the thread exists and belongs to this engine's principal. */
  async hasThread(threadId: string): Promise<boolean> {
    try {
      await this.worker.threadOp('openThreadFull', {
        principalId: this.principalId,
        threadId,
        afterSeq: null,
        limit: 1,
      });
      return true;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'not_found') return false;
      throw error;
    }
  }

  /**
   * Last-write-wins checklist toggle on the thread's latest checklist (AHP `toggle_checklist`).
   * Reads the current revision and retries once if a concurrent toggle moved it. Returns false
   * when the item does not exist.
   */
  async setLatestChecklistItem(
    threadId: string,
    itemId: string,
    checked: boolean,
    commandId: string,
  ): Promise<boolean> {
    const rows = await this.readAllThreadRows(threadId);
    const turnId = [...rows].reverse().find((r) => typeof r.turnId === 'string')?.turnId;
    if (!turnId) return false;
    const items = await this.worker.threadOp<ChecklistItem[]>('getChecklist', {
      principalId: this.principalId,
      threadId,
      turnId,
    });
    const found = items.find((item) => item.itemId === itemId);
    if (!found) return false;
    let revision: number = found.revision;
    type ToggleResult =
      | { stale: false; receipt: Receipt }
      | { stale: true; currentRevision: number; checked: boolean };
    for (let attempt = 0; attempt < 2; attempt++) {
      const res: ToggleResult = await this.worker.turn<ToggleResult>('toggleChecklist', {
        principalId: this.principalId,
        threadId,
        turnId,
        commandId: `${commandId}:${attempt}`,
        itemId,
        expectedRevision: revision,
        checked,
      });
      if (!res.stale) return true;
      if (res.checked === checked) return true;
      revision = res.currentRevision;
    }
    throw new DurableChatError('checklist_contended');
  }

  /** Adds a lifecycle listener next to the arbitrator's. Returns its remove function. */
  observeLifecycle(observer: DurableChatLifecycle): () => void {
    this.lifecycleObservers.add(observer);
    return () => this.lifecycleObservers.delete(observer);
  }

  private notifyLifecycle(fn: (lifecycle: DurableChatLifecycle) => void): void {
    for (const lifecycle of [this.lifecycle, ...this.lifecycleObservers]) {
      if (!lifecycle) continue;
      try {
        fn(lifecycle);
      } catch {
        // Lifecycle mirrors are best-effort and must never break a turn.
      }
    }
  }

  /** What a notification says about a chat: its title, its project folder and one reply. */
  async describeThread(
    threadId: string,
    turnId?: string,
  ): Promise<{ readonly title: string; readonly project: string | null; readonly reply: string }> {
    const [thread, binding, reply] = await Promise.all([
      this.worker.threadOp<{ readonly title: string }>('openThreadFull', {
        principalId: this.principalId,
        threadId,
        afterSeq: null,
        limit: 1,
      }),
      this.worker.acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId }),
      turnId
        ? this.worker.threadOp<string>('getTurnCommittedText', {
            principalId: this.principalId,
            threadId,
            turnId,
          })
        : '',
    ]);
    const root = binding?.rootPath ?? null;
    return {
      title: thread.title,
      project: root ? (root.split(/[\\/]/).filter(Boolean).at(-1) ?? null) : null,
      reply,
    };
  }

  /**
   * Handles one durable command. `context.signal` (from `EnginePipeServer`) aborts when the
   * sending pipe connection closes; only `genui.bridge.call` uses it (drop = cancel the card).
   */
  async handleCommand(
    msg: DurableInboundMessage,
    context?: { readonly signal?: AbortSignal },
  ): Promise<Message> {
    try {
      return await this.dispatch(msg, context);
    } catch (error) {
      const wireErr = toWireCode(error);
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: wireErr,
      };
    }
  }

  private async dispatch(
    msg: DurableInboundMessage,
    context?: { readonly signal?: AbortSignal },
  ): Promise<Message> {
    switch (msg.type) {
      case 'thread.create': {
        const side = msg.payload.kind === 'side';
        // A side chat is marked inside the create itself (one transaction), so a failure or a
        // crash can never leave it behind as an empty, listed "Side chat" session.
        const res = await this.worker.turn<{ threadId: string; receipt: Receipt }>('createThread', {
          principalId: this.principalId,
          title: msg.payload.title,
          commandId: msg.id,
          ...(side ? { side: { parentThreadId: msg.payload.parentThreadId ?? null } } : {}),
        });
        // An ephemeral side chat is out of the list and search, so it gets no title search doc.
        if (!side) {
          await this.worker.threadOp('upsertSearchDoc', {
            sourceId: `th:${res.threadId.slice(0, 36)}`,
            kind: 'turn',
            threadId: res.threadId,
            title: msg.payload.title,
            body: msg.payload.title,
          });
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId: res.threadId,
            turnId: null,
            firstSeq: res.receipt.firstSeq,
            lastSeq: res.receipt.lastSeq,
          },
        };
      }

      case 'thread.open': {
        const snapshot = await this.worker.threadOp<ReturnType<ThreadOpsStore['openThreadFull']>>(
          'openThreadFull',
          {
            principalId: this.principalId,
            threadId: msg.payload.threadId,
            afterSeq: msg.payload.afterSeq,
            limit: msg.payload.limit,
          },
        );
        // Resume follow-ups restored after an engine restart once a client opens the idle thread.
        // A peek (reading another session's transcript to attach it) never resumes them.
        if (
          msg.payload.afterSeq === null &&
          msg.payload.peek !== true &&
          !this.isTurnActive(msg.payload.threadId)
        ) {
          const threadId = msg.payload.threadId;
          setTimeout(() => {
            if (!this.isTurnActive(threadId)) this.dispatchNextQueuedTurn(threadId);
          }, 0);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.snapshot',
          payload: snapshot,
        };
      }

      case 'thread.send': {
        // The turn a mid-stream send was admitted against, recorded before any await: a Stop that
        // settles it while context resolves or hooks run cancels this send with the rest of the
        // buffer instead of letting it start a fresh turn on the now-idle thread.
        const admittedTurn = msg.payload.queueMode
          ? this.activeTurns.get(msg.payload.threadId)
          : undefined;
        // What the user submitted, kept for queue replay and `queue.*` responses. Client-supplied
        // `!file` / `!terminal` content is masked here, so it never persists or replays raw.
        let submittedPayload = msg.payload;
        if (msg.payload.prompt.includes('<context ')) {
          const sanitized = sanitizeUserTurnEnvelope(msg.payload.prompt, {
            maxBytes: THREAD_SEND_PROMPT_MAX_BYTES,
          });
          if (sanitized !== msg.payload.prompt) {
            submittedPayload = { ...msg.payload, prompt: sanitized };
          }
          // Composer pills: expand bare envelope refs into the *user turn* (never the prefix),
          // within the turn store's prompt limit. Any failure falls back to the sanitized text.
          const resolver =
            this.composerMentionResolver ??
            (await this.defaultComposerResolver({ threadId: msg.payload.threadId }).catch(
              () => null,
            ));
          const expanded = resolver
            ? await resolver
                .expandUserTurnEnvelope(sanitized, { maxBytes: THREAD_SEND_PROMPT_MAX_BYTES })
                .catch(() => null)
            : null;
          const prompt = expanded?.text ?? sanitized;
          if (prompt !== msg.payload.prompt) {
            msg = { ...msg, payload: { ...msg.payload, prompt } };
          }
        }
        // Inline shell runs the user marked "In next prompt" join this user turn's envelope. They
        // are only marked consumed once a new turn starts (below), so a refused send keeps them.
        // A queued follow-up (queueMode while a turn is active) never picks them up: it is
        // dispatched later as its own `thread.send`, which picks up whatever is pending then.
        // The pending read and the attach happen around admission; in the rare race where two
        // sends on one thread both read the same runs, `markRunsAttached` marks them for the first
        // started turn and skips the already attached ones (the second prompt still carries the
        // text, so a run can join two prompts in that window).
        const pendingShellRuns =
          msg.payload.queueMode && this.isTurnActive(msg.payload.threadId)
            ? []
            : (this.inlineShellPrompts?.getPendingPromptRuns(msg.payload.threadId) ?? []);
        if (pendingShellRuns.length > 0) {
          msg = {
            ...msg,
            payload: {
              ...msg.payload,
              prompt: prependTerminalRunsToPrompt(msg.payload.prompt, pendingShellRuns),
            },
          };
        }
        const { threadId, presetId, route, parts, queueMode } = msg.payload;
        // Hook result computed for a steer note; reused if the turn ended while hooks ran.
        let preHooked: { readonly persisted: string; readonly effective: string } | undefined;
        if (queueMode && this.isTurnActive(threadId)) {
          // Steer notes are injected straight into the running turn, so hooks run now. Queued
          // follow-ups run hooks when they are dispatched as a fresh `thread.send`.
          if (queueMode === 'steer') preHooked = await this.applyPromptHooks(msg.payload.prompt);
        }
        if (admittedTurn?.stopRequested) {
          // Stopped while this send was resolving: a stop clears everything buffered behind it.
          // Refused (never a buffered-looking receipt), so the sender keeps the draft to resend.
          throw new DurableChatError('send_stopped');
        }
        // Re-checked after the (possibly async) hooks: if the turn ended meanwhile, the prompt
        // starts a fresh turn below instead of being buffered on an idle thread, where a steer
        // note would never be persisted or dispatched and would leak into an unrelated turn.
        if (queueMode && this.isTurnActive(threadId)) {
          const active = this.activeTurns.get(threadId);
          // A steer was written for the turn it was sent during. When that turn ended and another
          // started while the steer resolved, it waits as a follow-up instead of redirecting the
          // successor turn.
          const bufferedMode =
            queueMode === 'steer' && admittedTurn && active !== admittedTurn ? 'queue' : queueMode;
          const bufferedPrompt =
            bufferedMode === 'steer'
              ? (preHooked ?? (await this.applyPromptHooks(msg.payload.prompt))).effective
              : msg.payload.prompt;
          const buffered = this.enqueueMidStreamTurn({
            id: msg.id,
            threadId,
            prompt: bufferedPrompt,
            mode: bufferedMode,
            metadata: { payload: submittedPayload },
          });
          if (!buffered.accepted) {
            throw new DurableChatError('thread_busy');
          }
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'thread.accepted',
            payload: {
              threadId,
              turnId: active?.turnId ?? randomUUID(),
              firstSeq: '0',
              lastSeq: '0',
            },
          };
        }
        const harnessId = route === 'acp' ? (msg.payload.harnessId ?? null) : null;
        const controls: TurnControls = {
          modelId: msg.payload.modelId ?? null,
          providerId: msg.payload.providerId ?? null,
          effort: msg.payload.effort ?? null,
          permission: msg.payload.permission ?? null,
          renderMode: msg.payload.renderMode ?? null,
        };
        // `input.receive` hooks: persist the rewritten text, send it plus extension context.
        // (Already run when a steer note fell through because its turn just ended.) A send
        // replaying its admitted-but-unlaunched turn reuses that turn's hook result, so a hook
        // whose rewrite drifts between runs can never launch a prompt the journal didn't record.
        const retainedForReplay = this.retainedQueuedTurns.get(msg.id);
        let hooked: { readonly persisted: string; readonly effective: string };
        if (preHooked) {
          hooked = preHooked;
        } else if (retainedForReplay?.threadId === threadId) {
          // The admitted rewrite is what the journal recorded, so that is what launches. The hooks
          // still run again for their current authorization decision: one that now blocks or fails
          // closed refuses the retry (the turn stays open and retained), never a stale allow.
          const current = await this.applyPromptHooks(msg.payload.prompt);
          // Extension context was never part of the journaled text: send the current hooks'
          // context (or none) after the admitted text, never the context captured at admission.
          const currentContext = current.effective.slice(current.persisted.length);
          hooked = {
            persisted: retainedForReplay.hooked.persisted,
            effective: `${retainedForReplay.hooked.persisted}${currentContext}`,
          };
        } else {
          hooked = await this.applyPromptHooks(msg.payload.prompt);
        }
        const prompt = hooked.persisted;
        const prepared = await this.prepareTurnLaunch({
          threadId,
          presetId,
          route,
          harnessId,
          providerId: controls.providerId ?? null,
          modelId: controls.modelId ?? null,
          permission: controls.permission,
          activeSkillPaths: msg.payload.activeSkillPaths,
          renderMode: controls.renderMode,
        });
        // Admission before anything durable: refuse if an unfinished rewind (live or durable from
        // a partial return / restart) holds this thread or workspace, and pin the worktree key so
        // a junction retarget during `startTurn` / `persistInitialTurnState` cannot slip past.
        const admittedRoot = prepared.worktreeRoot ?? this.defaultWorktreeRoot;
        const admittedResolved = admittedRoot
          ? await resolveCanonicalWorktreeKeyDetailed(admittedRoot)
          : undefined;
        const admittedRootKey = admittedResolved?.key;
        const pendingSelfHeal = this.selfHealAttempts.get(msg.id);
        if (
          pendingSelfHeal?.expectedWorktreeRootKey &&
          admittedRootKey !== pendingSelfHeal.expectedWorktreeRootKey
        ) {
          this.selfHealAttempts.delete(msg.id);
          throw new DurableChatError('invalid_request');
        }
        if (
          await this.isDurableRewindBlocking(
            threadId,
            admittedRootKey,
            admittedRoot,
            admittedResolved?.wslUnresolvedDistro,
          )
        ) {
          throw new DurableChatError('thread_busy');
        }
        // A self-heal send `abortAll()` cancelled while it awaited its hooks never admits a turn.
        if (this.cancelledSelfHealSends.has(msg.id)) throw new DurableChatError('thread_busy');
        // An abandoned queued send whose turn is still being closed never launches.
        if (this.retiringQueuedTurns.has(msg.id)) throw new DurableChatError('invalid_request');
        const releaseAdmission = this.admitTurnLaunch(
          threadId,
          admittedRoot,
          admittedRootKey,
          admittedResolved?.wslUnresolvedDistro,
        );
        let started: { turnId: string; receipt: Receipt; replayed?: boolean; open?: boolean };
        try {
          started = await this.worker.turn<{
            turnId: string;
            receipt: Receipt;
            replayed?: boolean;
            open?: boolean;
          }>('startTurn', {
            principalId: this.principalId,
            threadId,
            commandId: msg.id,
            prompt,
            // The submitted input (sanitized, before attachment expansion and hooks): a
            // retransmission of this command replays its receipt even when an attached file
            // changed or `input.receive` rewrites it differently this time (or after a restart).
            rawPrompt: submittedPayload.prompt,
            presetId,
            route,
            harnessId,
            retryOf: null,
            activeSkillPaths: msg.payload.activeSkillPaths,
            ...controls,
          });
          if (started.replayed && started.open !== true) {
            // Its turn is closed: no retry can launch it any more, so drop its retained prompt.
            this.retainedQueuedTurns.delete(msg.id);
          } else if (!started.replayed) {
            // A new start closed every earlier open turn of this thread (synthetic `turn.ended`):
            // their retained prompts can never launch.
            this.evictRetainedTurnsOfThread(threadId, msg.id);
            this.startAutoTitle(threadId, started.turnId, submittedPayload.prompt);
          }
          // Only a new start consumes the runs serialized into the prompt. A replayed frame
          // repeats its original admission (its stored prompt is the original one), so the runs
          // that were pending for it stay available for the next fresh send.
          if (!started.replayed && pendingShellRuns.length > 0) {
            this.inlineShellPrompts?.markRunsAttached(
              threadId,
              pendingShellRuns.map((run) => run.runId),
              started.turnId,
            );
          }
          // The same command already started this turn (a retried frame, or a queued follow-up
          // re-dispatched after a restart that hit between admission and its row's removal). A turn
          // that ended, or that this process already launched, is never started again: the reply
          // repeats the original acceptance. A turn still open that this process never launched was
          // admitted but its setup failed (recovery closes every open turn at startup, so an earlier
          // process's turn is never open here): its setup is finished and it is launched below.
          if (
            started.replayed &&
            (started.open !== true ||
              this.launchedTurnIds.has(started.turnId) ||
              this.activeTurns.get(threadId)?.turnId === started.turnId)
          ) {
            if (this.queuedSendCommandIds.has(msg.id)) {
              this.replayedNoLaunchCommandIds.add(msg.id);
            }
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'thread.accepted',
              payload: {
                threadId,
                turnId: started.turnId,
                firstSeq: started.receipt.firstSeq,
                lastSeq: started.receipt.lastSeq,
              },
            };
          }
          try {
            await this.persistInitialTurnState({
              threadId,
              turnId: started.turnId,
              prompt,
              parts,
            });
          } catch (setupErr) {
            // The turn is admitted and open but never launched: keep its admitted hook result so a
            // same-command retry finishes setup with the journaled prompt, not a new rewrite.
            this.retainedQueuedTurns.set(msg.id, { threadId, turnId: started.turnId, hooked });
            throw setupErr;
          }
          const autoVerifyAttempt = this.selfHealAttempts.get(msg.id)?.attempt ?? 1;
          this.selfHealAttempts.delete(msg.id);
          const launchResolved = admittedRoot
            ? await resolveCanonicalWorktreeKeyDetailed(admittedRoot)
            : undefined;
          const launchRootKey = launchResolved?.key;
          const unresolvedWslDistro =
            launchResolved?.wslUnresolvedDistro ?? admittedResolved?.wslUnresolvedDistro;
          // Registers the active turn synchronously, so the hold can be released right after.
          try {
            // Re-checked under the admission hold: a subscription disabled after the early check
            // stops this launch (the turn is closed below) instead of starting the adapter.
            if (route === 'acp' && harnessId && !prepared.endpoint) {
              await this.assertOfficialLaunchAllowed(harnessId, controls, prepared.distro);
            }
            this.launchTurnExecution({
              threadId,
              turnId: started.turnId,
              prompt: hooked.effective,
              presetId,
              route,
              harnessId,
              committedSeq: started.receipt.lastSeq,
              activeSkillPaths: msg.payload.activeSkillPaths,
              controls,
              autoVerify: { attempt: autoVerifyAttempt, sendPayload: msg.payload },
              ...(admittedRootKey ? { pinnedWorktreeRootKey: admittedRootKey } : {}),
              ...(launchRootKey ? { resolvedWorktreeRootKey: launchRootKey } : {}),
              ...(unresolvedWslDistro ? { unresolvedWslDistro } : {}),
              ...prepared,
            });
          } catch (launchErr) {
            // For a direct send (or any non-busy launch failure), close the just-started open turn
            // so it is never stranded without an adapter. Only a queued send that hit `thread_busy`
            // stays open so the queue's same-command replay launches it once unblocked.
            const keepOpenForQueueReplay =
              this.queuedSendCommandIds.has(msg.id) &&
              launchErr instanceof DurableChatError &&
              launchErr.code === 'thread_busy';
            if (keepOpenForQueueReplay) {
              this.retainedQueuedTurns.set(msg.id, { threadId, turnId: started.turnId, hooked });
            } else {
              await this.worker
                .turn('finishTurn', {
                  principalId: this.principalId,
                  threadId,
                  turnId: started.turnId,
                  commandId: `${msg.id}:abort`.slice(0, 64),
                  status: 'stopped',
                  needsReview: false,
                  reason: 'interrupted',
                  usage: null,
                })
                .catch(() => undefined);
            }
            throw launchErr;
          }
          this.retainedQueuedTurns.delete(msg.id);
          this.noteTurnLaunched(started.turnId);
        } finally {
          releaseAdmission();
          // A follow-up deferred while this launch held the thread resumes if the launch failed
          // (occupied threads, e.g. this one once its turn is active, stay deferred).
          this.resumeDeferredQueues();
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId,
            turnId: started.turnId,
            firstSeq: started.receipt.firstSeq,
            lastSeq: started.receipt.lastSeq,
          },
        };
      }

      case 'turn.stop': {
        const { threadId, turnId } = msg.payload;
        const active = this.activeTurns.get(threadId);
        if (!active || active.turnId !== turnId) {
          throw new DurableChatError('turn_not_running');
        }
        active.stopRequested = true;
        active.abortController.abort();
        active.verifyAbort.abort();
        this.genUiCoordinator.abortTurn(threadId, turnId);
        await active.adapter.requestStop();
        await active.done;
        const snap = await this.worker.turn<{ rows: readonly { seq: string }[] }>('openThread', {
          principalId: this.principalId,
          threadId,
          afterSeq: null,
          limit: 1,
        });
        const seq = active.committedSeq ?? snap.rows[0]?.seq ?? '1';
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: { threadId, turnId, firstSeq: seq, lastSeq: seq },
        };
      }

      case 'turn.retry': {
        const { threadId, turnId, controls: chosen } = msg.payload;
        if (this.activeTurns.has(threadId)) {
          throw new DurableChatError('thread_busy');
        }
        const meta = await this.worker.threadOp<ReturnType<ThreadOpsStore['getTurnPromptMeta']>>(
          'getTurnPromptMeta',
          { principalId: this.principalId, threadId, turnId },
        );
        if (meta.status !== 'stopped') {
          throw new DurableChatError('turn_not_retryable');
        }
        const retryHarnessId = meta.route === 'acp' ? meta.harnessId : null;
        // Policy may have changed since the original send: hooks re-run on retry too.
        const retryHooked = await this.applyPromptHooks(meta.prompt);
        const retryControls: TurnControls = chosen
          ? {
              modelId: chosen.modelId ?? null,
              providerId: chosen.providerId ?? null,
              effort: chosen.effort ?? null,
              permission: chosen.permission ?? null,
            }
          : {
              modelId: meta.modelId,
              providerId: meta.providerId,
              effort: meta.effort,
              permission: meta.permission,
            };
        const prepared = await this.prepareTurnLaunch({
          threadId,
          presetId: meta.presetId,
          route: meta.route,
          harnessId: retryHarnessId,
          providerId: retryControls.providerId ?? null,
          modelId: retryControls.modelId,
          permission: retryControls.permission,
          activeSkillPaths: meta.activeSkillPaths,
        });
        const retryRoot = prepared.worktreeRoot ?? this.defaultWorktreeRoot;
        const retryResolved = retryRoot
          ? await resolveCanonicalWorktreeKeyDetailed(retryRoot)
          : undefined;
        const retryRootKey = retryResolved?.key;
        if (
          await this.isDurableRewindBlocking(
            threadId,
            retryRootKey,
            retryRoot,
            retryResolved?.wslUnresolvedDistro,
          )
        ) {
          throw new DurableChatError('thread_busy');
        }
        const releaseAdmission = this.admitTurnLaunch(
          threadId,
          retryRoot,
          retryRootKey,
          retryResolved?.wslUnresolvedDistro,
        );
        let started: { turnId: string; receipt: Receipt };
        try {
          started = await this.worker.turn<{ turnId: string; receipt: Receipt }>('startTurn', {
            principalId: this.principalId,
            threadId,
            commandId: msg.id,
            prompt: meta.prompt,
            presetId: meta.presetId,
            route: meta.route,
            harnessId: retryHarnessId,
            retryOf: turnId,
            activeSkillPaths: meta.activeSkillPaths,
            ...retryControls,
          });
          await this.persistInitialTurnState({
            threadId,
            turnId: started.turnId,
            prompt: meta.prompt,
            parts: toPartDescriptors(await this.readTurnParts(threadId, turnId)),
          });
          const launchResolved = retryRoot
            ? await resolveCanonicalWorktreeKeyDetailed(retryRoot)
            : undefined;
          const launchRootKey = launchResolved?.key;
          const unresolvedWslDistro =
            launchResolved?.wslUnresolvedDistro ?? retryResolved?.wslUnresolvedDistro;
          try {
            // Re-checked under the admission hold, as for a send.
            if (meta.route === 'acp' && retryHarnessId && !prepared.endpoint) {
              await this.assertOfficialLaunchAllowed(
                retryHarnessId,
                retryControls,
                prepared.distro,
              );
            }
            this.launchTurnExecution({
              threadId,
              turnId: started.turnId,
              prompt: retryHooked.effective,
              presetId: meta.presetId,
              route: meta.route,
              harnessId: retryHarnessId,
              committedSeq: started.receipt.lastSeq,
              controls: retryControls,
              activeSkillPaths: meta.activeSkillPaths,
              ...(retryRootKey ? { pinnedWorktreeRootKey: retryRootKey } : {}),
              ...(launchRootKey ? { resolvedWorktreeRootKey: launchRootKey } : {}),
              ...(unresolvedWslDistro ? { unresolvedWslDistro } : {}),
              ...prepared,
            });
          } catch (launchErr) {
            await this.worker
              .turn('finishTurn', {
                principalId: this.principalId,
                threadId,
                turnId: started.turnId,
                commandId: `${msg.id}:abort`.slice(0, 64),
                status: 'stopped',
                needsReview: false,
                reason: 'interrupted',
                usage: null,
              })
              .catch(() => undefined);
            throw launchErr;
          }
        } finally {
          releaseAdmission();
          this.resumeDeferredQueues();
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId,
            turnId: started.turnId,
            firstSeq: started.receipt.firstSeq,
            lastSeq: started.receipt.lastSeq,
          },
        };
      }

      case 'checklist.toggle': {
        const res = await this.worker.turn<
          | { stale: false; receipt: Receipt }
          | { stale: true; currentRevision: number; checked: boolean }
        >('toggleChecklist', {
          principalId: this.principalId,
          threadId: msg.payload.threadId,
          turnId: msg.payload.turnId,
          commandId: msg.id,
          itemId: msg.payload.itemId,
          expectedRevision: msg.payload.expectedRevision,
          checked: msg.payload.checked,
        });
        if (res.stale) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'checklist.stale',
            payload: {
              threadId: msg.payload.threadId,
              turnId: msg.payload.turnId,
              itemId: msg.payload.itemId,
              currentRevision: res.currentRevision,
              checked: res.checked,
            },
          };
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
            firstSeq: res.receipt.firstSeq,
            lastSeq: res.receipt.lastSeq,
          },
        };
      }

      case 'turn.display.get': {
        const { threadId, turnId, afterByte, afterThoughtByte } = msg.payload;
        const active = this.activeTurns.get(threadId);
        if (active && active.turnId === turnId) {
          type DisplayDelivery =
            | { readonly kind: 'delta'; readonly startByte: number; readonly text: string }
            | { readonly kind: 'unchanged' }
            | { readonly kind: 'reset' };

          const computeDelivery = (
            cursorByte: number,
            tailStart: number,
            tailBuf: Uint8Array,
            total: number,
          ): DisplayDelivery => {
            if (cursorByte < tailStart) return { kind: 'reset' };
            if (cursorByte >= total) return { kind: 'unchanged' };
            const relStart = cursorByte - tailStart;
            const sliced = sliceValidUtf8Window(tailBuf, relStart, 16_000);
            if (!sliced.text) return { kind: 'unchanged' };
            return { kind: 'delta', startByte: cursorByte, text: sliced.text };
          };

          const delivery = computeDelivery(
            afterByte,
            active.tailStartByte,
            active.tailBytes,
            active.totalBytes,
          );
          const thoughtDelivery =
            afterThoughtByte !== undefined
              ? computeDelivery(
                  afterThoughtByte,
                  active.thoughtTailStartByte,
                  active.thoughtTailBytes,
                  active.thoughtTotalBytes,
                )
              : undefined;

          const hasDelta = delivery.kind === 'delta' || thoughtDelivery?.kind === 'delta';
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'turn.display',
            payload: {
              threadId,
              turnId,
              batch: hasDelta ? ++this.displayBatchSeq : this.displayBatchSeq,
              committedSeq: active.committedSeq,
              delivery,
              ...(thoughtDelivery !== undefined ? { thoughtDelivery } : {}),
            },
          };
        }

        const committedText = await this.worker.threadOp<string>('getTurnCommittedText', {
          principalId: this.principalId,
          threadId,
          turnId,
        });
        const buf = Buffer.from(committedText, 'utf8');
        if (afterByte >= buf.length) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'turn.display',
            payload: {
              threadId,
              turnId,
              batch: this.displayBatchSeq,
              committedSeq: null,
              delivery: { kind: 'unchanged' },
              ...(afterThoughtByte !== undefined
                ? { thoughtDelivery: { kind: 'unchanged' as const } }
                : {}),
            },
          };
        }
        const sliced = sliceValidUtf8Window(buf, afterByte, 16_000);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'turn.display',
          payload: {
            threadId,
            turnId,
            batch: ++this.displayBatchSeq,
            committedSeq: null,
            delivery: sliced.text
              ? { kind: 'delta', startByte: afterByte, text: sliced.text }
              : { kind: 'unchanged' },
            ...(afterThoughtByte !== undefined
              ? { thoughtDelivery: { kind: 'unchanged' as const } }
              : {}),
          },
        };
      }

      case 'thread.archive': {
        const res = await this.worker.threadOp<{ firstSeq: string; lastSeq: string }>(
          'archiveThread',
          {
            principalId: this.principalId,
            threadId: msg.payload.threadId,
            archived: msg.payload.archived,
            commandId: msg.id,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId: msg.payload.threadId,
            turnId: null,
            firstSeq: res.firstSeq,
            lastSeq: res.lastSeq,
          },
        };
      }

      case 'thread.delete': {
        const threadId = msg.payload.threadId;
        // A session that still owns work (a turn active or launching, a deferred Auto-Verify
        // self-heal, a rewind (also an unfinished one), switch or rebind, or a `/spawn:` worker)
        // is stopped by the person first; deleting it then is refused. While the delete runs,
        // nothing new may start on the thread.
        if (
          this.isThreadOccupied(threadId) ||
          this.hasPendingSelfHeal(threadId) ||
          this.switchingThreads.has(threadId) ||
          this.rebindingThreads.has(threadId) ||
          (this.standaloneDispatches.get(threadId) ?? 0) > 0 ||
          this.deletingThreads.has(threadId)
        ) {
          throw new DurableChatError('thread_busy');
        }
        this.deletingThreads.add(threadId);
        let res: { firstSeq: string; lastSeq: string };
        try {
          // A partial rewind leaves a durable attempt after its live reservation ends. Deleting
          // the session would hide it while the attempt kept blocking its worktree for every
          // other session, so the delete waits until the rewind is finished or reset. A session
          // that is already deleted skips this, so a resent delete still gets its stored receipt.
          if (
            (await this.hasThread(threadId)) &&
            (await this.hasOpenRewindAttemptForThread(threadId))
          ) {
            throw new DurableChatError('thread_busy');
          }
          res = await this.worker.threadOp<{ firstSeq: string; lastSeq: string }>('deleteThread', {
            principalId: this.principalId,
            threadId,
            commandId: msg.id,
          });
          this.artifactRegistry.clearThread(threadId);
          this.readHashTracker.invalidateThread(threadId, 'closed');
          void this.browserAgent?.closeSession(threadId);
          this.computerUse?.forget(threadId);
        } finally {
          this.deletingThreads.delete(threadId);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: { threadId, turnId: null, firstSeq: res.firstSeq, lastSeq: res.lastSeq },
        };
      }

      case 'thread.pin': {
        const res = await this.worker.threadOp<{ firstSeq: string; lastSeq: string }>('pinThread', {
          principalId: this.principalId,
          threadId: msg.payload.threadId,
          pinned: msg.payload.pinned,
          commandId: msg.id,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.accepted',
          payload: {
            threadId: msg.payload.threadId,
            turnId: null,
            firstSeq: res.firstSeq,
            lastSeq: res.lastSeq,
          },
        };
      }

      case 'thread.list': {
        const list = await this.worker.threadOp<ReturnType<ThreadOpsStore['listThreads']>>(
          'listThreads',
          {
            principalId: this.principalId,
            cursor: msg.payload.cursor,
            limit: msg.payload.limit,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.list.result',
          payload: list,
        };
      }

      case 'thread.filter.set': {
        const filter = await this.worker.threadOp<ThreadFilter>('setFilter', msg.payload.filter);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.filter.result',
          payload: { filter },
        };
      }

      case 'thread.filter.get': {
        const filter = await this.worker.threadOp<ThreadFilter>('getFilter', undefined);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.filter.result',
          payload: { filter },
        };
      }

      case 'search.query': {
        const hits = await this.worker.threadOp<ReturnType<ThreadOpsStore['search']>>('search', {
          principalId: this.principalId,
          text: msg.payload.text,
          limit: msg.payload.limit,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'search.result',
          payload: { hits },
        };
      }

      case 'message.parts.get': {
        const parts = await this.worker.threadOp<ReturnType<ThreadOpsStore['getMessageParts']>>(
          'getMessageParts',
          {
            principalId: this.principalId,
            threadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
            afterOrdinal: msg.payload.afterOrdinal,
            profile: this.profileId,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'message.parts.result',
          payload: {
            threadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
            parts,
          },
        };
      }

      case 'attachment.read': {
        const res = await this.worker.threadOp<ReturnType<ThreadOpsStore['readAttachment']>>(
          'readAttachment',
          {
            profile: this.profileId,
            principalId: this.principalId,
            threadId: msg.payload.threadId,
            refId: msg.payload.refId,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'attachment.result',
          payload: res,
        };
      }

      case 'grant.issue': {
        await this.worker.threadOp('grantIssue', {
          profile: this.profileId,
          refId: msg.payload.refId,
          principalId: this.principalId,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'attachment.result',
          payload: {
            threadId: GRANT_PLACEHOLDER_THREAD_ID,
            refId: msg.payload.refId,
            granted: true,
          },
        };
      }

      case 'grant.revoke': {
        await this.worker.threadOp('grantRevoke', {
          profile: this.profileId,
          refId: msg.payload.refId,
          principalId: this.principalId,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'attachment.result',
          payload: {
            threadId: GRANT_PLACEHOLDER_THREAD_ID,
            refId: msg.payload.refId,
            granted: false,
          },
        };
      }

      case 'checklist.get': {
        const items = await this.worker.threadOp<ReturnType<ThreadOpsStore['getChecklist']>>(
          'getChecklist',
          {
            principalId: this.principalId,
            threadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'checklist.result',
          payload: {
            threadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
            items,
          },
        };
      }

      case 'turn.split': {
        const split = await this.worker.threadOp<ReturnType<ThreadOpsStore['splitThread']>>(
          'splitThread',
          {
            principalId: this.principalId,
            sourceThreadId: msg.payload.threadId,
            turnId: msg.payload.turnId,
            caretByte: msg.payload.caretByte,
            commandId: msg.id,
          },
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'turn.split.result',
          payload: split,
        };
      }

      case 'blob.put': {
        const saved = this.blobStore.put(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'blob.put.result',
          payload: saved,
        };
      }

      case 'blob.get': {
        const loaded =
          msg.payload.kind === 'text'
            ? this.blobStore.getText(msg.payload.digest)
            : this.blobStore.get(msg.payload.digest);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'blob.get.result',
          payload: loaded,
        };
      }

      case 'direct.route.status.get': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'direct.route.status',
          payload: {
            // Kept for wire compatibility (UI client + Tauri allowlist still declare it). There is
            // no direct chat route any more; `ready` only reports whether the OpenRouter provider
            // key is held (used by the background compactor, never by chat turns).
            ready: this.keyStore.has(OPENROUTER_PROVIDER_ID),
            model: OPENROUTER_MODEL,
          },
        };
      }

      case 'harness.list': {
        await this.ensureRegistryHydrated();
        // Not awaited: starting a distro takes seconds. The app reads the list again when the check is done.
        void this.wslHarnesses?.check();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'harness.list.result',
          payload: {
            harnesses: this.toHarnessSummaries(),
          },
        };
      }

      case 'harness.custom.upsert': {
        await this.ensureRegistryHydrated();
        const saved = await this.worker.acpOp<CustomAcpHarness>('upsertCustomHarness', msg.payload);
        this.registry.upsertCustomHarness(saved);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'harness.list.result',
          payload: {
            harnesses: this.toHarnessSummaries(),
          },
        };
      }

      case 'harness.custom.remove': {
        await this.ensureRegistryHydrated();
        await this.worker.acpOp('removeCustomHarness', msg.payload.harnessId);
        this.registry.removeCustomHarness(msg.payload.harnessId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'harness.list.result',
          payload: { harnesses: this.toHarnessSummaries() },
        };
      }

      case 'thread.worktree.set': {
        const { threadId, rootPath } = msg.payload;
        // Serialize rebinding with live rewinds, deletes and other rebinds on this thread so a
        // rebind cannot race with a rewind's bound-folder authorization or a thread deletion.
        // Pre-existing durable attempts do not block rebinding, so an operator can always rebind
        // back to finish/reset a stuck attempt.
        if (
          this.rewindingThreads.has(threadId) ||
          this.rebindingThreads.has(threadId) ||
          this.deletingThreads.has(threadId)
        ) {
          throw new DurableChatError('thread_busy');
        }
        let spec: ReturnType<typeof buildWorktreeSpawnSpec>;
        try {
          spec = buildWorktreeSpawnSpec({ worktreeRoot: rootPath, command: 'noop', args: [] });
        } catch {
          throw new DurableChatError('invalid_worktree');
        }
        this.rebindingThreads.add(threadId);
        let saved: WorktreeBinding;
        try {
          // Verify the thread still exists and is not soft-deleted before writing its binding.
          await this.worker.threadOp('openThreadFull', {
            principalId: this.principalId,
            threadId,
            afterSeq: null,
            limit: 1,
          });
          saved = await this.worker.acpOp<WorktreeBinding>('setThreadWorktree', {
            threadId,
            rootPath,
            envKind: spec.kind,
            distro: spec.distro ?? null,
          });
        } finally {
          this.rebindingThreads.delete(threadId);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.worktree.result',
          payload: {
            threadId: saved.threadId,
            rootPath: saved.rootPath,
            envKind: saved.envKind,
            distro: saved.distro,
          },
        };
      }

      case 'harness.switch': {
        const {
          threadId,
          targetRoute,
          targetHarnessId,
          budgetBytes,
          replayMode,
          budgetTokens,
          targetModelId,
          targetProviderId,
        } = msg.payload;
        // The engine's own direct chat route is gone; 'openrouter' stays in the route enum only so
        // historical rows parse. Switching to it is refused before anything is fenced or compiled.
        if (targetRoute === 'openrouter') {
          throw new DurableChatError('harness_unavailable');
        }
        if (this.switchingThreads.has(threadId)) {
          throw new DurableChatError('thread_busy');
        }
        this.switchingThreads.add(threadId);
        try {
          if (targetRoute === 'acp') {
            await this.ensureRegistryHydrated();
            if (!targetHarnessId) {
              throw new DurableChatError('harness_unavailable');
            }
            try {
              const bound = await this.worker.acpOp<WorktreeBinding | null>('getThreadWorktree', {
                threadId,
              });
              const planLaunch = await this.resolvePlanPartner(
                targetHarnessId,
                targetProviderId,
                // A switch may leave the model open; the next turn has to name one.
                targetModelId ?? undefined,
                bound?.distro,
              );
              const endpoint = planLaunch
                ? undefined
                : await this.resolveEndpoint(
                    targetRoute,
                    targetHarnessId,
                    targetProviderId ?? null,
                  );
              await this.resolveLaunch(targetHarnessId, endpoint, bound?.distro);
            } catch (err) {
              if (err instanceof AcpUnavailableError) {
                throw new DurableChatError('harness_unavailable');
              }
              throw err;
            }
            // Refuse before the source turn is interrupted: a switch onto a disabled subscription
            // would otherwise stop the source and leave a handoff no turn can consume. Turn
            // admission re-checks, since eligibility can change after the switch.
            if (!targetProviderId) {
              await this.assertSubscriptionHarnessEnabled(targetHarnessId);
            }
          }

          // Fence and settle any active turn cleanly at a safe boundary before compiling snapshot.
          const active = this.activeTurns.get(threadId);
          let sourceRoute: Route = 'fake';
          let sourceHarnessId: string | null = null;
          const sourceModelId: string | null = null;
          const sourceProviderId: string | null = null;
          if (active) {
            sourceRoute = active.route;
            sourceHarnessId = active.harnessId;
            active.stopRequested = true;
            active.abortController.abort();
            active.verifyAbort.abort();
            active.approvals?.cancelAllPending('switch');
            await active.adapter.requestStop().catch(() => undefined);
            await active.done.catch(() => undefined);
          }

          const allRows = await this.readAllThreadRows(threadId);
          const resolvedSource = this.resolveLastSourceIdentity(allRows, {
            route: sourceRoute,
            harnessId: sourceHarnessId,
            modelId: sourceModelId,
            providerId: sourceProviderId,
          });

          const settings = await this.contextSettingsIn(await this.chatRoot({ threadId })).catch(
            () => DEFAULT_CONTEXT_SETTINGS,
          );
          const effectiveMode: SwitchReplayMode = replayMode ?? settings.switchReplayMode;
          const effectiveBudget =
            budgetTokens ??
            (budgetBytes !== undefined
              ? Math.max(2_000, Math.floor(budgetBytes / 4))
              : settings.switchBudgetTokens);

          const target: RouteEndpointIdentity = {
            route: targetRoute,
            harnessId: targetHarnessId ?? null,
            modelId: targetModelId ?? null,
            providerId: targetProviderId ?? null,
          };

          const [binding, latestCheckpoint, mcpState, checklistItems, pins] = await Promise.all([
            this.worker
              .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId })
              .catch(() => null),
            this.worker
              .contextOp<CompactionCheckpointRecord | null>('getLatestCompactionCheckpoint', {
                threadId,
              })
              .catch(() => null),
            this.worker
              .extensibilityOp<{ readonly mcpServers: readonly McpServerRecord[] }>('listAll')
              .catch(() => ({ mcpServers: [] as readonly McpServerRecord[] })),
            this.loadLatestChecklist(threadId, allRows),
            this.worker.contextOp<ContextPin[]>('listContextPins', { threadId }),
          ]);
          const latestSourceTurnId = [...allRows]
            .reverse()
            .find((row) => row.kind === 'turn.started' && typeof row.turnId === 'string')?.turnId;
          const latestSourceMeta = latestSourceTurnId
            ? await this.worker
                .threadOp<ReturnType<ThreadOpsStore['getTurnPromptMeta']>>('getTurnPromptMeta', {
                  principalId: this.principalId,
                  threadId,
                  turnId: latestSourceTurnId,
                })
                .catch(() => null)
            : null;

          const transitionKind = classifyTransition(resolvedSource, target);
          const mcpGate = gateMcpServersForTurn({
            servers: mcpState.mcpServers,
            transitionKind,
          });

          const packetId = `pkt-${randomUUID()}`;
          const staticPrefix =
            transitionKind === 'cross_provider'
              ? await this.compileTargetPrefix(
                  target,
                  binding?.rootPath,
                  latestSourceMeta?.presetId ?? active?.presetId ?? 'builder',
                  latestSourceMeta?.activeSkillPaths,
                  undefined,
                  undefined,
                  binding?.distro ?? undefined,
                )
              : undefined;
          const sourceSessionId = this.getLastAcpSession(threadId, resolvedSource);
          const warmTargetSession = this.resolveWarmTargetSession(threadId, target);
          const compiled = await this.handoffCompiler.compile({
            packetId,
            threadId,
            rows: allRows,
            checklistItems,
            pins,
            source: resolvedSource,
            target,
            mode: effectiveMode,
            budgetTokens: effectiveBudget,
            worktreeRoot: binding?.rootPath ?? this.defaultWorktreeRoot,
            distro: binding?.distro ?? undefined,
            ...(this.handoffGitExec ? { gitExec: this.handoffGitExec } : {}),
            latestCheckpoint,
            mcpDiscoveryNote: mcpGate.discoveryNote,
            ...(sourceSessionId ? { sourceSessionId } : {}),
            warmTargetSession,
            recordCacheSavings: true,
            staticPrefix,
          });

          if (!compiled.shouldInjectReplay || !compiled.packet) {
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'harness.switched',
              payload: {
                threadId,
                packetId: 'pkt-dormant',
                digest: '0'.repeat(64),
                prefixHash: '0'.repeat(64),
                selectedCount: 0,
                omittedCount: 0,
                targetRoute,
                targetHarnessId: targetHarnessId ?? null,
                replayMode: compiled.mode,
                transitionKind: compiled.transitionKind,
                estimatedTokens: 0,
                tokensSaved: 0,
              },
            };
          }

          const packet = compiled.packet;
          if (compiled.snapshot) {
            await this.worker.contextOp('saveSemanticSnapshot', compiled.snapshot);
          }
          await this.worker.acpOp<StoredHandoffPacket>('saveHandoffPacket', {
            packetId: packet.packetId,
            threadId: packet.threadId,
            sourceRoute: packet.sourceRoute,
            sourceHarnessId: packet.sourceHarnessId,
            targetRoute: packet.targetRoute,
            targetHarnessId: packet.targetHarnessId,
            digest: packet.digest,
            prefixHash: packet.prefixHash,
            selectedCount: packet.selectedCount,
            omittedCount: packet.omittedCount,
            packetJson: packet.packetJson,
          });

          if (allRows.length > 0) {
            const lastTurnId =
              allRows
                .slice()
                .reverse()
                .find((r) => r.kind === 'turn.started' && typeof r.turnId === 'string')?.turnId ??
              '00000000-0000-4000-8000-000000000000';
            if (compiled.tokens) {
              const handoff: HandoffRecord = {
                id: packet.packetId,
                threadId,
                fromHarness: resolvedSource.harnessId,
                fromModel: resolvedSource.modelId ?? null,
                toHarness: target.harnessId,
                toModel: target.modelId ?? null,
                strategy: compiled.strategy,
                snapshotTokens: compiled.snapshot?.totalTokens ?? compiled.estimatedTokens,
                savedTokensEstimate: compiled.tokensSaved,
                createdAt: Date.now(),
              };
              await this.appendContextHandoff(
                lastTurnId,
                handoff,
                compiled.tokens,
                compiled.overflowTokens,
              );
            }
            await this.worker
              .acpOp('appendAcpEvent', {
                principalId: this.principalId,
                threadId,
                turnId: lastTurnId,
                presetId: 'builder',
                kind: 'handoff.packet',
                eventId: `hp-${packet.packetId.slice(0, 48)}`,
                idempotencyKey: `hp-${packet.packetId.slice(0, 48)}`,
                payload: {
                  packetId: packet.packetId,
                  digest: packet.digest,
                  prefixHash: packet.prefixHash,
                  selectedCount: packet.selectedCount,
                  omittedCount: packet.omittedCount,
                  targetRoute: packet.targetRoute,
                  targetHarnessId: packet.targetHarnessId,
                  replayMode: compiled.mode,
                  transitionKind: compiled.transitionKind,
                  estimatedTokens: compiled.estimatedTokens,
                  tokensSaved: compiled.tokensSaved,
                },
              })
              .catch(() => undefined);
          }

          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'harness.switched',
            payload: {
              threadId,
              packetId: packet.packetId,
              digest: packet.digest,
              prefixHash: packet.prefixHash,
              selectedCount: packet.selectedCount,
              omittedCount: packet.omittedCount,
              targetRoute,
              targetHarnessId: targetHarnessId ?? null,
              replayMode: compiled.mode,
              transitionKind: compiled.transitionKind,
              strategy: compiled.strategy,
              estimatedTokens: compiled.estimatedTokens,
              tokensSaved: compiled.tokensSaved,
              ...(compiled.overflowTokens ? { overflowTokens: compiled.overflowTokens } : {}),
            },
          };
        } finally {
          this.switchingThreads.delete(threadId);
          // Follow-ups deferred while the switch fenced the thread resume now (also on failure).
          this.resumeDeferredQueues();
        }
      }

      case 'approval.list': {
        const threadId = msg.payload.threadId;
        const active = this.activeTurns.get(threadId);
        const dispatchPending = [...(this.dispatchApprovals.get(threadId)?.values() ?? [])].flatMap(
          (entry) => entry.engine.listPending(threadId),
        );
        const pending: PendingApprovalItem[] = [
          ...(active?.approvals?.listPending(threadId) ?? []),
          // User `/spawn:` dispatches have no parent turn; their prompts live in per-mode thread engines.
          ...dispatchPending,
        ].map(toPendingApprovalItem);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'approval.list.result',
          payload: {
            threadId: msg.payload.threadId,
            pending,
          },
        };
      }

      case 'approval.respond': {
        const { threadId, requestId, decision } = msg.payload;
        const active = this.activeTurns.get(threadId);
        const dispatchEngine = [...(this.dispatchApprovals.get(threadId)?.values() ?? [])].find(
          (entry) =>
            entry.engine.listPending(threadId).some((item) => item.requestId === requestId),
        )?.engine;
        const owner = dispatchEngine ?? active?.approvals;
        if (!owner) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'approval.resolved',
            payload: { threadId, requestId, decision, applied: false },
          };
        }
        const res = owner.resolveRequest(requestId, decision, threadId);
        if (!res.ok) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'approval.resolved',
            payload: { threadId, requestId, decision, applied: false },
          };
        }
        if (decision === 'allow_tool_in_thread') {
          await this.worker.acpOp('grantToolInThread', {
            profile: this.profileId,
            threadId,
            toolKey: res.record.toolKey,
            principal: this.principalId,
          });
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'approval.resolved',
          payload: { threadId, requestId, decision, applied: true },
        };
      }

      case 'ui_interaction_submit': {
        const { result, deliveredToWaiter, finishPersistence } =
          this.genUiCoordinator.handleInteractionDetailed(msg.payload);
        if (result.status === 'ok' && msg.payload.interaction.kind === 'submit') {
          const activeTurn = this.activeTurns.get(msg.payload.threadId);
          const safeAction = result.actionId.replace(/[^A-Za-z0-9._:+-]/g, '_').slice(0, 32);
          const persistedValue = redactSecretSubmission(msg.payload.interaction.value);
          try {
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: msg.payload.threadId,
              turnId: result.turnId,
              presetId: activeTurn?.presetId ?? 'builder',
              kind: 'ui.action_result',
              idempotencyKey: `genui-a-${result.turnId.slice(0, 8)}-${safeAction}`,
              eventId: `ev-genui-a-${result.turnId.slice(0, 8)}-${safeAction}`,
              payload: {
                blockId: result.blockId,
                actionId: result.actionId,
                status: 'ok',
                deliveredToWaiter,
                submittedValue: persistedValue,
              },
            });
            finishPersistence?.(true);
          } catch {
            finishPersistence?.(false);
            if (!deliveredToWaiter) {
              return {
                v: PROTOCOL_VERSION,
                id: msg.id,
                type: 'error',
                payload: {
                  code: 'worker_failed',
                  message: 'Failed to persist UI interaction result',
                },
              };
            }
          }
        } else if (
          result.status === 'ok' &&
          msg.payload.interaction.kind === 'local' &&
          msg.payload.interaction.patches.length > 0
        ) {
          const activeTurn = this.activeTurns.get(msg.payload.threadId);
          const safeAction = result.actionId.replace(/[^A-Za-z0-9._:+-]/g, '_').slice(0, 32);
          try {
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: msg.payload.threadId,
              turnId: result.turnId,
              presetId: activeTurn?.presetId ?? 'builder',
              kind: 'ui.spec_patch',
              idempotencyKey: `genui-l-${result.turnId.slice(0, 8)}-${safeAction}`,
              eventId: `ev-genui-l-${result.turnId.slice(0, 8)}-${safeAction}`,
              payload: {
                blockId: result.blockId,
                sourceTier: 'structured-text',
                patches: msg.payload.interaction.patches,
                isComplete: true,
              },
            });
          } catch {
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'worker_failed',
                message: 'Failed to persist local UI state patch',
              },
            };
          }
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'ui_action_result',
          payload:
            result.status === 'ok'
              ? {
                  threadId: msg.payload.threadId,
                  turnId: result.turnId,
                  blockId: result.blockId,
                  actionId: result.actionId,
                  status: 'ok',
                }
              : {
                  threadId: msg.payload.threadId,
                  turnId: result.turnId,
                  blockId: result.blockId,
                  actionId: result.actionId,
                  status: 'rejected',
                  code: result.code,
                },
        };
      }

      case 'turn.rewind': {
        const { threadId, turnId } = msg.payload;
        // Conversation truncation is not implemented, so every requested scope restores code.
        // Forwarding `'conversation'` would make the store skip the files yet report
        // `rewound: true` — a success claim for an action that never happened.
        const result = await this.rewindThreadFromTurn({ threadId, turnId, scope: 'code' });
        // Files are already rewritten at this point, so the reply must always encode: the store
        // returns worktree-relative paths, anything else is dropped (never rewritten into a
        // misleading relative path), and each list is capped while true counts travel alongside.
        const restored = result.restoredFiles.filter(isRelativeWorktreePath);
        const removed = result.removedFiles.filter(isRelativeWorktreePath);
        const skipped = (result.skippedFiles ?? []).filter(isRelativeWorktreePath);
        const skippedTotal = (result.skippedFiles ?? []).length;
        // Set when any list is capped or had a non-relative path dropped.
        const truncated =
          Math.min(restored.length, REWIND_FILE_LIST_CAP) < result.restoredFiles.length ||
          Math.min(removed.length, REWIND_FILE_LIST_CAP) < result.removedFiles.length ||
          Math.min(skipped.length, REWIND_FILE_LIST_CAP) < skippedTotal;
        // The attempt-level reason, never the `_` key of `skippedReasons`: a file named `_` (e.g.
        // skipped as `now_a_directory` by a partial attempt) is a per-file skip, not a refusal.
        const refusal = result.attemptReason;
        const refusedBeforeWrite =
          !result.rewound &&
          refusal !== undefined &&
          result.restoredFiles.length === 0 &&
          result.removedFiles.length === 0;
        const outcome =
          refusal === 'rewind_attempt_reset'
            ? ('reset' as const)
            : refusal === 'rewind_attempt_reset_failed'
              ? ('reset_failed' as const)
              : result.rewound
                ? ('completed' as const)
                : refusedBeforeWrite
                  ? ('refused' as const)
                  : ('partial' as const);
        const refusalReason =
          outcome === 'refused' && refusal && /^[a-z][a-z0-9_]{0,63}$/.test(refusal)
            ? refusal
            : undefined;
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'turn.rewind.result',
          payload: {
            threadId,
            turnId,
            rewound: result.rewound,
            outcome,
            ...(refusalReason ? { refusalReason } : {}),
            restoredFiles: restored.slice(0, REWIND_FILE_LIST_CAP),
            removedFiles: removed.slice(0, REWIND_FILE_LIST_CAP),
            skippedFiles: skipped.slice(0, REWIND_FILE_LIST_CAP),
            restoredCount: result.restoredFiles.length,
            removedCount: result.removedFiles.length,
            skippedCount: skippedTotal,
            truncated,
            // Only code files are restored (conversation truncation is not implemented), so the
            // reply reports what actually happened rather than echoing the requested scope.
            scope: 'code',
            turnsIncluded: result.turnsIncluded,
          },
        };
      }

      case 'turn.rewind.symbol': {
        const { threadId, turnId, filePath, symbolName, kind, worktreePath } = msg.payload;
        const result = await this.rewindThreadSymbol({
          threadId,
          turnId,
          filePath,
          symbolName,
          ...(kind ? { kind } : {}),
          ...(worktreePath ? { worktreePath } : {}),
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'turn.rewind.symbol.result',
          payload: result.reverted
            ? {
                threadId,
                turnId,
                filePath: result.filePath,
                symbolName: result.symbolName,
                reverted: true,
                startLine: result.startLine,
                endLine: result.endLine,
                unchanged: result.unchanged,
              }
            : {
                threadId,
                turnId,
                filePath,
                symbolName,
                reverted: false,
                reason: result.reason,
              },
        };
      }

      case 'checkpoint.list': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'checkpoint.list.result',
          payload: {
            threadId: msg.payload.threadId,
            turnIds: await this.listCheckpointTurnIds(msg.payload.threadId),
          },
        };
      }

      case 'queue.list': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'queue.items',
          payload: {
            threadId: msg.payload.threadId,
            items: this.serializeQueueItems(msg.payload.threadId),
          },
        };
      }

      case 'queue.cancel': {
        const changed = this.cancelQueuedTurn(msg.payload.threadId, msg.payload.itemId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'queue.items',
          payload: {
            threadId: msg.payload.threadId,
            items: this.serializeQueueItems(msg.payload.threadId),
            changed,
          },
        };
      }

      case 'queue.promote': {
        const changed = this.promoteQueuedTurnToSteer(msg.payload.threadId, msg.payload.itemId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'queue.items',
          payload: {
            threadId: msg.payload.threadId,
            items: this.serializeQueueItems(msg.payload.threadId),
            changed,
          },
        };
      }

      case 'subagent.list': {
        const runs = await this.subagentOrchestrator.listRunsForThread(
          msg.payload.threadId,
          msg.payload.turnId,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagent.list.result',
          payload: {
            threadId: msg.payload.threadId,
            runs: runs.slice(-64),
          },
        };
      }

      case 'subagent.abort': {
        const { threadId, runId } = msg.payload;
        const tracked = this.subagentOrchestrator.listRuns().find((r) => r.runId === runId);
        const aborted =
          tracked?.parentThreadId && tracked.parentThreadId !== threadId
            ? false
            : await this.subagentOrchestrator.abortRun(runId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagent.abort.result',
          payload: { threadId, runId, aborted },
        };
      }

      case 'subagent.spawn': {
        const result = await this.handleSubagentSpawn(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagent.spawn.result',
          payload: result,
        };
      }

      case 'genui.bridge.call': {
        const result = await this.handleGenUiBridgeCall(msg.payload, context?.signal);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'genui.bridge.result',
          payload: result,
        };
      }

      case 'sidechat.bridge.call': {
        const result = await this.handleSideChatBridgeCall(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'sidechat.bridge.result',
          payload: result,
        };
      }

      case 'browser.bridge.call': {
        const result = await this.handleBrowserBridgeCall(msg.payload, context?.signal);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'browser.bridge.result',
          payload: result,
        };
      }

      case 'subagent.dispatch': {
        const result = await this.handleSubagentDispatch(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagent.dispatch.result',
          payload: { threadId: msg.payload.threadId, ...result },
        };
      }

      case 'subagents.repoAgents.scan': {
        // Manual only: this frame is the single entry point to `scanRepoAgents`.
        const root = msg.payload.threadId
          ? await this.worker
              .acpOp<WorktreeBinding | null>('getThreadWorktree', {
                threadId: msg.payload.threadId,
              })
              .then((b) => b?.rootPath ?? this.defaultWorktreeRoot)
              .catch(() => this.defaultWorktreeRoot)
          : this.defaultWorktreeRoot;
        const existing = await this.subagentOrchestrator.getSettings().catch(() => null);
        const scan = root
          ? await scanRepoAgents(root, {
              includeForeign: msg.payload.includeForeign ?? true,
              existingProfileIds: existing?.settings.profiles.map((p) => p.id) ?? [],
            })
          : { candidates: [], errors: [], scannedDirs: [] };
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagents.repoAgents.scan.result',
          payload: {
            candidates: scan.candidates.slice(0, 320),
            errors: scan.errors.slice(0, 320),
            scannedDirs: scan.scannedDirs,
          },
        };
      }

      case 'subagents.repoAgents.import': {
        const profiles = msg.payload.profiles;
        // Merge into the settings as they are at write time, queued with every other settings
        // write: an Off saved while the import is in flight is kept, never overwritten by the
        // import's older snapshot.
        let settings: SubagentOrchestrationSettings;
        try {
          settings = await this.subagentOrchestrator.updateSettings((current) =>
            importRepoAgents(profiles, current),
          );
        } catch (error) {
          if (error instanceof RepoAgentImportError) {
            // The wire error vocabulary is fixed (`ERROR_CODES`); the UI pre-checks the 16-profile
            // cap, so either import error is a malformed request here.
            throw new DurableChatError('malformed', error.code);
          }
          throw error;
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagents.settings.result',
          payload: { settings, isDefault: false },
        };
      }

      case 'subagents.settings.get': {
        const { settings, isDefault } = await this.subagentOrchestrator.getSettings();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagents.settings.result',
          payload: { settings, isDefault },
        };
      }

      case 'subagents.settings.set': {
        const settings = await this.subagentOrchestrator.saveSettings(msg.payload.settings);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'subagents.settings.result',
          payload: { settings, isDefault: false },
        };
      }

      case 'usage.settings.get': {
        const { settings, isDefault } = await this.usageRailStore.getSettings();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'usage.settings.result',
          payload: { settings, isDefault },
        };
      }

      case 'usage.settings.set': {
        const settings = await this.usageRailStore.saveSettings(msg.payload.settings);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'usage.settings.result',
          payload: { settings, isDefault: false },
        };
      }

      case 'hotkeys.settings.get': {
        const { settings, isDefault } = await this.hotkeySettingsStore.getSettings();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'hotkeys.settings.result',
          payload: { settings, isDefault },
        };
      }

      case 'hotkeys.settings.set': {
        const settings = await this.hotkeySettingsStore.saveSettings(msg.payload.settings);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'hotkeys.settings.result',
          payload: { settings, isDefault: false },
        };
      }

      case 'project.settings.get': {
        const state = await this.projectSettingsStore.getSettings(msg.payload.rootPath);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'project.settings.result',
          payload: {
            rootPath: state.rootPath,
            autoVerify: state.autoVerify,
            isDefault: state.isDefault,
          },
        };
      }

      case 'project.settings.set': {
        const state = await this.projectSettingsStore.saveSettings(
          msg.payload.rootPath,
          msg.payload.autoVerify,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'project.settings.result',
          payload: { rootPath: state.rootPath, autoVerify: state.autoVerify, isDefault: false },
        };
      }

      case 'thread.title.set': {
        const { threadId, title } = msg.payload;
        const saved = await this.worker.threadOp<ReturnType<ThreadOpsStore['setThreadTitle']>>(
          'setThreadTitle',
          { principalId: this.principalId, threadId, title, source: 'user' },
        );
        this.pendingAgentTitles.delete(threadId);
        this.pendingAgentTitles.set(threadId, saved.title);
        evictOldest(this.pendingAgentTitles, 256);
        // A running agent hears it now; otherwise the thread's next ACP turn delivers it.
        void this.forwardTitleToAgent(threadId, this.activeTurns.get(threadId)?.adapter);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'thread.title.result',
          payload: { threadId, title: saved.title, titleSource: saved.titleSource },
        };
      }

      case 'titles.settings.get':
      case 'titles.settings.set': {
        const autoGenerateThreadTitles =
          msg.type === 'titles.settings.set'
            ? await this.worker.threadOp<boolean>('setAutoTitles', {
                enabled: msg.payload.autoGenerateThreadTitles,
              })
            : await this.worker.threadOp<boolean>('getAutoTitles', {});
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'titles.settings.result',
          payload: { autoGenerateThreadTitles },
        };
      }

      case 'clipboard.inspectError': {
        const candidate = await this.clipboardErrors.inspect(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'clipboard.inspectError.result',
          payload: { candidate },
        };
      }

      case 'clipboard.dismissError': {
        this.clipboardErrors.dismiss(msg.payload.hash);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'clipboard.inspectError.result',
          payload: { candidate: null },
        };
      }

      case 'recap.get': {
        const { threadId } = msg.payload;
        const facts = await this.readThreadProgress(threadId);
        // Nothing to recap: skip Git entirely.
        const recap =
          facts.lastTurn && facts.lastTurn.status !== 'open' && !this.isTurnActive(threadId)
            ? await this.buildRecap(threadId, facts)
            : null;
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'recap.result',
          payload: { threadId, recap },
        };
      }

      case 'recap.dismiss': {
        const { threadId, fingerprint } = msg.payload;
        await this.worker.threadOp('dismissRecap', {
          principalId: this.principalId,
          threadId,
          fingerprint,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'recap.result',
          payload: { threadId, recap: null },
        };
      }

      case 'mock_preview.server.get': {
        const baseUrl = this.ensureMockPreviewServer(this.defaultWorktreeRoot);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'mock_preview.server.ready',
          payload: { baseUrl },
        };
      }
    }
  }

  /**
   * Executes a `subagent.spawn` RPC initiated by an ACP parent turn's stdio `--mcp-spawn-bridge`
   * server (R7, R8, R9, R10). Authenticates the per-turn bridge token, enforces parent turn
   * permissions (`read_only` refusal / `ask` approval gate / `full` auto-allow), launches the
   * child ACP harness with zero bridge MCP servers (`maxDepth = 1`), and returns a bounded summary.
   * Profiles: stored profile, else built-in default only while settings were never saved, else
   * `unknown_profile`. Child launch = `withTurnArgs(launch, { profile model (not for `'inherit'`, which
   * runs on the parent harness; legacy `'direct-api'` is treated the same),
   * effort (not 'default'), read_only for read-only routes else the parent permission })`.
   * Write children approve through the parent engine (`SubagentApprovalScope`); read-only children
   * use a `deny` engine. `worktree` workers start from a `snapshotWorkingTreeBase` snapshot of the
   * parent tree (tracked edits + untracked non-ignored files, tracked-only past the size guard), live at `<git-common-dir>/usagii-worktrees/<runId>`, and on success their claimed edits are
   * applied to the parent (`mergeSubagentWorktree`); edits outside claims or a failed apply keep the
   * worktree + branch and name them in the summary. Failed/aborted workers are cleaned up (branch
   * deleted) as before. A merge-back that applied files marks the originating parent turn mutated
   * (`markParentMutatedByMerge`), so its Auto-Verify gate runs. Write roles, and read-only roles
   * whose profile runs hook commands (`subagentProfileRunsHookCommands`), hold the parent root
   * against rewinds for the whole run; hook-free read-only runs do not.
   */
  private async handleSubagentSpawn(input: {
    readonly token: string;
    readonly profileId: string;
    readonly task: string;
    readonly stepLabels?: readonly string[];
    readonly claimFilePaths?: readonly string[];
  }): Promise<{
    readonly ok: boolean;
    readonly runId?: string;
    readonly status: 'completed' | 'failed' | 'cancelled' | 'refused';
    readonly summary: string;
    readonly errorCode?: string;
    readonly returnTokens?: number;
  }> {
    const session = this.subagentBridgeSessions.get(input.token);
    if (!session) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'unauthorized_bridge_token',
        summary: 'Invalid or expired subagent bridge session token.',
      };
    }

    // A token minted only for GenUI tools never spawns workers.
    if (!session.subagentsEnabled) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'subagents_disabled',
        summary: 'Subagents are disabled in Settings.',
      };
    }

    // Defence in depth: a bridge minted before the user turned subagents off must not spawn.
    const gate = await this.resolveSubagentGate('request', session.worktreeRoot);
    if (!gate.enabled) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'subagents_disabled',
        summary: 'Subagents are disabled in Settings.',
      };
    }

    if (session.blockedRoles.includes(input.profileId)) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'profile_disabled',
        summary: `The agent of this chat may not use the subagent "${input.profileId}".`,
      };
    }

    return await this.runSubagentForParent(
      { ...session, isActive: () => this.subagentBridgeSessions.has(input.token) },
      input,
    );
  }

  /**
   * Executes a `browser.bridge.call` from the turn's `usagii-subagents` MCP bridge. Requires a live
   * token whose scope lists the tool; extension `tool.call` hooks may block it. The turn's abort
   * signal and a closed bridge connection both cancel the action or the pending credential prompt.
   */
  private async handleBrowserBridgeCall(
    input: {
      readonly token: string;
      readonly tool: BrowserBridgeToolName;
      readonly arguments: Record<string, unknown>;
    },
    connectionSignal?: AbortSignal,
  ): Promise<BrowserToolReply> {
    const session = this.subagentBridgeSessions.get(input.token);
    const refuse = (errorCode: string, text: string): BrowserToolReply => ({
      ok: false,
      errorCode,
      text,
    });
    if (!session) {
      return refuse('unauthorized_bridge_token', 'Invalid or expired bridge session token.');
    }
    const { browser } = session;
    if (!this.browserAgent || !browser?.tools.has(input.tool)) {
      return refuse('browser_tool_disabled', `${input.tool} is not available for this turn.`);
    }
    const hooked = await this.applyToolCallHooks({
      callId: `mcp-${randomUUID()}`,
      name: input.tool,
      arguments: input.arguments,
    });
    if (hooked.blocked) return refuse('blocked_by_extension', hooked.reason.slice(0, 1200));
    return this.browserAgent.callTool(
      {
        sessionId: session.threadId,
        turnId: session.turnId,
        ownerLabel: session.parentHarnessId,
        worktreePath: session.worktreeRoot,
        readOnly: session.permission === 'read_only',
        isSubagent: false,
      },
      input.tool,
      hooked.arguments,
      connectionSignal ? AbortSignal.any([browser.signal, connectionSignal]) : browser.signal,
    );
  }

  /** Browser tools a turn can be offered; `launchTurn` drops the acting ones when read-only. */
  private async availableBrowserTools(): Promise<readonly BrowserBridgeToolName[]> {
    const agent = this.browserAgent;
    if (!agent) return [];
    const fallback = await agent.fallbackAvailable();
    return BROWSER_BRIDGE_TOOL_NAMES.filter((name) =>
      name === 'browser_fallback_agent' ? fallback : agent.hasTabs(),
    );
  }

  /**
   * Executes a `sidechat.bridge.call` from the turn's `usagii-subagents` MCP bridge
   * (`open_side_chat`, `send_side_chat`, `open_subagent_pane`).
   * Authenticates the per-turn bridge token, creates/binds a side thread and optionally starts
   * a turn on it (carrying an optional pinned `quote` as a `> ` block before the first prompt),
   * and pushes `sidechat.pane.action` so the UI opens/focuses the matching pane.
   */
  private async handleSideChatBridgeCall(input: {
    readonly token: string;
    readonly action: SideChatBridgeToolName;
    readonly title?: string;
    readonly quote?: string;
    readonly prompt?: string;
    readonly threadId?: string;
    readonly runId?: string;
  }): Promise<SideChatBridgeReply> {
    const session = this.subagentBridgeSessions.get(input.token);
    if (!session) {
      return {
        ok: false,
        action: input.action,
        errorCode: 'unauthorized_bridge_token',
        summary: 'Invalid or expired bridge session token.',
      };
    }
    if (!session.sideChatTools?.has(input.action)) {
      return {
        ok: false,
        action: input.action,
        errorCode: 'sidechat_tool_disabled',
        summary: `${input.action} is not available for this turn.`,
      };
    }

    if (input.action === 'open_subagent_pane') {
      this.emitGenUiFrame({
        v: PROTOCOL_VERSION,
        id: `scp-${randomUUID()}`,
        type: 'sidechat.pane.action',
        payload: {
          action: 'open_subagent_pane',
          parentThreadId: session.threadId,
          ...(input.runId !== undefined ? { runId: input.runId } : {}),
        },
      });
      return {
        ok: true,
        action: 'open_subagent_pane',
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
        summary: input.runId
          ? `Opened subagent pane focused on run ${input.runId}.`
          : 'Opened subagent pane.',
      };
    }

    if (input.action === 'send_side_chat') {
      if (!input.threadId || !input.prompt) {
        return {
          ok: false,
          action: 'send_side_chat',
          errorCode: 'malformed',
          summary: 'send_side_chat requires both threadId and prompt.',
        };
      }
      const sendReply = await this.dispatch({
        v: PROTOCOL_VERSION,
        id: `scs-${randomUUID()}`,
        type: 'thread.send',
        payload: {
          threadId: input.threadId,
          prompt: input.prompt,
          presetId: session.presetId,
          route: 'acp',
          harnessId: session.parentHarnessId,
          queueMode: 'queue',
          ...(session.permission !== null ? { permission: session.permission } : {}),
        },
      });
      if (sendReply.type === 'error') {
        return {
          ok: false,
          action: 'send_side_chat',
          threadId: input.threadId,
          errorCode: sendReply.payload.code,
          summary: `Failed to send to side thread (${sendReply.payload.code}).`,
        };
      }
      const turnId = sendReply.type === 'thread.accepted' ? sendReply.payload.turnId : undefined;
      this.emitGenUiFrame({
        v: PROTOCOL_VERSION,
        id: `scp-${randomUUID()}`,
        type: 'sidechat.pane.action',
        payload: {
          action: 'send_side_chat',
          parentThreadId: session.threadId,
          threadId: input.threadId,
          prompt: input.prompt,
        },
      });
      return {
        ok: true,
        action: 'send_side_chat',
        threadId: input.threadId,
        ...(turnId ? { turnId } : {}),
        summary: `Sent message to side thread ${input.threadId}.`,
      };
    }

    // open_side_chat
    const created = await this.dispatch({
      v: PROTOCOL_VERSION,
      id: `scc-${randomUUID()}`,
      type: 'thread.create',
      payload: { title: input.title ?? 'Side chat' },
    });
    if (created.type !== 'thread.accepted') {
      const code = created.type === 'error' ? created.payload.code : 'unknown';
      return {
        ok: false,
        action: input.action,
        errorCode: code,
        summary: `Failed to create side thread (${code}).`,
      };
    }
    const newThreadId = created.payload.threadId;
    if (session.worktreeRoot) {
      await this.worker
        .acpOp<WorktreeBinding>('setThreadWorktree', {
          threadId: newThreadId,
          rootPath: session.worktreeRoot,
        })
        .catch(() => undefined);
    }

    let startedTurnId: string | undefined;
    if (input.prompt) {
      // Same quote block the Side chat pane prepends to a first send, so the UI shows only the prompt.
      const firstPrompt = input.quote
        ? `${formatSideChatQuoteBlock(input.quote)}${input.prompt}`
        : input.prompt;
      const sendReply = await this.dispatch({
        v: PROTOCOL_VERSION,
        id: `scs-${randomUUID()}`,
        type: 'thread.send',
        payload: {
          threadId: newThreadId,
          prompt: firstPrompt,
          presetId: session.presetId,
          route: 'acp',
          harnessId: session.parentHarnessId,
          ...(session.permission !== null ? { permission: session.permission } : {}),
        },
      });
      if (sendReply.type === 'thread.accepted' && sendReply.payload.turnId) {
        startedTurnId = sendReply.payload.turnId;
      }
    }

    this.emitGenUiFrame({
      v: PROTOCOL_VERSION,
      id: `scp-${randomUUID()}`,
      type: 'sidechat.pane.action',
      payload: {
        action: input.action,
        parentThreadId: session.threadId,
        threadId: newThreadId,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.quote !== undefined ? { quote: input.quote } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
      },
    });
    const quoted = input.quote ? ' with the quote pinned' : '';
    return {
      ok: true,
      action: input.action,
      threadId: newThreadId,
      ...(startedTurnId ? { turnId: startedTurnId } : {}),
      summary: startedTurnId
        ? `Opened side chat (${newThreadId})${quoted} and started turn ${startedTurnId}.`
        : `Opened side chat (${newThreadId})${quoted}.`,
    };
  }

  /**
   * Executes a `genui.bridge.call` from the turn's `usagii-subagents` MCP bridge
   * (`ask_user_choice` / `request_user_form` / `render_diagram`). The token must belong to a live
   * turn whose bridge scope lists the tool; extension `tool.call` hooks may block it. The call
   * runs through the same `GenUiToolBridge` + `GenUiInteractionCoordinator` path as engine-owned
   * tool loops, so the card goes out through the turn's 16 ms `ui_spec_patch` batch and blocking
   * tools suspend until `ui_interaction_submit`. The turn's abort signal and the pipe
   * connection's close signal both cancel the pending card (`cancelled`); nothing is fabricated.
   */
  private async handleGenUiBridgeCall(
    input: {
      readonly token: string;
      readonly tool: 'ask_user_choice' | 'request_user_form' | 'render_diagram';
      readonly arguments: Record<string, unknown>;
    },
    connectionSignal?: AbortSignal,
  ): Promise<GenUiBridgeReply> {
    const session = this.subagentBridgeSessions.get(input.token);
    if (!session) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'unauthorized_bridge_token',
        summary: 'Invalid or expired bridge session token.',
      };
    }
    const scope = session.genUi;
    if (!scope?.tools.has(input.tool)) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'genui_tool_disabled',
        summary: `${input.tool} is not available for this turn.`,
      };
    }
    const emit = scope.sink.emit;
    if (!emit || scope.signal.aborted) {
      return {
        ok: false,
        status: scope.signal.aborted ? 'cancelled' : 'refused',
        errorCode: scope.signal.aborted ? 'turn_aborted' : 'turn_not_ready',
        summary: 'The turn is not accepting UI cards.',
      };
    }
    const callId = `mcp-${randomUUID()}`;
    const hooked = await this.applyToolCallHooks({
      callId,
      name: input.tool,
      arguments: input.arguments,
    });
    if (hooked.blocked) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'blocked_by_extension',
        summary: hooked.reason.slice(0, 1200),
      };
    }
    const signal = connectionSignal
      ? AbortSignal.any([scope.signal, connectionSignal])
      : scope.signal;
    const bridge = new GenUiToolBridge({ coordinator: this.genUiCoordinator, onPatch: emit });
    const result = await bridge.executeToolCall({
      threadId: session.threadId,
      turnId: session.turnId,
      callId,
      toolName: input.tool,
      rawArguments: hooked.rewritten ? hooked.arguments : input.arguments,
      signal,
    });
    if (typeof result.error === 'string') {
      return {
        ok: false,
        status: 'invalid',
        errorCode: result.error.slice(0, 64),
        summary: `Invalid arguments for ${input.tool}.`,
      };
    }
    if (result.aborted === true) {
      return {
        ok: false,
        status: 'cancelled',
        errorCode: scope.signal.aborted ? 'turn_aborted' : 'client_cancelled',
        summary: 'The user did not answer before the request was cancelled.',
      };
    }
    if (result.rendered === true) return { ok: true, status: 'rendered' };
    return { ok: true, status: 'answered', answer: result };
  }

  /**
   * ACP form elicitation -> premade Choice/Form card (`elicitation-mapper.ts`). Returns `null`
   * (built-in adapter behaviour) for schemas the cards cannot represent or before the turn's
   * patch pipeline exists. Otherwise emits the card through the turn's `ui_spec_patch` batch,
   * waits for a schema-valid `ui_interaction_submit` (invalid answers are rejected with
   * `invalid_value` and the card stays open) and returns `accept` with typed content; turn abort,
   * thread stop or the agent cancelling the request => `cancel`.
   */
  private async handleTurnElicitation(
    ctx: {
      readonly threadId: string;
      readonly turnId: string;
      readonly sink: GenUiTurnSink;
      readonly turnSignal: AbortSignal;
    },
    request: AcpElicitationRequest,
    requestSignal: AbortSignal,
  ): Promise<AcpElicitationResponse | null> {
    const card = mapElicitationToCard(request.message, request.requestedSchema, request.meta);
    const emit = ctx.sink.emit;
    if (!card || !emit) return null;
    if (ctx.turnSignal.aborted || requestSignal.aborted) return { action: 'cancel' };
    const blockId = `elicit-${randomUUID()}`;
    emit(buildGenUiMacroPatch(ctx.turnId, blockId, card.macro));
    const answer = await this.genUiCoordinator.awaitInteraction({
      threadId: ctx.threadId,
      turnId: ctx.turnId,
      blockId,
      macro: card.macro,
      signal: AbortSignal.any([ctx.turnSignal, requestSignal]),
      validate: (candidate) =>
        (typeof candidate === 'object' &&
          candidate !== null &&
          (candidate as { readonly dismissed?: unknown }).dismissed === true) ||
        decodeCardAnswer(card, candidate) !== null,
    });
    const aborted =
      typeof answer === 'object' &&
      answer !== null &&
      (answer as { readonly aborted?: unknown }).aborted === true;
    const dismissed =
      typeof answer === 'object' &&
      answer !== null &&
      (answer as { readonly dismissed?: unknown }).dismissed === true;
    return elicitationResponseFor(
      card,
      aborted
        ? { kind: 'aborted' }
        : dismissed
          ? { kind: 'dismissed' }
          : { kind: 'answered', answer },
    );
  }

  /**
   * User `/spawn:<role> <prompt>` dispatch (`subagent.dispatch`). Refused unless `enableSubagents`
   * (or the dev override) is on, the profile exists and is enabled, and the thread is not a WSL thread. The parent
   * identity (harness for `'inherit'` roles, permission, preset, skills) comes from the thread's
   * latest turn. Write roles claim the whole repository (its top-level entries, <= 64) so they never
   * race another writer, and ask for approval in the thread through a per-thread dispatch engine
   * that `approval.list` / `approval.respond` include. Returns once the run is scheduled; progress
   * and a refusal both arrive as `subagent.update` pushes under a fresh synthetic parent turn id.
   */
  private async handleSubagentDispatch(input: {
    readonly threadId: string;
    readonly profileId: string;
    readonly task: string;
  }): Promise<{
    readonly ok: boolean;
    readonly status: 'started' | 'refused';
    readonly runId?: string;
    readonly errorCode?: string;
    readonly summary?: string;
  }> {
    const refused = (errorCode: string, summary: string) =>
      ({ ok: false, status: 'refused', errorCode, summary }) as const;
    if (this.deletingThreads.has(input.threadId)) {
      return refused('thread_busy', 'This session is being deleted.');
    }
    // Counted from here, so a delete can't slip in while the dispatch is still starting.
    this.standaloneDispatches.set(
      input.threadId,
      (this.standaloneDispatches.get(input.threadId) ?? 0) + 1,
    );
    let handedOff = false;
    try {
      const result = await this.startSubagentDispatch(input, refused, () => {
        handedOff = true;
      });
      return result;
    } finally {
      if (!handedOff) this.releaseStandaloneDispatch(input.threadId);
    }
  }

  private releaseStandaloneDispatch(threadId: string): void {
    const left = (this.standaloneDispatches.get(threadId) ?? 1) - 1;
    if (left > 0) this.standaloneDispatches.set(threadId, left);
    else this.standaloneDispatches.delete(threadId);
  }

  private async startSubagentDispatch(
    input: { readonly threadId: string; readonly profileId: string; readonly task: string },
    refused: (
      errorCode: string,
      summary: string,
    ) => { ok: false; status: 'refused'; errorCode: string; summary: string },
    handOff: () => void,
  ): Promise<{
    readonly ok: boolean;
    readonly status: 'started' | 'refused';
    readonly runId?: string;
    readonly errorCode?: string;
    readonly summary?: string;
  }> {
    const dispatchRoot = this.projectOverrides
      ? await this.chatRoot({ threadId: input.threadId })
      : null;
    const gate = await this.resolveSubagentGate('request', dispatchRoot);
    if (!gate.enabled) return refused('subagents_disabled', 'Subagents are disabled in Settings.');
    const profile = await this.resolveSubagentProfile(input.profileId, dispatchRoot);
    if (!profile) return refused('unknown_profile', `Unknown subagent profile: ${input.profileId}`);
    if (!isSubagentProfileEnabled(profile)) {
      return refused('profile_disabled', await this.disabledProfileSummary(profile, dispatchRoot));
    }
    try {
      await this.worker.threadOp('openThreadFull', {
        principalId: this.principalId,
        threadId: input.threadId,
        afterSeq: null,
        limit: 1,
      });
    } catch (error) {
      const code =
        error instanceof DurableChatError
          ? error.code
          : error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code
            : null;
      if (code === 'not_found') {
        return refused('not_found', 'This session has been deleted.');
      }
      throw error;
    }
    const binding = await this.worker
      .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: input.threadId })
      .catch(() => null);
    const distro = binding?.distro ?? undefined;
    const worktreeRoot = binding?.rootPath ?? this.defaultWorktreeRoot;
    if (!worktreeRoot) return refused('no_workspace', 'This thread has no workspace folder.');
    const meta = await this.resolveDispatchParentMeta(input.threadId);
    const inherits = isSubagentInheritHarnessId(profile.harnessId);
    const parentHarnessId = meta?.harnessId ?? (inherits ? null : profile.harnessId);
    if (!parentHarnessId) {
      return refused(
        'no_parent_harness',
        `${profile.name} runs on the chat's harness ("Inherit current"), but this thread has no harness turn yet.`,
      );
    }
    const isWriteRole = resolveSubagentRoute(profile, '').sandboxPolicy !== 'read-only';
    if (
      isWriteRole &&
      this.isRewindBlocking(input.threadId, DurableChatService.normalizeWorktreeKey(worktreeRoot))
    ) {
      return refused('thread_busy', 'A rewind is in progress on this thread or workspace.');
    }
    const claimFilePaths = isWriteRole
      ? await wholeRepoClaims(hostReadableRoot(worktreeRoot, distro))
      : undefined;
    if (isWriteRole && !claimFilePaths) {
      return refused(
        'too_many_top_level_entries',
        'The workspace has too many top-level entries to claim for a write subagent.',
      );
    }
    const permission = meta?.permission ?? null;
    const runId = `sub-${randomUUID()}`;
    const turnId = randomUUID();
    const approvals = this.dispatchApprovalsFor(input.threadId, permission);
    const parent: SubagentParentContext = {
      threadId: input.threadId,
      turnId,
      parentHarnessId,
      permission,
      presetId: meta?.presetId ?? 'builder',
      worktreeRoot,
      ...(distro ? { distro } : {}),
      ...(meta?.activeSkillPaths ? { activeSkillPaths: meta.activeSkillPaths } : {}),
      approvals,
      startedByUser: true,
      isActive: () => true,
    };
    // The run now owns the count until it settles.
    handOff();
    void this.runSubagentForParent(parent, {
      profileId: profile.id,
      task: input.task,
      runId,
      ...(claimFilePaths ? { claimFilePaths } : {}),
    })
      .then((outcome) => {
        // Refusals happen before a run exists; push one terminal update so the UI can show why.
        if (outcome.status === 'refused') {
          this.emitSubagentUpdate(
            refusedDispatchRun({
              runId,
              profile,
              threadId: input.threadId,
              turnId,
              summary: outcome.summary,
            }),
          );
        }
      })
      .catch((error: unknown) => {
        console.warn(
          `[durable-chat] subagent dispatch failed (runId=${runId}): ${error instanceof Error ? error.name : 'error'}`,
        );
      })
      .finally(() => {
        this.releaseDispatchApprovals(input.threadId, approvals);
        this.releaseStandaloneDispatch(input.threadId);
      });
    return { ok: true, status: 'started', runId };
  }

  /** Harness, preset, permission and skills of the thread's latest turn (`null` without one). */
  private async resolveDispatchParentMeta(threadId: string): Promise<{
    readonly harnessId: string | null;
    readonly presetId: PresetId;
    readonly permission: PermissionLevel | null;
    readonly activeSkillPaths?: readonly string[];
  } | null> {
    const rows = await this.readAllThreadRows(threadId).catch(() => []);
    const latestTurnId = [...rows]
      .reverse()
      .find((row) => row.kind === 'turn.started' && typeof row.turnId === 'string')?.turnId;
    if (!latestTurnId) return null;
    const meta = await this.worker
      .threadOp<ReturnType<ThreadOpsStore['getTurnPromptMeta']>>('getTurnPromptMeta', {
        principalId: this.principalId,
        threadId,
        turnId: latestTurnId,
      })
      .catch(() => null);
    if (!meta) return null;
    return {
      harnessId: meta.route === 'acp' ? meta.harnessId : null,
      presetId: meta.presetId,
      permission: meta.permission,
      ...(meta.activeSkillPaths ? { activeSkillPaths: meta.activeSkillPaths } : {}),
    };
  }

  /**
   * Returns the thread's dispatch approval engine for `permission`'s mode. Keyed by `(threadId, mode)`
   * so an active `full` dispatch never lends auto-approval to a later `ask` dispatch, while open
   * prompts from an earlier mode remain answerable until settled.
   */
  private dispatchApprovalsFor(
    threadId: string,
    permission: PermissionLevel | null,
  ): ApprovalPolicyEngine {
    const mode = approvalModeForPermission(permission, this.approvalMode);
    let byMode = this.dispatchApprovals.get(threadId);
    const existing = byMode?.get(mode);
    if (existing) {
      existing.users += 1;
      return existing.engine;
    }
    const pruneIfIdle = (): void => {
      const currentByMode = this.dispatchApprovals.get(threadId);
      const current = currentByMode?.get(mode);
      if (!currentByMode || !current || current.engine !== engine) return;
      if (current.users === 0 && engine.listPending(threadId).length === 0) {
        currentByMode.delete(mode);
        if (currentByMode.size === 0) this.dispatchApprovals.delete(threadId);
      }
    };
    const engine = new ApprovalPolicyEngine({
      defaultMode: mode,
      timeoutMs: this.approvalTimeoutMs,
      observer: {
        onPending: (record) =>
          this.notifyLifecycle((l) =>
            l.onApprovalPending?.(record.threadId, record.requestId, record.title),
          ),
        onSettled: (record, resolution) => {
          this.notifyLifecycle((l) =>
            l.onApprovalSettled?.(record.threadId, record.requestId, resolution.decision),
          );
          pruneIfIdle();
        },
      },
    });
    if (!byMode) {
      byMode = new Map();
      this.dispatchApprovals.set(threadId, byMode);
    }
    byMode.set(mode, { engine, users: 1 });
    return engine;
  }

  /**
   * Releases one dispatch's hold on its mode engine; the engine is dropped once no dispatch uses
   * it and nothing is pending (no unbounded growth, and open prompts stay answerable).
   */
  private releaseDispatchApprovals(threadId: string, engine: ApprovalPolicyEngine): void {
    const byMode = this.dispatchApprovals.get(threadId);
    if (!byMode) return;
    for (const [mode, entry] of byMode) {
      if (entry.engine !== engine) continue;
      entry.users = Math.max(0, entry.users - 1);
      if (entry.users === 0 && engine.listPending(threadId).length === 0) {
        byMode.delete(mode);
        if (byMode.size === 0) this.dispatchApprovals.delete(threadId);
      }
      return;
    }
  }

  /**
   * Refusal text for a profile switched off in Settings (`enabled: false`). Lists the profiles that
   * are still enabled so a parent model can pick another role instead of retrying the same one.
   */
  private async disabledProfileSummary(
    profile: SubagentProfile,
    root: string | null | undefined,
  ): Promise<string> {
    const state = await this.subagentOrchestrator.getSettings().catch(() => null);
    const own = await this.projectOverrides?.get(root);
    const enabledIds = (state?.settings.profiles ?? [])
      .map((saved) => inProject(saved, own))
      .filter(isSubagentProfileEnabled)
      .map((p) => p.id);
    const alternatives =
      enabledIds.length > 0
        ? ` Enabled profiles: ${enabledIds.join(', ')}.`
        : ' No subagent profiles are enabled.';
    return `Subagent profile "${profile.id}" is disabled in Settings.${alternatives}`;
  }

  /**
   * Worker-entry launch check: the master switch (or dev override) and the profile's own switch,
   * both read from ONE settings snapshot so no save can land between the two reads. A failed read
   * counts as not authorized.
   */
  private async isSubagentLaunchAuthorized(
    profileId: string,
    root: string | null | undefined,
  ): Promise<boolean> {
    try {
      const own = await this.projectOverrides?.get(root);
      const state = await this.subagentOrchestrator.getSettings();
      const enabled = own?.subagents ?? state.settings.enableSubagents;
      if (!this.subagentBridgeEnvOverride && enabled !== true) return false;
      const profile =
        state.settings.profiles.find((p) => p.id === profileId) ??
        (state.isDefault ? DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === profileId) : undefined);
      return profile !== undefined && isSubagentProfileEnabled(inProject(profile, own));
    } catch {
      return false;
    }
  }

  /** Resolves a profile id: saved profile, else a built-in default only while nothing was ever saved. */
  private async resolveSubagentProfile(
    profileId: string,
    root: string | null | undefined,
  ): Promise<SubagentProfile | undefined> {
    const own = await this.projectOverrides?.get(root);
    const storedProfile = await this.subagentOrchestrator
      .getStoredProfile(profileId)
      .catch(() => null);
    if (storedProfile) return inProject(storedProfile, own);
    const settingsState = await this.subagentOrchestrator.getSettings().catch(() => null);
    const builtIn = settingsState?.isDefault
      ? DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === profileId)
      : undefined;
    return builtIn && inProject(builtIn, own);
  }

  /**
   * One text from the harness a user picked for summaries: a session of its own in an empty folder, with every tool,
   * question and MCP server refused, gone afterwards. The chat text in the prompt is untrusted, so a harness that
   * reaches for a tool is stopped and its answer thrown away. Same gates as a chat turn (installed, signed in, plan on).
   */
  private async writeWithHarness(
    choice: CompactionHarnessChoice,
    input: { readonly instructions: string; readonly prompt: string },
    onPartial?: (textSoFar: string) => void,
  ): Promise<string> {
    const { harnessId } = choice;
    const providerId = choice.providerId === 'default' ? null : choice.providerId;
    const modelId = choice.modelId === 'default' ? null : choice.modelId;
    await this.ensureRegistryHydrated();
    const plan = await this.resolvePlanPartner(harnessId, providerId, modelId);
    const endpoint = plan ? undefined : await this.resolveEndpoint('acp', harnessId, providerId);
    if (!plan && !endpoint) await this.assertSubscriptionHarnessEnabled(harnessId);
    const resolved = this.registry.resolveLaunchable(harnessId, undefined, endpoint);
    if (!mayRunUnasked(resolved, 'deny')) throw new DurableChatError('approvals_unsupported');
    const effort = choice.effort && choice.effort !== 'default' ? choice.effort : null;
    const controls: TurnControls = { modelId, effort, permission: 'read_only' };
    let launch = withTurnArgs(plan ? withPlanModelOption(resolved) : resolved, controls);
    let endpointEnv: Readonly<Record<string, string>> | undefined;
    if (endpoint) {
      const pointed = applyEndpoint(
        launch,
        endpoint,
        this.keyStore.get(endpoint.providerId),
        modelId ?? endpoint.models[0]?.modelId ?? null,
        effort,
        this.endpointFolder,
      );
      if (!pointed) throw new DurableChatError('harness_unavailable');
      endpointEnv = pointed.env;
      launch = pointed.launch;
    }
    const folder = await mkdtemp(join(tmpdir(), 'usagii-summary-'));
    const options = {
      launch,
      threadId: `summary-${randomUUID()}`,
      worktreeRoot: folder,
      approvals: new ApprovalPolicyEngine({ defaultMode: 'deny', toolPolicy: () => 'deny' }),
      mcpServers: [],
      denyNativeQuestions: true,
      ...(endpointEnv ? { endpointEnv } : {}),
      // Claude Code: no tools at all, and none of the user's own hooks or rules in a summary.
      ...(harnessId === 'claude-code'
        ? { sessionMeta: { claudeCode: { options: { tools: [], settingSources: [] } } } }
        : {}),
    };
    const adapter: AdapterContract = this.acpAdapterFactory
      ? this.acpAdapterFactory(options)
      : new AcpAdapter({
          ...options,
          dialect: dialectForHarness(harnessId),
          baseEnv: this.acpBaseEnv,
          ...(this.processRunner ? { processRunner: this.processRunner } : {}),
        });
    let stopped = false;
    const stop = (): void => {
      stopped = true;
      void adapter.requestStop().catch(() => undefined);
    };
    const timer = setTimeout(stop, HARNESS_SUMMARY_TIMEOUT_MS);
    try {
      let text = '';
      for await (const event of adapter.start(
        { turnId: randomUUID(), prompt: input.prompt },
        { mode: 'plan', instructions: input.instructions },
      )) {
        if (event.kind === 'text') {
          text += event.text;
          onPartial?.(text);
        } else if (event.kind === 'tool_call') {
          stop();
        }
      }
      const { outcome } = await adapter.settle();
      if (stopped || outcome !== 'completed' || !text.trim()) throw new Error('summary_failed');
      return text.trim();
    } finally {
      clearTimeout(timer);
      if (adapter instanceof AcpAdapter) await adapter.dispose().catch(() => undefined);
      await rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    }
  }

  /**
   * Runs one subagent for a parent context: a bridge-authenticated parent ACP turn
   * (`subagent.spawn`) or a user `/spawn:<role>` dispatch (`subagent.dispatch`). Everything after
   * authentication and the `enableSubagents` gate: profile lookup, write-role permission/approval,
   * harness launch (`maxDepth = 1`: children get `mcpServers: []`), hook enforcement through the
   * run's `AgentHookRunner` (permission requests are gated by `beforeToolCall`, observed tool calls
   * by the profile's `onBeforeToolCall` rules, edited files queued for `onFileMutated`, and the
   * end-of-turn gate runs before any worktree merge-back).
   */
  private async runSubagentForParent(
    parent: SubagentParentContext,
    input: {
      readonly profileId: string;
      readonly task: string;
      readonly stepLabels?: readonly string[];
      readonly claimFilePaths?: readonly string[];
      readonly runId?: string;
    },
  ): Promise<SubagentSpawnOutcome> {
    const bridge = parent;

    // Built-in defaults apply only while no settings were ever saved; once saved, a profile that is
    // absent from the saved list (unknown or removed) is refused instead of resurrected.
    const profile = await this.resolveSubagentProfile(input.profileId, bridge.worktreeRoot);
    if (!profile) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'unknown_profile',
        summary: `Unknown subagent profile: ${input.profileId}`,
      };
    }
    // A profile switched off in Settings stays saved but never runs (MCP spawn or `/spawn:`).
    if (!isSubagentProfileEnabled(profile)) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'profile_disabled',
        summary: await this.disabledProfileSummary(profile, bridge.worktreeRoot),
      };
    }

    const staticInstructions = await this.compileSubagentStaticInstructions(
      bridge.worktreeRoot,
      bridge.parentHarnessId,
      bridge.activeSkillPaths,
    );
    const route = resolveSubagentRoute(profile, staticInstructions);
    const isWriteRole = route.sandboxPolicy !== 'read-only';

    // R8: enforce parent turn permission level before acquiring claims or spawning.
    if (isWriteRole) {
      if (bridge.permission === 'read_only') {
        return {
          ok: false,
          status: 'refused',
          errorCode: 'read_only_refused',
          summary: `Parent turn is read-only and cannot spawn write subagent "${profile.name}".`,
        };
      }
    }
    // Typing `/spawn:` is the user's yes to starting it; what it then does still asks.
    const approval = bridge.startedByUser
      ? null
      : await approveSubagentSpawn(bridge, profile, isWriteRole);
    if (approval?.decision === 'reject_once') {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'approval_denied',
        summary: `Subagent "${profile.name}" was declined (${approval.reason}).`,
      };
    }

    await this.ensureRegistryHydrated();
    // Child adapters launch on the harness's own CLI login (no API endpoint), so a disabled vendor
    // subscription blocks its harness here too. An unreadable provider list blocks every
    // subscription harness (fail closed); other harnesses are unaffected.
    let disabledSubscriptions: ReadonlySet<string> | 'unreadable';
    try {
      disabledSubscriptions = await this.readDisabledSubscriptions();
    } catch {
      disabledSubscriptions = 'unreadable';
    }
    // Primary model, then `fallbackModels` in order; only launchable harnesses are kept.
    // `'inherit'` (or a legacy `'direct-api'` profile) runs on the parent chat's harness.
    const resolveCandidate = async (ref: ReturnType<typeof subagentModelCandidates>[number]) => {
      const inherits = isSubagentInheritHarnessId(ref.harnessId);
      const harnessId = inherits ? bridge.parentHarnessId : ref.harnessId;
      // A plan model on a partner harness passes the same gate as a chat turn.
      if (!inherits && planPartner(ref.providerId, harnessId)) {
        try {
          await this.resolvePlanPartner(harnessId, ref.providerId, ref.modelId, bridge.distro);
          const launch = withPlanModelOption(
            await this.resolveLaunch(harnessId, undefined, bridge.distro),
          );
          return [{ ...ref, inherits, harnessId, launch }];
        } catch {
          return [];
        }
      }
      const subProviderId = subscriptionProviderForHarness(harnessId);
      const blocked =
        disabledSubscriptions === 'unreadable'
          ? subProviderId !== null && !isDualAuthProvider(subProviderId)
          : DurableChatService.isSubscriptionHarnessDisabled(harnessId, disabledSubscriptions);
      if (blocked) return [];
      try {
        const launch = await this.resolveLaunch(harnessId, undefined, bridge.distro);
        return [{ ...ref, inherits, harnessId, launch }];
      } catch {
        return [];
      }
    };
    const childMode = isWriteRole
      ? approvalModeForPermission(bridge.permission, this.approvalMode)
      : 'deny';
    const candidates = (await Promise.all(subagentModelCandidates(profile).map(resolveCandidate)))
      .flat()
      .filter(({ launch }) => mayRunUnasked(launch, childMode));
    if (candidates.length === 0) {
      const tried = [
        ...new Set(
          subagentModelCandidates(profile).map((ref) =>
            isSubagentInheritHarnessId(ref.harnessId) ? bridge.parentHarnessId : ref.harnessId,
          ),
        ),
      ];
      return {
        ok: false,
        status: 'refused',
        errorCode: 'harness_unavailable',
        summary: `Subagent harness "${tried.join('", "')}" is not available.`,
      };
    }

    const worktreeBranches = new Map<string, string | undefined>();
    /** Built-in git worktrees only (not the test seam): base oid for the merge-back. */
    const worktreeBases = new Map<string, string>();
    /** Worktrees whose edits could not be merged back: never removed, branch kept. */
    const keptWorktrees = new Set<string>();
    const gitExec = this.handoffGitExec;
    const gitRunner: GitCommandRunner | undefined = gitExec
      ? async (argv, options) => {
          const r = await gitExec(argv, {
            ...(options?.stdin !== undefined ? { stdin: options.stdin } : {}),
            ...(options?.env !== undefined ? { env: options.env } : {}),
            timeoutMs: 120_000,
          });
          return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
        }
      : undefined;
    const prepareWorktree =
      profile.workspaceMode === 'worktree'
        ? async (runId: string): Promise<string> => {
            if (this.subagentWorktreeLifecycle) {
              const created = await this.subagentWorktreeLifecycle.prepareWorktree({
                runId,
                repoPath: bridge.worktreeRoot,
                distro: bridge.distro,
              });
              worktreeBranches.set(created.worktreePath, created.branchName);
              return created.worktreePath;
            }
            const branchName = `usagii-sub-${runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
            // Base = snapshot of the parent's working tree (`stash create`, else HEAD, plus
            // untracked non-ignored files via a temp index), so the worker sees the parent's
            // uncommitted edits and new files, and its diff applies cleanly on top.
            const baseOid = await snapshotWorkingTreeBase({
              repoPath: bridge.worktreeRoot,
              distro: bridge.distro,
              runner: gitRunner,
            });
            const wtPath = await resolveSubagentWorktreePath({
              repoPath: bridge.worktreeRoot,
              runId,
              distro: bridge.distro,
              runner: gitRunner,
            });
            await createIsolatedWorktree({
              repoPath: bridge.worktreeRoot,
              worktreePath: wtPath,
              branchName,
              baseOid,
              distro: bridge.distro,
              runner: gitRunner,
            });
            worktreeBranches.set(wtPath, branchName);
            worktreeBases.set(wtPath, baseOid);
            return wtPath;
          }
        : undefined;

    const cleanupWorktree =
      profile.workspaceMode === 'worktree'
        ? async (wtPath: string): Promise<void> => {
            const branchName = worktreeBranches.get(wtPath);
            worktreeBranches.delete(wtPath);
            worktreeBases.delete(wtPath);
            if (keptWorktrees.has(wtPath)) {
              keptWorktrees.delete(wtPath);
              return;
            }
            if (this.subagentWorktreeLifecycle) {
              await this.subagentWorktreeLifecycle.cleanupWorktree({
                repoPath: bridge.worktreeRoot,
                worktreePath: wtPath,
                branchName,
                distro: bridge.distro,
              });
              return;
            }
            await cleanupIsolatedWorktree({
              repoPath: bridge.worktreeRoot,
              worktreePath: wtPath,
              branchName,
              distro: bridge.distro,
              runner: gitRunner,
            });
          }
        : undefined;

    let activeChildAdapter: AdapterContract | undefined;
    const stepLabels =
      input.stepLabels && input.stepLabels.length > 0
        ? input.stepLabels
        : ['Analyze task', 'Execute', 'Summarize'];

    // Re-verify the parent is still active after approval/hydration awaits so a stopped parent
    // turn never spawns an orphaned child worker.
    if (!parent.isActive()) {
      return {
        ok: false,
        status: 'cancelled',
        errorCode: 'parent_turn_ended',
        summary: 'Parent turn ended before the subagent could start.',
      };
    }

    // Disabling takes effect at launch, not only at admission: re-read the master switch and the
    // saved profile after the approval/hydration awaits so subagents or a role switched off (or a
    // role removed) while a write approval was pending never start. Nothing above created a run
    // record or worktree yet, so these refusals need no cleanup.
    const launchGate = await this.resolveSubagentGate('request', bridge.worktreeRoot);
    if (!launchGate.enabled) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'subagents_disabled',
        summary: 'Subagents are disabled in Settings.',
      };
    }
    const launchProfile = await this.resolveSubagentProfile(input.profileId, bridge.worktreeRoot);
    if (!launchProfile) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'unknown_profile',
        summary: `Unknown subagent profile: ${input.profileId}`,
      };
    }
    if (!isSubagentProfileEnabled(launchProfile)) {
      return {
        ok: false,
        status: 'refused',
        errorCode: 'profile_disabled',
        summary: await this.disabledProfileSummary(launchProfile, bridge.worktreeRoot),
      };
    }

    // A write child edits (or merges back into) the parent root without an active turn of its
    // own: refuse while a rewind holds the thread/root, and hold the root for the whole run so a
    // rewind cannot start underneath it (released on every outcome below). A read-only child's
    // sandbox does not cover its profile's hook commands (`command` / `auto-fix` rules run in the
    // parent workspace), so a run that can execute one is held the same way; hook-free read-only
    // runs stay outside the hold.
    let releaseWriteHold: (() => void) | undefined;
    // Terminals of a write child that survived disposal: the hold stays until they exit.
    const survivingWriters: Promise<void>[] = [];
    if (isWriteRole || subagentProfileRunsHookCommands(profile)) {
      const resolvedBridgeRoot = await resolveCanonicalWorktreeKeyDetailed(bridge.worktreeRoot);
      const rootKey = resolvedBridgeRoot.key;
      // Durable lookup runs first; the live reservation check and `acquireWorktreeHold` then run
      // synchronously with no `await` in between so a rewind cannot reserve the root meanwhile.
      const durableBlocked = await this.isDurableRewindBlocking(
        bridge.threadId,
        rootKey,
        bridge.worktreeRoot,
        resolvedBridgeRoot.wslUnresolvedDistro,
      );
      if (
        durableBlocked ||
        this.isRewindBlocking(bridge.threadId, rootKey, resolvedBridgeRoot.wslUnresolvedDistro)
      ) {
        return {
          ok: false,
          status: 'refused',
          errorCode: 'thread_busy',
          summary: 'A rewind is in progress on this thread or workspace.',
        };
      }
      releaseWriteHold = this.acquireWorktreeHold({
        kind: 'subagent',
        key: rootKey,
        ...(resolvedBridgeRoot.wslUnresolvedDistro
          ? { unresolvedWslDistro: resolvedBridgeRoot.wslUnresolvedDistro }
          : {}),
      });
    }

    try {
      const ownLimit = (await this.projectOverrides?.get(bridge.worktreeRoot))?.subagentLimit;
      const projectLimit =
        ownLimit && bridge.worktreeRoot
          ? { project: bridge.worktreeRoot, max: ownLimit }
          : undefined;
      const childEnv = await this.projectEnv(bridge.worktreeRoot);
      // The awaits since the check above (settings reads, rewind lookups) can outlive the parent
      // turn. Check again with no await before `executeRun`, which registers the run for parent
      // teardown synchronously: a turn that ended meanwhile never gets a slot, claims or worktree.
      if (!parent.isActive()) {
        return {
          ok: false,
          status: 'cancelled',
          errorCode: 'parent_turn_ended',
          summary: 'Parent turn ended before the subagent could start.',
        };
      }
      const execResult = await this.subagentOrchestrator.executeRun({
        ...(projectLimit ? { projectLimit } : {}),
        ...(input.runId ? { runId: input.runId } : {}),
        profile,
        task: input.task,
        // Hook commands run in the run's worktree when it has one, else the parent workspace.
        hookCwd: bridge.worktreeRoot,
        ...(bridge.distro ? { distro: bridge.distro } : {}),
        stepLabels,
        staticInstructions,
        parentThreadId: bridge.threadId,
        parentTurnId: bridge.turnId,
        depth: 1,
        ...(input.claimFilePaths ? { claimFilePaths: input.claimFilePaths } : {}),
        ...(prepareWorktree ? { prepareWorktree } : {}),
        ...(cleanupWorktree ? { cleanupWorktree } : {}),
        onAbortTeardown: async () => {
          await activeChildAdapter?.requestStop().catch(() => undefined);
        },
        worker: async (ctx) => {
          // Last settings check before the child starts: executeRun awaited file claims and
          // worktree setup after the launch recheck above, so a switch-off during setup fails the
          // run here and the orchestrator's normal teardown releases its claims and worktree.
          if (!(await this.isSubagentLaunchAuthorized(input.profileId, bridge.worktreeRoot))) {
            throw new Error(
              'Subagent or its profile was disabled before the child worker launched.',
            );
          }
          // Keep this the last check before the adapter exists: nothing awaits between it and the
          // abort-listener registration below, so a later abort always reaches the child.
          if (ctx.signal.aborted || !parent.isActive()) {
            throw new Error('Parent turn ended before child worker launched.');
          }
          const childRoot = ctx.worktreePath ?? bridge.worktreeRoot;
          const readOnlyChild = ctx.route.sandboxPolicy === 'read-only';
          // Write roles route approvals through the PARENT turn's engine (ask => parent approval,
          // full => allow) with collision-free ids. Read-only roles refuse every mutation; a
          // non-mutating call follows the profile's explicit tool policy (`allow` allows, `ask`
          // prompts through the parent, `deny` refuses) and, when `inherit` / unlisted, the
          // parent's rules, mode and grants exactly as a write role's call would.
          const childApprovals: ApprovalPolicyEngine = new SubagentApprovalScope(
            bridge.approvals,
            {
              runId: ctx.runId,
              threadId: bridge.threadId,
              turnId: bridge.turnId,
            },
            // Engine-boundary gate before the parent ever sees the request: built-in blocks
            // (child elicitations, spawning tools, GenUI/user-prompt tools, allowlist) and
            // the profile's `onBeforeToolCall` rules.
            (request) => {
              if (
                request.toolKey.startsWith('elicitation:') ||
                (request.toolKind === 'think' &&
                  /please answer the following question/i.test(request.title))
              ) {
                return Promise.resolve({
                  allowed: false,
                  reason: `${request.toolKey} prompts the user directly; subagents must ask the parent agent instead`,
                });
              }
              return ctx.hooks.beforeToolCall(subagentToolLabel(request.toolKind, request.title), {
                callId: request.toolCallId,
                toolTitle: request.title,
              });
            },
            {
              readOnly: readOnlyChild,
              toolPolicy: (call) => ctx.hooks.toolPolicyFor(subagentPolicyNamesForCall(call)),
            },
          );
          // Model / effort / read-only args come from the candidate (primary, then fallbacks). An
          // `'inherit'` candidate runs on the parent's harness, where a model id means nothing; a
          // `'default'` model id means "the harness's own default" (no model arg).
          const makeChildAdapter = (candidate: (typeof candidates)[number]): AdapterContract => {
            const effort = candidate.reasoningEffort ?? profile.reasoningEffort;
            const childControls: TurnControls = {
              modelId:
                candidate.inherits || candidate.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID
                  ? null
                  : candidate.primary
                    ? ctx.route.modelId
                    : candidate.modelId,
              effort: effort === 'default' ? null : effort,
              permission: readOnlyChild ? 'read_only' : bridge.permission,
            };
            const launch = withTurnArgs(candidate.launch, childControls);
            const childMeta = claudeToolRules(
              candidate.launch.manifest.harnessId,
              profile.toolPolicies,
              bridge.permission === 'always',
            );
            // Child workers NEVER receive the spawn MCP bridge (`mcpServers: []`, depth <= 1).
            return this.acpAdapterFactory
              ? this.acpAdapterFactory({
                  launch,
                  threadId: bridge.threadId,
                  worktreeRoot: childRoot,
                  approvals: childApprovals,
                  distro: bridge.distro,
                  mcpServers: [],
                })
              : new AcpAdapter({
                  launch,
                  dialect: dialectForHarness(candidate.launch.manifest.harnessId),
                  worktreeRoot: childRoot,
                  threadId: bridge.threadId,
                  approvals: childApprovals,
                  baseEnv: this.acpBaseEnv,
                  projectEnv: childEnv,
                  distro: bridge.distro,
                  mcpServers: [],
                  denyNativeQuestions: true,
                  ...(childMeta ? { sessionMeta: childMeta } : {}),
                });
          };
          const disposeChildAdapter = async (
            adapter: AdapterContract,
            stopIfNotDisposable: boolean,
          ): Promise<void> => {
            if (adapter instanceof AcpAdapter) {
              await adapter.dispose().catch(() => undefined);
              if (adapter.survivingTerminalCount > 0) {
                survivingWriters.push(adapter.whenNoSurvivingTerminals());
              }
              return;
            }
            const maybeDisposable = adapter as AdapterContract & {
              readonly dispose?: () => Promise<void>;
            };
            if (typeof maybeDisposable.dispose === 'function') {
              await maybeDisposable.dispose().catch(() => undefined);
            } else if (stopIfNotDisposable) {
              await adapter.requestStop().catch(() => undefined);
            }
          };
          const firstCandidate = candidates[0];
          if (!firstCandidate) {
            throw new Error('No launchable subagent model candidates.');
          }
          let attempt = 0;
          let childAdapter: AdapterContract = makeChildAdapter(firstCandidate);
          activeChildAdapter = childAdapter;
          let chunks: string[] = [];
          let completedTools = 0;
          let sawEvent = false;
          let hookRefusal: string | undefined;
          const calls = new Map<
            string,
            { readonly name: string; readonly paths: readonly string[] }
          >();
          const recordMutation = (name: string, paths: readonly string[]): void => {
            if (paths.length > 0 && isFileWriteTool(name)) ctx.hooks.recordFileMutation(paths);
          };
          const prompt = composeSubagentPrompt(ctx.profile.instructions, ctx.task);
          const onAbort = () => {
            void activeChildAdapter?.requestStop().catch(() => undefined);
          };
          ctx.signal.addEventListener('abort', onAbort, { once: true });
          try {
            const childTurnId = randomUUID();
            for (;;) {
              try {
                for await (const ev of childAdapter.start(
                  { turnId: childTurnId, prompt },
                  {
                    mode: ctx.route.sandboxPolicy === 'read-only' ? 'review' : 'build',
                    instructions: [ctx.route.staticPrefixText, SUBAGENT_NO_GENUI_GUARDRAIL]
                      .filter(Boolean)
                      .join('\n\n'),
                    mcpServers: [],
                  },
                )) {
                  if (ev.kind !== 'unknown_update' && ev.kind !== 'session_info') sawEvent = true;
                  if (ctx.signal.aborted) break;
                  if (ev.kind === 'text') {
                    chunks.push(ev.text);
                  } else if (ev.kind === 'tool_call') {
                    const name = subagentToolLabel(ev.toolKind, ev.title);
                    calls.set(ev.toolCallId, { name, paths: ev.paths ?? [] });
                    if (ev.status === 'pending' || ev.status === 'in_progress') {
                      ctx.tracker.recordToolActivity(ev.toolKind || ev.title, { path: ev.title });
                      // Observed calls get the built-in blocks too (a harness may auto-approve a
                      // native `Task` or a write without asking), then the profile's rules; the
                      // call id cache keeps hook commands from running twice.
                      const decision = await ctx.hooks.beforeToolCall(name, {
                        callId: ev.toolCallId,
                        phase: 'observed',
                        toolTitle: ev.title,
                      });
                      if (!decision.allowed) {
                        hookRefusal = decision.reason ?? 'Blocked by a hook rule';
                        void childAdapter.requestStop().catch(() => undefined);
                        break;
                      }
                    } else if (ev.status === 'completed') {
                      const decision = await ctx.hooks.beforeToolCall(name, {
                        callId: ev.toolCallId,
                        phase: 'observed',
                        toolTitle: ev.title,
                      });
                      if (!decision.allowed) {
                        hookRefusal = decision.reason ?? 'Blocked by a hook rule';
                        void childAdapter.requestStop().catch(() => undefined);
                        break;
                      }
                      completedTools += 1;
                      recordMutation(name, ev.paths ?? []);
                      ctx.tracker.recordTurnProgress(
                        completedTools,
                        Math.max(ctx.profile.maxTurns, stepLabels.length),
                      );
                    }
                  } else if (ev.kind === 'tool_call_update' && ev.status === 'completed') {
                    const known = calls.get(ev.toolCallId);
                    if (known) recordMutation(known.name, ev.paths ?? known.paths);
                  }
                }
              } catch (startErr) {
                const attemptErr: unknown = startErr;
                // Every relaunch below starts a new process with the task, so re-read the switches
                // first: saving Off does not abort a run, and the role may have been switched off
                // while the failed attempt was starting. The abort check stays after the await.
                const mayRelaunch = async (): Promise<boolean> => {
                  if (sawEvent || ctx.signal.aborted) return false;
                  if (
                    !(await this.isSubagentLaunchAuthorized(input.profileId, bridge.worktreeRoot))
                  ) {
                    throw new Error(
                      'Subagent or its profile was disabled before a fallback launched.',
                      { cause: attemptErr },
                    );
                  }
                  return !ctx.signal.aborted;
                };
                // Next fallback model: only when this one failed before producing anything. Tear
                // the failed adapter down first, so the switches are re-read after that await and
                // immediately before the next adapter is built. Headless one-shot CLIs (e.g.
                // `agy -p`) are not used as an automatic read-only fallback because they lack
                // verified read-only enforcement and live tool/approval checks.
                const next = candidates[attempt + 1];
                if (next !== undefined && !sawEvent && !ctx.signal.aborted) {
                  await disposeChildAdapter(childAdapter, true);
                }
                if (next !== undefined && (await mayRelaunch())) {
                  attempt += 1;
                  childAdapter = makeChildAdapter(next);
                  activeChildAdapter = childAdapter;
                  chunks = [];
                  completedTools = 0;
                  continue;
                }
                throw attemptErr;
              }
              break;
            }
            if (hookRefusal !== undefined) {
              await childAdapter.settle().catch(() => undefined);
              throw new Error(`Blocked by hook: ${hookRefusal}`);
            }
            let settled: Awaited<ReturnType<AdapterContract['settle']>>;
            try {
              settled = await childAdapter.settle();
            } catch (err) {
              if (ctx.signal.aborted) {
                return stripGenUiBlocksFromSubagentOutput(chunks.join('')).trim() || 'Cancelled.';
              }
              throw err;
            }
            const sanitizedText = stripGenUiBlocksFromSubagentOutput(chunks.join('')).trim();
            const text = sanitizedText || 'Completed without text output.';
            if (ctx.signal.aborted) return text;
            const baseOid = ctx.worktreePath ? worktreeBases.get(ctx.worktreePath) : undefined;
            if (settled.outcome !== 'completed') {
              const branchName = ctx.worktreePath
                ? (worktreeBranches.get(ctx.worktreePath) ?? '(unknown branch)')
                : undefined;
              const worktreeNote =
                ctx.worktreePath && baseOid
                  ? `\n\n[worktree] Worker did not complete; its edits were discarded and branch ${branchName} deleted.`
                  : '';
              const detail = sanitizedText || `Subagent did not complete (${settled.outcome}).`;
              throw new Error(`${detail}${worktreeNote}`);
            }
            // End-of-turn hook gate (`onFileMutated` + `onTurnCompleted`) BEFORE any merge-back,
            // so a failed validation never lands the worker's edits in the parent tree. For a
            // worktree the authoritative changed set is the same diff the merge-back applies
            // (full repo-relative paths, shell-written files included).
            if (ctx.worktreePath && baseOid) {
              const changed = await listSubagentWorktreeChanges({
                worktreePath: ctx.worktreePath,
                baseOid,
                distro: bridge.distro,
                runner: gitRunner,
              });
              if (changed) ctx.hooks.setMutations(changed);
            }
            const hookGate = await ctx.hooks.completeTurn();
            if (!hookGate.ok) {
              // Keep the worker's edits: a flaky check must not throw away a finished run.
              const keptNote =
                ctx.worktreePath && baseOid
                  ? ` Edits kept on branch ${worktreeBranches.get(ctx.worktreePath) ?? '(unknown branch)'} at ${ctx.worktreePath}.`
                  : '';
              if (ctx.worktreePath && baseOid) keptWorktrees.add(ctx.worktreePath);
              throw new Error(`Hook check failed: ${hookGate.failures.join('; ')}.${keptNote}`);
            }
            if (!ctx.worktreePath || !baseOid) return text;
            const branchName = worktreeBranches.get(ctx.worktreePath) ?? '(unknown branch)';
            if (!(await ctx.claimsHeld())) {
              keptWorktrees.add(ctx.worktreePath);
              throw new Error(
                `Not applied: its hold on its files could not be confirmed. Edits kept on branch ${branchName} at ${ctx.worktreePath}.`,
              );
            }
            ctx.signal.throwIfAborted();
            const merged = await mergeSubagentWorktree({
              repoPath: bridge.worktreeRoot,
              worktreePath: ctx.worktreePath,
              baseOid,
              claimFilePaths: ctx.claimedFiles,
              distro: bridge.distro,
              runner: gitRunner,
            });
            this.markParentMutatedByMerge(bridge.threadId, bridge.turnId, merged);
            if (merged.status !== 'kept') {
              const applied =
                merged.status === 'applied'
                  ? `Applied ${merged.changedFiles.length} file(s) to the parent worktree: ${merged.changedFiles.slice(0, 8).join(', ')}`
                  : 'No file changes to apply.';
              return `${text}\n\n[worktree] ${applied}`;
            }
            keptWorktrees.add(ctx.worktreePath);
            const why =
              merged.reason === 'outside_claims'
                ? `changed files outside its claims (${(merged.outsideClaims ?? []).slice(0, 5).join(', ')})`
                : merged.reason === 'apply_failed'
                  ? 'the patch did not apply cleanly to the parent worktree'
                  : 'git failed while collecting its changes';
            const files = merged.changedFiles.slice(0, 8).join(', ');
            // The orchestrator bounds the envelope (<=1200 chars / 300 tokens); keep the note whole.
            const note = `[worktree] NOT applied: ${why}. Kept branch ${branchName} at ${ctx.worktreePath}. Changed: ${files || '(none)'}${merged.changedFiles.length > 8 ? ', ...' : ''}.`;
            const room = Math.max(0, 600 - note.length);
            const head = text.length > room ? `${text.slice(0, Math.max(0, room - 3))}...` : text;
            return `${head}\n\n${note}`;
          } finally {
            ctx.signal.removeEventListener('abort', onAbort);
            activeChildAdapter = undefined;
            await disposeChildAdapter(childAdapter, false);
          }
        },
      });
      return {
        ok: execResult.state.status === 'completed',
        runId: execResult.state.runId,
        status:
          execResult.state.status === 'completed'
            ? 'completed'
            : execResult.state.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
        summary: execResult.state.returnEnvelope ?? '',
        returnTokens: execResult.returnTokens,
      };
    } catch (err) {
      if (err instanceof SubagentOrchestratorError) {
        return { ok: false, status: 'refused', errorCode: err.code, summary: err.message };
      }
      if (err instanceof SubagentFileClaimConflictError || err instanceof SubagentClaimPathError) {
        return { ok: false, status: 'refused', errorCode: err.code, summary: err.message };
      }
      if (err instanceof ParallelWorktreeError) {
        return { ok: false, status: 'refused', errorCode: err.code, summary: err.message };
      }
      return {
        ok: false,
        status: 'failed',
        errorCode: 'worker_failed',
        summary: err instanceof Error ? err.message : 'Subagent execution failed.',
      };
    } finally {
      if (releaseWriteHold && survivingWriters.length > 0) {
        // A surviving terminal may still write to the root: keep the hold until it exits.
        const release = releaseWriteHold;
        void Promise.all(survivingWriters).then(release, release);
      } else {
        releaseWriteHold?.();
      }
    }
  }

  private async compileSubagentStaticInstructions(
    worktreeRoot: string,
    harnessId: string,
    activeSkillPaths?: readonly string[],
  ): Promise<string> {
    const sections: string[] = [];
    if (this.resolveContextRules) {
      const resolved = await this.resolveContextRules({ worktreeRoot, harnessId }).catch(() => ({
        rules: [] as readonly string[],
        activeSkills: [] as readonly string[],
      }));
      sections.push(...resolved.rules, ...resolved.activeSkills);
    } else {
      const agents = await boundedWorkspaceText(worktreeRoot, 'AGENTS.md', 16_384);
      if (agents) sections.push(agents);
      for (const rel of activeSkillPaths ?? []) {
        const skill = await boundedWorkspaceText(worktreeRoot, rel, 16_384);
        if (skill) sections.push(skill);
      }
    }
    return sections.join('\n\n');
  }

  async preflightSwitch(input: {
    readonly threadId: string;
    readonly targetRoute: 'fake' | 'openrouter' | 'acp';
    readonly targetHarnessId: string | null;
    readonly targetModelId?: string;
    readonly targetProviderId?: string;
    readonly replayMode?: SwitchReplayMode;
  }): Promise<SwitchPreflight> {
    const [allRows, settings, binding, latestCheckpoint, pins] = await Promise.all([
      this.readAllThreadRows(input.threadId),
      this.chatRoot({ threadId: input.threadId })
        .then((root) => this.contextSettingsIn(root))
        .catch(() => DEFAULT_CONTEXT_SETTINGS),
      this.worker
        .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: input.threadId })
        .catch(() => null),
      this.worker
        .contextOp<CompactionCheckpointRecord | null>('getLatestCompactionCheckpoint', {
          threadId: input.threadId,
        })
        .catch(() => null),
      this.worker.contextOp<ContextPin[]>('listContextPins', { threadId: input.threadId }),
    ]);
    const checklistItems = await this.loadLatestChecklist(input.threadId, allRows);
    const source = this.resolveLastSourceIdentity(allRows, {
      route: 'fake',
      harnessId: null,
      modelId: null,
      providerId: null,
    });
    return this.handoffCompiler.preflight({
      threadId: input.threadId,
      rows: allRows,
      checklistItems,
      pins,
      source,
      target: {
        route: input.targetRoute,
        harnessId: input.targetHarnessId,
        modelId: input.targetModelId ?? null,
        providerId: input.targetProviderId ?? null,
      },
      mode: input.replayMode ?? settings.switchReplayMode,
      budgetTokens: settings.switchBudgetTokens,
      worktreeRoot: binding?.rootPath ?? this.defaultWorktreeRoot,
      distro: binding?.distro ?? undefined,
      latestCheckpoint,
      compactionThresholdTokens: settings.compactionThresholdTokens,
    });
  }

  async runManualCompaction(threadId: string): Promise<CompactionOutcome> {
    return this.compactor.compactNow(threadId);
  }

  private async compileTurnPrefix(input: {
    readonly worktreeRoot?: string;
    readonly harnessId: string | null;
    readonly presetInstructions: string;
    readonly activeSkillPaths?: readonly string[];
    readonly bundle: ReturnType<typeof resolveTurnGenUiBundle>;
  }) {
    const worktreeRoot = input.worktreeRoot ?? this.defaultWorktreeRoot;
    const ruleInputs = await this.resolveContextRules?.({
      worktreeRoot,
      harnessId: input.harnessId,
    });
    const [globalRules, harnessRules] = await Promise.all([
      readGlobalRulesText('AGENTS.md', 16 * 1024),
      input.harnessId && /^[\w.-]+$/.test(input.harnessId)
        ? readGlobalRulesText(`harnesses/${input.harnessId}/AGENTS.md`, 16 * 1024)
        : '',
    ]);
    // Without the list the turn still works, so a folder that can't be read never stops it.
    const agentSkills = await this.agentSkills?.(worktreeRoot ?? null, input.harnessId).catch(
      () => '',
    );
    const [workspaceRules, skills] = worktreeRoot
      ? await Promise.all([
          boundedWorkspaceText(worktreeRoot, 'AGENTS.md', 64 * 1024),
          Promise.all(
            [...new Set(input.activeSkillPaths ?? [])]
              .filter(
                (path) => !isAbsolute(path) && basename(path.replaceAll('\\', '/')) === 'SKILL.md',
              )
              .map((path) => boundedWorkspaceText(worktreeRoot, path, 8 * 1024)),
          ),
        ])
      : (['', []] as const);
    return this.handoffCompiler.compileStaticPrefix(
      [
        workspaceRules,
        globalRules,
        harnessRules,
        input.presetInstructions,
        ...(ruleInputs?.rules ?? []),
      ],
      [...skills, ...(ruleInputs?.activeSkills ?? []), ...(agentSkills ? [agentSkills] : [])],
      input.bundle,
    );
  }

  private async compileTargetPrefix(
    target: RouteEndpointIdentity,
    worktreeRoot: string | undefined,
    presetId: PresetId,
    activeSkillPaths?: readonly string[],
    renderMode?: UiRenderMode | null,
    uiTier?: UiCapabilityTier,
    distro?: string,
    wslEngine?: string | null,
  ) {
    // Same ACP tier routing as the turn launch, so the target prefix matches the real turn's.
    const manifest =
      target.route === 'acp' && target.harnessId
        ? this.registry.getManifest(target.harnessId)
        : undefined;
    return this.compileTurnPrefix({
      worktreeRoot,
      harnessId: target.harnessId,
      activeSkillPaths,
      presetInstructions: (await this.agentById(presetId)).instructions,
      bundle: resolveTurnGenUiRouting({
        // Targets are ACP or fake only; 'openrouter' is refused before a prefix is compiled.
        providerId: target.providerId ?? target.route,
        modelId: target.modelId ?? modelForRoute(target.route, target.harnessId),
        renderMode: renderMode ?? 'auto',
        route: target.route,
        ...(uiTier !== undefined ? { uiTier } : {}),
        harnessMcpTools: manifest ? harnessSupportsMcpTools(manifest) : false,
        harnessBlockingMcpTools: manifest ? harnessAllowsBlockingMcpTools(manifest) : false,
        bridgeAvailable: isTurnBridgeAvailable({
          pipeName: this.subagentBridgePipeName,
          distro,
          wslEngine,
        }),
      }).bundle,
    });
  }

  /**
   * Appends a thread-scoped `diff.hunk_reverted` event on the thread's latest turn so the next
   * semantic snapshot's Do Not Retry list includes the reverted hunk (R4, D9). No-op when the
   * thread has no turns yet.
   * @invariants Appends only when `getLatestTurnId` returns a non-null turn id; uses a fresh UUID `eventId` and `idempotencyKey`.
   * @consumers WorkspaceService (`onHunkReverted` wired in `main.ts`), Inspector hunk reverts, future inline-diff and implement-worker reverts.
   */
  async recordHunkReverted(input: {
    readonly threadId: string;
    readonly filePath: string;
    readonly header?: string;
  }): Promise<void> {
    const turnId = await this.worker.threadOp<string | null>('getLatestTurnId', {
      principalId: this.principalId,
      threadId: input.threadId,
    });
    if (!turnId) return;
    const id = randomUUID();
    await this.worker.acpOp('appendAcpEvent', {
      principalId: this.principalId,
      threadId: input.threadId,
      turnId,
      presetId: 'builder',
      kind: 'diff.hunk_reverted',
      eventId: id,
      idempotencyKey: id,
      payload: {
        filePath: input.filePath,
        ...(input.header ? { header: input.header } : {}),
      },
    });
  }

  private appendContextHandoff(...args: ContextHandoffArgs): Promise<void> {
    return appendContextHandoffEvent(this.worker, this.principalId, ...args);
  }

  private resolveLastSourceIdentity(
    allRows: readonly HandoffSourceRow[],
    fallback: RouteEndpointIdentity,
  ): RouteEndpointIdentity {
    let route = fallback.route;
    let harnessId = fallback.harnessId;
    let modelId = fallback.modelId ?? null;
    let providerId = fallback.providerId ?? null;
    for (const row of allRows) {
      if (row.kind !== 'turn.started') continue;
      try {
        const p = JSON.parse(row.payloadJson) as {
          agent?: {
            route?: string;
            harnessId?: string | null;
            modelId?: string | null;
            providerId?: string | null;
          };
        };
        if (
          p.agent?.route === 'acp' ||
          p.agent?.route === 'openrouter' ||
          p.agent?.route === 'fake'
        ) {
          route = p.agent.route;
          harnessId = typeof p.agent.harnessId === 'string' ? p.agent.harnessId : null;
          modelId = typeof p.agent.modelId === 'string' ? p.agent.modelId : null;
          providerId = typeof p.agent.providerId === 'string' ? p.agent.providerId : null;
        }
      } catch {
        // Ignore malformed historical row metadata.
      }
    }
    return { route, harnessId, modelId, providerId };
  }

  private async loadLatestChecklist(
    threadId: string,
    allRows: readonly HandoffSourceRow[],
  ): Promise<ChecklistItem[]> {
    const lastTurnId = [...allRows]
      .reverse()
      .find((r) => r.kind === 'turn.started' && typeof r.turnId === 'string')?.turnId;
    if (!lastTurnId) return [];
    return this.worker
      .threadOp<ChecklistItem[]>('getChecklist', {
        principalId: this.principalId,
        threadId,
        turnId: lastTurnId,
      })
      .catch(() => []);
  }

  /**
   * Reads the vendor subscriptions that may not run on their own harness: switched off, or taken
   * away from that harness by the user.
   * Fails closed: an unreadable provider list throws `harness_unavailable`, because a failed read
   * is not evidence that the subscription is enabled.
   */
  private async readDisabledSubscriptions(): Promise<ReadonlySet<string>> {
    let providers: ProviderRecord[];
    try {
      providers = await this.worker.providerOp<ProviderRecord[]>('listProviders');
    } catch {
      throw new DurableChatError('harness_unavailable');
    }
    return new Set(
      providers
        .filter((p) => {
          if (!p.enabled) return true;
          const own = ownHarnessForSubscription(p.providerId);
          return own !== null && !providerBindingsOf(p).includes(own);
        })
        .map((p) => p.providerId),
    );
  }

  /**
   * Gate for a plan running in a partner harness. False when the pair is not an allowlisted partner
   * (the caller then takes the endpoint path, which refuses subscriptions). Throws
   * `harness_unavailable` unless the plan is enabled, given to this harness and signed in there, and
   * `not_found` for a model outside the plan. An undefined `modelId` skips only the model check. In a WSL project
   * the sign-in of that distro's own harness counts.
   */
  private async resolvePlanPartner(
    harnessId: string | null | undefined,
    providerId: string | null | undefined,
    modelId: string | null | undefined,
    distro?: string | null,
  ): Promise<boolean> {
    const partner = planPartner(providerId, harnessId);
    if (!partner || !providerId) return false;
    await this.registry.checked();
    let providers: ProviderRecord[];
    try {
      providers = await this.worker.providerOp<ProviderRecord[]>('listProviders');
    } catch {
      throw new DurableChatError('harness_unavailable');
    }
    const plan = providers.find((p) => p.providerId === providerId);
    if (
      !plan?.enabled ||
      plan.accessMode !== 'subscription' ||
      !providerBindingsOf(plan).includes(partner.harnessId)
    ) {
      throw new DurableChatError('harness_unavailable');
    }
    if (modelId !== undefined && !(modelId && isPlanPartnerModel(partner.signIn, modelId))) {
      throw new DurableChatError('not_found');
    }
    const signedIn = await Promise.resolve(
      distro ? this.wslHarnesses?.plans(distro) : this.planAccess,
    )
      .then((plans) => plans?.isSignedIn(providerId, partner.harnessId))
      .catch(() => false);
    if (signedIn !== true) throw new DurableChatError('harness_unavailable');
    return true;
  }

  /** Re-check under the admission hold for a launch on a CLI login (own harness or partner plan). */
  private async assertOfficialLaunchAllowed(
    harnessId: string,
    controls: Pick<TurnControls, 'providerId' | 'modelId'>,
    distro: string | undefined,
  ): Promise<void> {
    if (await this.resolvePlanPartner(harnessId, controls.providerId, controls.modelId, distro)) {
      return;
    }
    await this.assertSubscriptionHarnessEnabled(harnessId);
  }

  /**
   * True when launching `harnessId` without an API endpoint would consume a vendor subscription
   * that is saved as disabled. Dual-auth providers (OpenCode Go) keep native CLI turns.
   */
  private static isSubscriptionHarnessDisabled(
    harnessId: string,
    disabled: ReadonlySet<string>,
  ): boolean {
    const subProviderId = subscriptionProviderForHarness(harnessId);
    return (
      subProviderId !== null && !isDualAuthProvider(subProviderId) && disabled.has(subProviderId)
    );
  }

  /**
   * Refuses (`plan_disabled`) a launch of `harnessId` on its own CLI login (no API endpoint)
   * when its vendor subscription is disabled. Turn admission, the launch hold, `harness.switch` and
   * subagent child launches all call this; the provider list is read only for subscription harnesses.
   */
  private async assertSubscriptionHarnessEnabled(harnessId: string): Promise<void> {
    if (subscriptionProviderForHarness(harnessId) === null) return;
    const disabled = await this.readDisabledSubscriptions();
    if (DurableChatService.isSubscriptionHarnessDisabled(harnessId, disabled)) {
      throw new DurableChatError('plan_disabled');
    }
  }

  private async prepareTurnLaunch(input: {
    readonly threadId: string;
    readonly presetId: PresetId;
    readonly route: Route;
    readonly harnessId: string | null;
    readonly providerId: string | null;
    readonly modelId?: string | null;
    readonly permission: PermissionLevel | null;
    readonly activeSkillPaths?: readonly string[];
    readonly renderMode?: UiRenderMode | null;
  }): Promise<{
    readonly launch?: LaunchResolution;
    readonly endpoint?: ProviderRecord;
    readonly worktreeRoot?: string;
    readonly distro?: string;
    readonly grants?: readonly string[];
    readonly pendingHandoff: StoredHandoffPacket | null;
    readonly contextCheckpoint: CompactionCheckpointRecord | null;
    readonly mcpServers?: readonly AcpMcpServerEntry[];
    readonly subagentGate?: { readonly enabled: boolean; readonly maxParallel: number };
    readonly browserTools?: readonly BrowserBridgeToolName[];
    /** The settings in effect for the chat's project, and its environment variables. */
    readonly project?: ProjectLaunch;
    readonly agent: Agent;
  }> {
    const { threadId, presetId, route, harnessId, providerId } = input;
    const agent = await this.agentById(presetId);
    if (
      this.switchingThreads.has(threadId) ||
      this.activeTurns.has(threadId) ||
      this.rewindingThreads.has(threadId)
    ) {
      throw new DurableChatError('thread_busy');
    }
    if (route === 'openrouter') {
      throw new DurableChatError('harness_unavailable');
    }
    const binding = await this.worker.acpOp<WorktreeBinding | null>('getThreadWorktree', {
      threadId,
    });
    const planLaunch =
      route === 'acp'
        ? await this.resolvePlanPartner(
            harnessId,
            providerId,
            input.modelId ?? null,
            binding?.distro,
          )
        : false;
    const [endpoint, contextCheckpoint] = await Promise.all([
      planLaunch ? undefined : this.resolveEndpoint(route, harnessId, providerId),
      this.worker.contextOp<CompactionCheckpointRecord | null>('getLatestCompactionCheckpoint', {
        threadId,
      }),
    ]);
    if (endpoint && !this.keyStore.has(endpoint.providerId) && !isLocalEndpoint(endpoint.baseUrl)) {
      throw new DurableChatError('key_required');
    }

    let launch: LaunchResolution | undefined;
    const worktreeRoot = binding?.rootPath;
    const effectiveRoot = worktreeRoot ?? this.defaultWorktreeRoot;
    // Early refusal only; `admitTurnLaunch` re-checks atomically before the turn is persisted.
    if (
      this.isRewindBlocking(
        threadId,
        effectiveRoot ? DurableChatService.normalizeWorktreeKey(effectiveRoot) : undefined,
      )
    ) {
      throw new DurableChatError('thread_busy');
    }
    const distro = binding?.distro ?? undefined;
    let grants: readonly string[] | undefined;
    let mcpServers: readonly AcpMcpServerEntry[] | undefined;
    if (route === 'acp') {
      await this.ensureRegistryHydrated();
      if (!harnessId) {
        throw new DurableChatError('harness_unavailable');
      }
      try {
        launch = await this.resolveLaunch(harnessId, endpoint, distro);
      } catch (err) {
        if (err instanceof AcpUnavailableError) {
          throw new DurableChatError('harness_unavailable');
        }
        throw err;
      }
      if (planLaunch) launch = withPlanModelOption(launch);
      if (agent.readOnly && !launch.manifest.capabilities.enforceableReadOnly) {
        throw new DurableChatError('read_only_unenforceable');
      }
      if (!mayRunUnasked(launch, approvalModeForPermission(input.permission, this.approvalMode))) {
        throw new DurableChatError('approvals_unsupported');
      }
      if (endpoint && !acceptsProvider(endpointReach(launch.manifest.customEndpoint), endpoint)) {
        throw new DurableChatError('harness_unavailable');
      }
      if (!endpoint && !planLaunch) {
        await this.assertSubscriptionHarnessEnabled(harnessId);
      }
      grants = await this.worker.acpOp<string[]>('listThreadToolGrants', {
        profile: this.profileId,
        threadId,
        principal: this.principalId,
      });
    }

    let pendingHandoff: StoredHandoffPacket | null = null;
    if (route === 'acp') {
      const pending = await this.worker.acpOp<StoredHandoffPacket | null>(
        'getLatestPendingHandoff',
        { threadId },
      );
      const pendingProvider = pending
        ? hydrateStoredHandoffPacket(pending.packetJson).targetProviderId
        : undefined;
      if (
        pending &&
        pending.targetRoute === route &&
        pending.targetHarnessId === harnessId &&
        (pendingProvider === undefined || (pendingProvider ?? null) === (providerId ?? null))
      ) {
        pendingHandoff = pending;
      }
      if (!pendingHandoff) {
        const latestTurnId = await this.worker.threadOp<string | null>('getLatestTurnId', {
          principalId: this.principalId,
          threadId,
        });
        if (latestTurnId) {
          const source = await this.worker.threadOp<RouteEndpointIdentity>('getTurnPromptMeta', {
            principalId: this.principalId,
            threadId,
            turnId: latestTurnId,
          });
          const target: RouteEndpointIdentity = {
            route,
            harnessId,
            providerId,
            modelId: input.modelId,
          };
          if (classifyTransition(source, target) === 'cross_provider') {
            const [rows, pins, settings] = await Promise.all([
              this.readAllThreadRows(threadId),
              this.worker.contextOp<ContextPin[]>('listContextPins', { threadId }),
              this.contextSettingsIn(worktreeRoot),
            ]);
            const sourceSessionId = this.getLastAcpSession(threadId, source);
            const warmTargetSession = this.resolveWarmTargetSession(threadId, target);
            const compiled = await this.handoffCompiler.compile({
              packetId: `pkt-${randomUUID()}`,
              threadId,
              rows,
              pins,
              source,
              target,
              mode: settings.switchReplayMode,
              budgetTokens: settings.switchBudgetTokens,
              checklistItems: await this.loadLatestChecklist(threadId, rows),
              worktreeRoot: worktreeRoot ?? this.defaultWorktreeRoot,
              distro,
              ...(this.handoffGitExec ? { gitExec: this.handoffGitExec } : {}),
              latestCheckpoint: contextCheckpoint,
              ...(sourceSessionId ? { sourceSessionId } : {}),
              warmTargetSession,
              staticPrefix: await this.compileTargetPrefix(
                target,
                worktreeRoot,
                presetId,
                input.activeSkillPaths,
                input.renderMode,
                endpoint?.models.find((model) => model.modelId === input.modelId)?.uiTier,
                distro,
                launch?.wsl?.engine,
              ),
            });
            if (compiled.packet) {
              if (compiled.snapshot) {
                await this.worker.contextOp('saveSemanticSnapshot', compiled.snapshot);
              }
              pendingHandoff = await this.worker.acpOp<StoredHandoffPacket>(
                'saveHandoffPacket',
                compiled.packet,
              );
              if (compiled.tokens) {
                await this.appendContextHandoff(
                  latestTurnId,
                  {
                    id: compiled.packet.packetId,
                    threadId,
                    fromHarness: source.harnessId,
                    fromModel: source.modelId ?? null,
                    toHarness: harnessId,
                    toModel: input.modelId ?? null,
                    strategy: compiled.strategy,
                    snapshotTokens: compiled.snapshot?.totalTokens ?? compiled.estimatedTokens,
                    savedTokensEstimate: compiled.tokensSaved,
                    createdAt: Date.now(),
                  },
                  compiled.tokens,
                  compiled.overflowTokens,
                );
              }
            }
          }
        }
      }
    }
    // A harness that takes no session MCP servers may refuse the whole session over one.
    const takesMcp = !launch || harnessSupportsMcpTools(launch.manifest);
    if (route === 'acp' && takesMcp) {
      const mcpState = await this.worker
        .extensibilityOp<{ readonly mcpServers: readonly McpServerRecord[] }>('listAll')
        .catch(() => ({ mcpServers: [] as readonly McpServerRecord[] }));
      mcpServers = gateMcpServersForTurn({
        servers: mcpState.mcpServers,
        transitionKind: pendingHandoff ? 'cross_provider' : 'same_provider',
        presetId,
      }).acpMcpServers;
    }
    // Per-turn subagent gate (persisted `enableSubagents` or dev override); only read when the bridge could
    // be offered at all (ACP, pipe present, reachable from where the harness runs).
    const bridgeAvailable = isTurnBridgeAvailable({
      pipeName: this.subagentBridgePipeName,
      distro,
      wslEngine: launch?.wsl?.engine,
    });
    // Usagii's tools reach a harness as this program, which not every WSL distro can start.
    const toolsReachable = takesMcp && (!distro || Boolean(launch?.wsl?.engine));
    const subagentGate =
      route === 'acp' && bridgeAvailable && takesMcp
        ? await this.resolveSubagentGate('exposure', worktreeRoot)
        : undefined;
    const browserTools = subagentGate ? await this.availableBrowserTools() : [];
    const allowedGate =
      subagentGate && !agent.subagents ? { ...subagentGate, enabled: false } : subagentGate;
    const projectRoot = worktreeRoot ?? this.defaultWorktreeRoot;
    const project: ProjectLaunch | undefined =
      route === 'acp'
        ? {
            settings: await this.contextSettingsIn(projectRoot).catch(
              () => DEFAULT_CONTEXT_SETTINGS,
            ),
            env: await this.projectEnv(projectRoot),
            // Servers never keep a chat from starting.
            mcp: toolsReachable
              ? ((await this.mcp?.serversFor(projectRoot ?? null).catch(() => [])) ?? [])
              : [],
            computer:
              toolsReachable &&
              ((await this.computerUse?.isOn(projectRoot ?? null).catch(() => false)) ?? false),
            appSettings:
              toolsReachable && ((await this.settingsTools?.isOn().catch(() => false)) ?? false),
          }
        : undefined;

    return {
      launch,
      endpoint,
      worktreeRoot,
      distro,
      grants,
      pendingHandoff,
      mcpServers,
      contextCheckpoint,
      ...(project ? { project } : {}),
      agent,
      ...(allowedGate ? { subagentGate: allowedGate, browserTools } : {}),
    };
  }

  /**
   * Resolves the custom endpoint a turn targets (D7). The endpoint must exist, be enabled and be
   * bound to exactly this route/harness; anything else is `not_found` so a stale picker entry
   * can never launch against a different target. The historical 'openrouter' route never reaches
   * here: `prepareTurnLaunch` refuses it with `harness_unavailable` first.
   */
  private async resolveEndpoint(
    route: Route,
    harnessId: string | null,
    providerId: string | null,
  ): Promise<ProviderRecord | undefined> {
    if (!providerId) return undefined;
    if (route !== 'acp') throw new DurableChatError('not_found');
    const providers = await this.worker.providerOp<ProviderRecord[]>('listProviders');
    const found = providers.find((p) => p.providerId === providerId);
    const isUsableBuiltin =
      found?.kind === 'builtin' &&
      found.available &&
      (found.accessMode === 'api_key' || found.accessMode === 'local');
    if (!found?.enabled || (found.kind !== 'custom' && !isUsableBuiltin)) {
      throw new DurableChatError('not_found');
    }
    const bound = harnessId;
    if (!bound || !providerBindingsOf(found).includes(bound)) {
      throw new DurableChatError('not_found');
    }
    return found;
  }

  /** Resolves once the installed harnesses are checked and the user's own ones are known. */
  private ensureRegistryHydrated(): Promise<void> {
    this.registryHydrated ??= this.hydrateRegistry();
    return this.registryHydrated;
  }

  private async hydrateRegistry(): Promise<void> {
    await this.registry.checked();
    await loadCustomHarnesses(this.registry, this.worker);
  }

  /** How to start a harness for a chat: in a WSL project that distro's own copy, else the Windows one. */
  private async resolveLaunch(
    harnessId: string,
    endpoint: ProviderRecord | undefined,
    distro: string | null | undefined,
  ): Promise<LaunchResolution> {
    return distro && this.wslHarnesses
      ? this.wslHarnesses.launch(distro, harnessId, endpoint)
      : this.registry.resolveLaunchable(harnessId, undefined, endpoint);
  }

  private toHarnessSummaries(): HarnessSummary[] {
    return this.registry.list().map((m) => ({
      harnessId: m.harnessId,
      displayName: m.displayName,
      availability: m.certification.state,
      ...(this.registry.isEndpointOnly(m.harnessId) ? { endpointOnly: true as const } : {}),
      blocker: m.certification.blocker,
      verifiedVersion: m.certification.verifiedVersion,
      enforceableReadOnly: m.capabilities.enforceableReadOnly,
      isCustom: m.harnessId.startsWith('custom:'),
      supportsModel: m.cliArgs?.model !== undefined || m.sessionConfig?.model !== undefined,
      supportsEffort: m.cliArgs?.effort !== undefined || m.sessionConfig?.effort !== undefined,
      customEndpointStyles: [...endpointReach(m.customEndpoint).styles],
      customEndpointProviders: [...endpointReach(m.customEndpoint).providers],
      ...(m.models ? { models: [...m.models] } : {}),
      ...(this.wslHarnesses ? { wsl: this.wslHarnesses.status(m.harnessId) } : {}),
    }));
  }

  private async readAllThreadRows(
    threadId: string,
  ): Promise<Array<HandoffSourceRow & { readonly turnId: string | null }>> {
    const out: Array<HandoffSourceRow & { readonly turnId: string | null }> = [];
    let afterSeq: string | null = null;
    for (;;) {
      const page: ReturnType<ThreadOpsStore['openThreadFull']> = await this.worker.threadOp<
        ReturnType<ThreadOpsStore['openThreadFull']>
      >('openThreadFull', {
        principalId: this.principalId,
        threadId,
        afterSeq,
        limit: 16,
      });
      for (const r of page.rows) {
        if (r.kind && r.payloadJson && r.presetId) {
          out.push({
            seq: r.seq,
            turnId: r.turnId,
            kind: r.kind,
            presetId: r.presetId,
            payloadJson: r.payloadJson,
            ...(r.tokenCount !== undefined ? { tokenCount: r.tokenCount } : {}),
            ...(r.isPinned !== undefined ? { isPinned: r.isPinned } : {}),
            ...(r.pinKind !== undefined ? { pinKind: r.pinKind } : {}),
          });
        }
      }
      if (!page.nextAfterSeq) break;
      afterSeq = page.nextAfterSeq;
    }
    return out;
  }

  private async readTurnParts(threadId: string, turnId: string): Promise<HydratedMessagePart[]> {
    return this.worker.threadOp<HydratedMessagePart[]>('getMessageParts', {
      principalId: this.principalId,
      threadId,
      turnId,
      afterOrdinal: 0,
      profile: this.profileId,
    });
  }

  /** The pictures of a turn's message. A missing one fails the turn instead of being left out silently. */
  private async loadTurnImages(input: {
    readonly threadId: string;
    readonly turnId: string;
  }): Promise<TurnImage[]> {
    const parts = await this.readTurnParts(input.threadId, input.turnId);
    return parts.flatMap((part) => {
      if (part.kind !== 'image' || !part.digest) return [];
      const blob = this.blobStore.get(part.digest);
      return [
        {
          mediaType: blob.mediaType,
          dataBase64: blob.contentBase64,
          label: part.label ?? 'image',
        },
      ];
    });
  }

  private async persistInitialTurnState(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly parts?: readonly MessagePartDescriptor[];
  }): Promise<void> {
    if (input.parts && input.parts.length > 0) {
      await this.worker.threadOp('saveMessageParts', {
        principalId: this.principalId,
        threadId: input.threadId,
        turnId: input.turnId,
        parts: input.parts,
        profile: this.profileId,
      });
    }
    const snap = await this.worker.turn<{ rows: readonly unknown[]; nextAfterSeq: string | null }>(
      'openThread',
      {
        principalId: this.principalId,
        threadId: input.threadId,
        afterSeq: null,
        limit: 1,
      },
    );
    let title = input.prompt.slice(0, 80);
    const first = snap.rows[0] as { payload?: { title?: string } } | undefined;
    if (first?.payload?.title) {
      title = first.payload.title;
    }
    await this.worker.threadOp('upsertSearchDoc', {
      sourceId: `u:${input.turnId.slice(0, 36)}`,
      kind: 'turn',
      threadId: input.threadId,
      title,
      body: input.prompt,
    });
  }

  private async recordApprovalRequested(
    turn: { readonly threadId: string; readonly turnId: string; readonly presetId: PresetId },
    record: Omit<PendingApprovalRecord, 'threadId' | 'turnId'>,
  ): Promise<void> {
    const idKey = `aprq:${record.requestId.slice(0, 48)}`;
    await this.worker.acpOp('appendAcpEvent', {
      principalId: this.principalId,
      threadId: turn.threadId,
      turnId: turn.turnId,
      presetId: turn.presetId,
      kind: 'approval.requested',
      eventId: `ev-${idKey}`,
      idempotencyKey: idKey,
      payload: {
        requestId: record.requestId,
        sessionId: record.sessionId,
        toolCallId: record.toolCallId,
        toolKey: record.toolKey,
        title: record.title,
        toolKind: record.toolKind,
      },
    });
  }

  private async recordApprovalResolved(
    turn: { readonly threadId: string; readonly turnId: string; readonly presetId: PresetId },
    resolved: {
      readonly requestId: string;
      readonly decision: ApprovalDecision;
      readonly reason: string;
    },
  ): Promise<void> {
    const idKey = `aprs:${resolved.requestId.slice(0, 48)}`;
    await this.worker.acpOp('appendAcpEvent', {
      principalId: this.principalId,
      threadId: turn.threadId,
      turnId: turn.turnId,
      presetId: turn.presetId,
      kind: 'approval.resolved',
      eventId: `ev-${idKey}`,
      idempotencyKey: idKey,
      payload: {
        requestId: resolved.requestId,
        decision: resolved.decision,
        reason: resolved.reason,
      },
    });
  }

  /** Lets the chat's permissions, or the user, decide on one call of an MCP tool. */
  private async askForMcpCall(
    turn: { readonly threadId: string; readonly turnId: string; readonly presetId: PresetId },
    approvals: ApprovalPolicyEngine,
    call: McpAsk,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return false;
    const requestId = `apr-mcp-${randomUUID()}`;
    const cancel = () => approvals.cancelRequest(requestId, 'stop');
    signal.addEventListener('abort', cancel, { once: true });
    let shown: Promise<void> | undefined;
    try {
      const { decision, reason } = await approvals.requestApproval(
        {
          requestId,
          threadId: turn.threadId,
          turnId: turn.turnId,
          sessionId: 'mcp',
          toolCallId: requestId,
          toolKey: call.toolKey,
          title: toolTitle(call.title),
          toolKind: 'other',
          permissionCall: { toolName: call.toolKey, argument: null },
          ...(call.force ? { forceAsk: true } : {}),
          ...(call.reads ? { reads: true } : {}),
          ...(call.change ? { change: call.change } : {}),
        },
        {
          onRequested: (record) => {
            shown = this.recordApprovalRequested(turn, record);
          },
        },
      );
      if (shown) {
        await shown;
        await this.recordApprovalResolved(turn, { requestId, decision, reason });
      }
      return decision !== 'reject_once';
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private launchTurnExecution(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly presetId: PresetId;
    readonly route: Route;
    readonly harnessId: string | null;
    readonly committedSeq: string;
    readonly controls?: TurnControls;
    readonly launch?: LaunchResolution;
    readonly endpoint?: ProviderRecord;
    readonly worktreeRoot?: string;
    readonly distro?: string;
    readonly grants?: readonly string[];
    readonly pendingHandoff?: StoredHandoffPacket | null;
    readonly contextCheckpoint?: CompactionCheckpointRecord | null;
    readonly activeSkillPaths?: readonly string[];
    readonly mcpServers?: readonly AcpMcpServerEntry[];
    /** Resolved per turn by `prepareTurnLaunch`; absent/`enabled: false` => no spawn bridge. */
    readonly subagentGate?: { readonly enabled: boolean; readonly maxParallel: number };
    readonly browserTools?: readonly BrowserBridgeToolName[];
    /** The settings in effect for the chat's project, and its environment variables. */
    readonly project?: ProjectLaunch;
    readonly agent: Agent;
    /**
     * `Stop` Auto-Verify context: the 1-based verification attempt this turn will run (1 = user
     * turn, `n + 1` = self-heal turn `n`) and the original `thread.send` payload a self-heal turn
     * reuses. Absent (retries, subagents) → the gate still runs at attempt 1 but cannot self-heal.
     */
    readonly autoVerify?: {
      readonly attempt: number;
      readonly sendPayload: Extract<
        DurableInboundMessage,
        { readonly type: 'thread.send' }
      >['payload'];
    };
    /** Canonical worktree key pinned at `admitTurnLaunch`; re-verified before launching the adapter. */
    readonly pinnedWorktreeRootKey?: string;
    /** Freshly resolved canonical worktree key at launch time (async WSL-aware). */
    readonly resolvedWorktreeRootKey?: string;
    /** Lowercase WSL distro name when realpath resolution failed for this turn's root. */
    readonly unresolvedWslDistro?: string;
  }): void {
    const turnRoot = input.worktreeRoot ?? this.defaultWorktreeRoot;
    const worktreeRootKey =
      input.resolvedWorktreeRootKey ??
      (turnRoot ? DurableChatService.normalizeWorktreeKey(turnRoot) : undefined);
    // If a junction moved between admission and registration so the resolved root identity changed,
    // refuse before starting the adapter: the new root was never admitted against live OR durable
    // rewind reservations.
    if (
      input.pinnedWorktreeRootKey !== undefined &&
      worktreeRootKey !== input.pinnedWorktreeRootKey
    ) {
      throw new DurableChatError('thread_busy');
    }
    let approvals: ApprovalPolicyEngine | undefined;
    let adapter: AdapterContract;
    let acpSessionKey: string | null = null;
    /** Turn number shown in attachment receipts; loaded only for prompts with attachments. */
    let turnOrdinal: number | null = null;
    let subagentBridgeToken: string | null = null;
    let effectiveMcpServers: readonly AcpMcpServerEntry[] | undefined = input.mcpServers;
    const toolTurns: McpTurn[] = [];
    const { agent } = input;
    // A read-only agent holds whatever the chat's own permissions are.
    const controls: TurnControls | undefined = agent.readOnly
      ? { modelId: null, effort: null, ...input.controls, permission: 'read_only' }
      : input.controls;
    const agentPolicy = toolPolicyLookup(agent.toolPolicies);
    const endpoint = input.endpoint;
    /** Turn-scoped abort: stop/switch/shutdown and turn end cancel GenUI MCP calls and cards. */
    const turnAbort = new AbortController();
    /** Bound to the turn's `ui_spec_patch` pipeline once it exists (see `enqueueGenUiPatch`). */
    const genUiSink: GenUiTurnSink = {};
    /** `Stop` Auto-Verify mutation tracking; set before `active` exists, copied onto it. */
    const mutation = { didMutate: false };
    const markMutated = (): void => {
      mutation.didMutate = true;
      const current = this.activeTurns.get(input.threadId);
      if (current?.turnId === input.turnId) current.didMutateFiles = true;
    };
    const mutatingToolCalls = new Set<string>();
    /** First file this turn wrote: a local signal for refining a low-confidence title. */
    let firstEditedPath: string | null = null;
    /** Per-tool-call mock preview metadata retained across partial `tool_call_update` events. */
    const mockToolCalls = new Map<string, { toolKind: string; paths?: readonly string[] }>();
    /** Tool calls that already completed this turn; late updates must not re-populate `mockToolCalls`. */
    const completedMockToolCalls = new Set<string>();

    // GenUI tier routing is resolved before the adapter is built: on ACP a `guided-tools` turn only
    // keeps its semantic tools when they can be delivered through the `usagii-subagents` MCP bridge.
    const resolvedModelId =
      controls?.modelId ??
      endpoint?.models[0]?.modelId ??
      modelForRoute(input.route, input.harnessId);
    const endpointModel = endpoint?.models.find((m) => m.modelId === resolvedModelId);
    const resolvedProviderId = controls?.providerId ?? endpoint?.providerId ?? input.route;
    const launchManifest = input.route === 'acp' ? input.launch?.manifest : undefined;
    const wslEngine = input.launch?.wsl?.engine;
    const genUiRouting = resolveTurnGenUiRouting({
      providerId: resolvedProviderId,
      modelId: resolvedModelId,
      ...(endpointModel?.uiTier !== undefined ? { uiTier: endpointModel.uiTier } : {}),
      renderMode: controls?.renderMode ?? 'auto',
      route: input.route,
      harnessMcpTools: launchManifest ? harnessSupportsMcpTools(launchManifest) : false,
      harnessBlockingMcpTools: launchManifest
        ? harnessAllowsBlockingMcpTools(launchManifest)
        : false,
      bridgeAvailable: isTurnBridgeAvailable({
        pipeName: this.subagentBridgePipeName,
        distro: input.distro,
        wslEngine,
      }),
    });

    // `prepareTurnLaunch` rejects the historical 'openrouter' route with `harness_unavailable`,
    // so a launch is either a real ACP harness or the deterministic fake adapter.
    if (input.route === 'acp' && input.launch) {
      approvals = new ApprovalPolicyEngine({
        defaultMode: approvalModeForPermission(controls?.permission, this.approvalMode),
        timeoutMs: this.approvalTimeoutMs,
        initialThreadGrants: new Set(input.grants ?? []),
        rules: this.loadTurnPermissionRules(input.worktreeRoot ?? this.defaultWorktreeRoot ?? null),
        toolPolicy: (call) => agentPolicy(subagentPolicyNamesForCall(call)),
        observer: {
          onPending: (record) =>
            this.notifyLifecycle((l) =>
              l.onApprovalPending?.(record.threadId, record.requestId, record.title),
            ),
          onSettled: (record, resolution) =>
            this.notifyLifecycle((l) =>
              l.onApprovalSettled?.(record.threadId, record.requestId, resolution.decision),
            ),
        },
      });
      const root = input.worktreeRoot ?? this.defaultWorktreeRoot ?? tmpdir();
      // Opt-in gate: the `usagii-subagents` bridge is offered when the persisted `enableSubagents`
      // setting is on (or the `USAGII_SUBAGENTS=1` dev override) OR this turn's GenUI routing wants
      // MCP tools, a pipe exists, and the harness can reach it. Neither => no token minted, no
      // MCP entry, no tool schema. The token session is scoped to exactly the listed tools.
      const subagentsEnabled = input.subagentGate?.enabled === true;
      const withBridge = buildTurnMcpServersWithSubagentBridge({
        enabled: subagentsEnabled,
        genUiTools: genUiRouting.bridgeTools,
        sideChatTools: SIDECHAT_BRIDGE_MCP_TOOL_NAMES,
        browserTools: (input.browserTools ?? []).filter(
          (name) => !isParentOnlyBrowserTool(name) || controls?.permission !== 'read_only',
        ),
        pipeName: input.subagentGate && this.subagentBridgePipeName,
        distro: input.distro,
        wslEngine,
        base: input.mcpServers ?? [],
        maxParallel: input.subagentGate?.maxParallel ?? SUBAGENT_MAX_PARALLEL,
        mintToken: () => randomBytes(32).toString('hex'),
      });
      if (withBridge.token !== undefined) {
        subagentBridgeToken = withBridge.token;
        const genUiSet = new Set<string>(GENUI_BRIDGE_MCP_TOOL_NAMES);
        const sideChatSet = new Set<string>(SIDECHAT_BRIDGE_MCP_TOOL_NAMES);
        const genUiTools = (withBridge.tools ?? []).filter((t) => genUiSet.has(t));
        const sideChatTools = (withBridge.tools ?? []).filter((t): t is SideChatBridgeToolName =>
          sideChatSet.has(t),
        );
        const browserTools = (withBridge.tools ?? []).filter(isBrowserBridgeTool);
        this.subagentBridgeSessions.set(subagentBridgeToken, {
          token: subagentBridgeToken,
          threadId: input.threadId,
          turnId: input.turnId,
          parentHarnessId: input.launch.manifest.harnessId,
          permission: controls?.permission ?? null,
          presetId: input.presetId,
          worktreeRoot: root,
          distro: input.distro,
          activeSkillPaths: input.activeSkillPaths,
          approvals,
          subagentsEnabled,
          blockedRoles: agent.blockedRoles,
          ...(genUiTools.length > 0
            ? { genUi: { tools: new Set(genUiTools), signal: turnAbort.signal, sink: genUiSink } }
            : {}),
          ...(sideChatTools.length > 0 ? { sideChatTools: new Set(sideChatTools) } : {}),
          ...(browserTools.length > 0
            ? { browser: { tools: new Set(browserTools), signal: turnAbort.signal } }
            : {}),
        });
        effectiveMcpServers = [...withBridge.servers];
      }
      const turnServers = input.project?.mcp ?? [];
      const policy = approvals;
      const toolTurn: McpTurnInput = {
        root,
        ...(input.distro ? { distro: input.distro } : {}),
        readOnly: policy.isReadOnly,
        ask: (call, signal) => this.askForMcpCall(input, policy, call, signal),
        asks: (toolKey) =>
          policy.evaluateRules({ toolName: toolKey, argument: null, worktreeRoot: root })
            .decision === 'ask',
        refuses: async (toolKey, args) =>
          policy.evaluateRules({ toolName: toolKey, argument: null, worktreeRoot: root })
            .decision === 'deny' ||
          (
            await this.applyToolCallHooks({
              callId: `mcp-${randomUUID()}`,
              name: toolKey,
              arguments: args,
            })
          ).blocked,
      };
      if (this.mcp && turnServers.length > 0)
        toolTurns.push(this.mcp.openTurn(turnServers, toolTurn));
      if (this.computerUse && input.project?.computer)
        toolTurns.push(this.computerUse.openTurn({ ...toolTurn, threadId: input.threadId }));
      if (this.settingsTools && input.project?.appSettings)
        toolTurns.push(this.settingsTools.openTurn(toolTurn));
      const onElicitation: NonNullable<AcpAdapterOptions['onElicitation']> = (request, signal) =>
        this.handleTurnElicitation(
          {
            threadId: input.threadId,
            turnId: input.turnId,
            sink: genUiSink,
            turnSignal: turnAbort.signal,
          },
          request,
          signal,
        );
      let launch = withTurnArgs(input.launch, controls);
      // D4: the endpoint's env/args are built for this launch only; nothing is stored or merged
      // into the allowlist, so the next turn without an endpoint starts clean.
      let endpointEnv: Readonly<Record<string, string>> | undefined;
      if (endpoint) {
        const pointed = applyEndpoint(
          launch,
          endpoint,
          this.keyStore.get(endpoint.providerId),
          controls?.modelId ?? endpoint.models[0]?.modelId ?? null,
          controls?.effort,
          this.endpointFolder,
        );
        // Never start it on its own account instead: the chat would run, and bill, somewhere else.
        if (!pointed) throw new DurableChatError('harness_unavailable');
        endpointEnv = pointed.env;
        launch = pointed.launch;
      }
      const mcpConfig = applyTurnMcpConfigFile({
        launch,
        servers: effectiveMcpServers,
        toolTurns,
        wslEngine,
        ...(this.endpointFolder ? { folder: this.endpointFolder } : {}),
      });
      launch = mcpConfig.launch;
      effectiveMcpServers = mcpConfig.mcpServers;
      const onFileTouch = (filePath: string): void => {
        void this.astLedger.recordFileTouch({
          threadId: input.threadId,
          filePath,
          worktreeRoot: root,
        });
      };
      // `/rewind`: capture first-touch pre-edit bytes for every brokered write of this turn. Only
      // for a real worktree (never the tmpdir fallback). A capture failure must not block the edit.
      const rewindRoot = input.worktreeRoot ?? this.defaultWorktreeRoot;
      const checkpointHooks = rewindRoot
        ? this.buildCheckpointHooks({
            threadId: input.threadId,
            turnId: input.turnId,
            worktreeRoot: rewindRoot,
            ...(input.distro ? { distro: input.distro } : {}),
          })
        : undefined;
      const onBeforeWrite = checkpointHooks
        ? async (safePath: string): Promise<WritePreparation> => {
            firstEditedPath ??= safePath;
            const prep = await checkpointHooks.onBeforeWrite(safePath);
            return {
              commit: () => {
                markMutated();
                prep?.commit?.();
              },
              cancel: () => prep?.cancel?.(),
            };
          }
        : (): void => markMutated();
      const onBeforeTerminal = checkpointHooks
        ? async (commandLine: string): Promise<WritePreparation | undefined> => {
            const prep = await checkpointHooks.onBeforeTerminal(commandLine);
            if (!prep) return undefined;
            return {
              commit: () => {
                markMutated();
                prep.commit?.();
              },
              cancel: () => prep.cancel?.(),
            };
          }
        : undefined;
      // Native permissions: ensure (no release) before approval returns, release or discard after.
      const permissionHooks = checkpointHooks
        ? {
            onBeforeApprovedPermission: checkpointHooks.onBeforeApprovedPermission,
            onApprovedPermissionReleased: checkpointHooks.onApprovedPermissionReleased,
            onApprovedPermissionCancelled: checkpointHooks.onApprovedPermissionCancelled,
          }
        : {};
      const interceptToolCall: NonNullable<AcpAdapterOptions['interceptToolCall']> = async (
        call,
      ) => {
        const { blocked } = await this.applyToolCallHooks(call);
        return { blocked };
      };
      // Runs once the receiving session is known. The journaled prompt keeps the full attachments.
      const preparePrompt: NonNullable<AcpAdapterOptions['preparePrompt']> = (request) => {
        this.readHashTracker.bindContext(input.threadId, request.sessionId, request.resumed);
        if (turnOrdinal === null) return { prompt: request.prompt };
        const deduped = dedupeAttachedFiles({
          tracker: this.readHashTracker,
          threadId: input.threadId,
          turnId: turnOrdinal,
          worktreeRoot: root,
          prompt: request.prompt,
        });
        return { prompt: deduped.prompt, onDelivered: deduped.commit };
      };
      acpSessionKey = JSON.stringify([
        input.threadId,
        input.launch.manifest.harnessId,
        root,
        controls?.providerId ?? null,
        input.contextCheckpoint?.id ?? null,
      ]);
      const launchIdentity: Pick<RouteEndpointIdentity, 'route' | 'harnessId' | 'providerId'> = {
        route: 'acp',
        harnessId: input.launch.manifest.harnessId,
        providerId: controls?.providerId ?? null,
      };
      const hydratedPending = input.pendingHandoff
        ? hydrateStoredHandoffPacket(input.pendingHandoff.packetJson)
        : null;
      const isWarmDeltaResume =
        hydratedPending?.strategy === 'warm-session-delta' &&
        this.isResumableWarmSession(input.threadId, launchIdentity, hydratedPending.warmSessionId);
      const resumeSessionId = isWarmDeltaResume
        ? hydratedPending.warmSessionId
        : input.pendingHandoff
          ? undefined
          : this.acpSessionIds.get(acpSessionKey);
      const pendingPacket = input.pendingHandoff;
      const onResumeFallback: AcpAdapterOptions['onResumeFallback'] =
        isWarmDeltaResume && pendingPacket
          ? async () => {
              const [rows, pins, settings] = await Promise.all([
                this.readAllThreadRows(input.threadId),
                this.worker.contextOp<ContextPin[]>('listContextPins', {
                  threadId: input.threadId,
                }),
                this.contextSettingsIn(root),
              ]);
              const fallback = await this.handoffCompiler.compile({
                packetId: `pkt-fallback-${randomUUID()}`,
                threadId: input.threadId,
                rows,
                pins,
                checklistItems: await this.loadLatestChecklist(input.threadId, rows),
                source: {
                  route: pendingPacket.sourceRoute as Route,
                  harnessId: pendingPacket.sourceHarnessId,
                  providerId: null,
                },
                target: {
                  ...launchIdentity,
                  modelId: controls?.modelId ?? null,
                },
                mode: 'lean',
                budgetTokens: settings.switchBudgetTokens,
                worktreeRoot: root,
                distro: input.distro,
                ...(this.handoffGitExec ? { gitExec: this.handoffGitExec } : {}),
                latestCheckpoint: input.contextCheckpoint,
                warmTargetSession: null,
                recordCacheSavings: false,
              });
              return fallback.packet?.renderedReplay ?? null;
            }
          : undefined;
      const { settings: contextSettings, env: projectEnv } = input.project ?? {
        settings: DEFAULT_CONTEXT_SETTINGS,
        env: {},
      };
      const asksItself = (title: string): boolean =>
        toolTurns.some((turn) => turn.asksItself(title)) ||
        (subagentBridgeToken !== null && bridgeToolAsksItself(title, policy));
      const sessionMeta = claudeToolRules(
        input.launch.manifest.harnessId,
        agent.toolPolicies,
        controls?.permission === 'always',
      );
      adapter = this.acpAdapterFactory
        ? this.acpAdapterFactory({
            launch,
            threadId: input.threadId,
            worktreeRoot: root,
            approvals,
            distro: input.distro,
            ...(endpointEnv ? { endpointEnv } : {}),
            ...(resumeSessionId ? { resumeSessionId } : {}),
            ...(onResumeFallback ? { onResumeFallback } : {}),
            onFileTouch,
            onBeforeWrite,
            ...(onBeforeTerminal ? { onBeforeTerminal } : {}),
            ...permissionHooks,
            interceptToolCall,
            preparePrompt,
            onElicitation,
            ...(effectiveMcpServers ? { mcpServers: effectiveMcpServers } : {}),
            asksItself,
          })
        : new AcpAdapter({
            launch,
            dialect: dialectForHarness(input.launch.manifest.harnessId),
            worktreeRoot: root,
            threadId: input.threadId,
            approvals,
            baseEnv: this.acpBaseEnv,
            ...(this.processRunner ? { processRunner: this.processRunner } : {}),
            distro: input.distro,
            ...(endpointEnv ? { endpointEnv } : {}),
            projectEnv,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            ...(onResumeFallback ? { onResumeFallback } : {}),
            onFileTouch,
            onBeforeWrite,
            ...(onBeforeTerminal ? { onBeforeTerminal } : {}),
            ...permissionHooks,
            interceptToolCall,
            preparePrompt,
            onTerminalStarted: (term) => this.backgroundCommands.track(input.threadId, term),
            collapsePassingChecks: () => contextSettings.collapsePassingChecks,
            spillToolOutput: async (spillInput) => {
              const res = await this.worker.contextOp<MaybeSpillToolOutputResult>(
                'spillToolOutput',
                { ...spillInput, enabled: contextSettings.autoSpillToolOutputs },
              );
              if (res.spilled) {
                this.artifactRegistry.markArtifactSpilled(spillInput.threadId);
              }
              return res;
            },
            onElicitation,
            ...(effectiveMcpServers ? { mcpServers: effectiveMcpServers } : {}),
            asksItself,
            ...(sessionMeta ? { sessionMeta } : {}),
          });
    } else {
      adapter = createFakeAdapter({
        seed: seedFromUuid(input.turnId) ^ this.fakeDefaults.seed,
        tokenCount: this.fakeDefaults.tokenCount,
        tokensPerSec: this.fakeDefaults.tokensPerSec,
      });
    }

    // Rewind exclusion is decided by `admitTurnLaunch` before `startTurn` (and re-verified above
    // against `pinnedWorktreeRootKey` in case a junction retargeted meanwhile); the caller's launch
    // hold is released only after the active registration below (no await in between).
    /** The ACP adapter's `dispose()` once the turn ends (awaited by overlapping rewinds). */
    let adapterTeardown: Promise<void> | undefined;

    const active: ActiveTurnState = {
      threadId: input.threadId,
      turnId: input.turnId,
      presetId: input.presetId,
      route: input.route,
      harnessId: input.harnessId,
      ...(worktreeRootKey ? { worktreeRootKey } : {}),
      ...(input.unresolvedWslDistro ? { unresolvedWslDistro: input.unresolvedWslDistro } : {}),
      adapter,
      approvals,
      chunks: [],
      thoughtChunks: [],
      totalBytes: 0,
      thoughtTotalBytes: 0,
      committedByteEnd: 0,
      thoughtCommittedByteEnd: 0,
      thoughtSeq: 0,
      committedSeq: input.committedSeq,
      stopRequested: false,
      finished: false,
      flushChain: Promise.resolve(),
      done: Promise.resolve(),
      tailStartByte: 0,
      tailBytes: new Uint8Array(0),
      thoughtTailStartByte: 0,
      thoughtTailBytes: new Uint8Array(0),
      abortController: turnAbort,
      verifyAbort: new AbortController(),
      didMutateFiles: mutation.didMutate,
    };
    this.activeTurns.set(input.threadId, active);
    if (this.abortingAllCount > 0) {
      // Admitted before `abortAll()` began and still in setup, so its snapshot missed this turn:
      // it registers already stopped (ends as a requested stop, queued follow-ups cleared).
      active.stopRequested = true;
      turnAbort.abort();
      active.verifyAbort.abort();
    }
    this.notifyLifecycle((l) => l.onTurnStarted?.(input.threadId, input.turnId));

    let flushSeq = 0;
    const queueFlush = (): Promise<void> => {
      active.flushChain = active.flushChain.then(async () => {
        if (active.totalBytes > active.committedByteEnd) {
          const full = Buffer.concat(active.chunks, active.totalBytes);
          while (active.committedByteEnd < full.length) {
            const remaining = full.length - active.committedByteEnd;
            let end = Math.min(full.length, active.committedByteEnd + 65_536);
            while (end > active.committedByteEnd && end < full.length) {
              const byte = full[end];
              if (byte === undefined || (byte & 0xc0) !== 0x80) break;
              end -= 1;
            }
            if (end <= active.committedByteEnd && remaining > 0) {
              end = full.length;
            }
            const sliceText = full.subarray(active.committedByteEnd, end).toString('utf8');
            if (!sliceText) break;
            flushSeq += 1;
            const receipt = await this.worker.turn<Receipt>('appendText', {
              principalId: this.principalId,
              threadId: active.threadId,
              turnId: active.turnId,
              commandId: `flush:${active.turnId}:${flushSeq}`,
              startByte: active.committedByteEnd,
              text: sliceText,
            });
            active.committedByteEnd = end;
            active.committedSeq = receipt.lastSeq;
          }
        }

        if (active.thoughtTotalBytes > active.thoughtCommittedByteEnd) {
          const fullThought = Buffer.concat(active.thoughtChunks, active.thoughtTotalBytes);
          while (active.thoughtCommittedByteEnd < fullThought.length) {
            const remaining = fullThought.length - active.thoughtCommittedByteEnd;
            let end = Math.min(fullThought.length, active.thoughtCommittedByteEnd + 65_536);
            while (end > active.thoughtCommittedByteEnd && end < fullThought.length) {
              const byte = fullThought[end];
              if (byte === undefined || (byte & 0xc0) !== 0x80) break;
              end -= 1;
            }
            if (end <= active.thoughtCommittedByteEnd && remaining > 0) {
              end = fullThought.length;
            }
            const sliceText = fullThought
              .subarray(active.thoughtCommittedByteEnd, end)
              .toString('utf8');
            if (!sliceText) break;
            active.thoughtSeq += 1;
            const key = `th:${active.turnId.slice(0, 32)}:${active.thoughtSeq}`;
            const appended = await this.worker.acpOp<{ seq: string }>('appendAcpEvent', {
              principalId: this.principalId,
              threadId: active.threadId,
              turnId: active.turnId,
              presetId: active.presetId,
              kind: 'thought.range',
              eventId: `ev-${key}`,
              idempotencyKey: key,
              payload: {
                startByte: active.thoughtCommittedByteEnd,
                text: sliceText,
              },
            });
            active.thoughtCommittedByteEnd = end;
            active.committedSeq = appended.seq;
          }
        }
      });
      return active.flushChain;
    };

    const pendingGenUiFrames: Message[] = [];
    const flushGenUiFrames = (): void => {
      if (pendingGenUiFrames.length === 0) return;
      const batch = pendingGenUiFrames.splice(0, pendingGenUiFrames.length);
      for (const frame of batch) {
        this.emitGenUiFrame(frame);
      }
    };

    active.displayTimer = setInterval(() => {
      this.displayController.tick(Date.now());
      flushGenUiFrames();
    }, 16);
    active.displayTimer.unref?.();

    active.flushTimer = setInterval(() => {
      void queueFlush().catch(() => undefined);
    }, this.flushIntervalMs);
    active.flushTimer.unref?.();

    active.done = (async () => {
      let endStatus: 'completed' | 'stopped' = 'completed';
      let endReason: 'completed' | 'requested' | 'interrupted' | 'adapter_failed' = 'completed';
      let endErrorCode: string | null = null;
      let endErrorMessage: string | null = null;
      let needsReview = false;
      let usage: { inputCount: number; outputCount: number } | null = null;
      let usageReported = false;
      let hadAcpFailure = false;
      const pendingGenUiPersists: Array<Promise<unknown>> = [];
      let contextMeasurement: { contextTokens: number; contextWindow?: number } | undefined;
      const contextUsage = createContextUsageRecorder(
        this.worker,
        this.principalId,
        input.threadId,
        input.turnId,
      );
      let prefixFingerprint: string | undefined;
      // Set once the stream transformer exists: restores an in-place edit that never finished.
      let abandonOpenGenUiEdit: (() => void) | undefined;

      try {
        const checkpoint = input.contextCheckpoint;
        const pins = await this.worker.contextOp<ContextPin[]>('listContextPins', {
          threadId: input.threadId,
        });
        const { context, uiAnswerDelta } = await this.worker.threadOp<
          ReturnType<ThreadOpsStore['getTurnContextMessages']>
        >('getTurnContextMessages', {
          principalId: this.principalId,
          threadId: input.threadId,
          beforeTurnId: input.turnId,
          afterTurnId: checkpoint?.upToTurnId,
          afterEventSeq: checkpoint?.upToEventId,
        });

        let handoffPrefix: string | undefined;
        if (input.pendingHandoff) {
          // Only ACP turns launch (openrouter is rejected in `prepareTurnLaunch`), so a pending
          // packet always surfaces as the rendered replay prefix, never as replaced context.
          const hydrated = hydrateStoredHandoffPacket(input.pendingHandoff.packetJson);
          if (hydrated.renderedReplay) {
            handoffPrefix = hydrated.renderedReplay;
          }
        } else {
          if (checkpoint) {
            context.unshift({
              role: 'user',
              content: `<context_checkpoint>\n${checkpoint.summaryMd}\n</context_checkpoint>`,
              pinned: true,
            });
          }
          const references = pins.filter((pin) => pin.kind !== 'message');
          if (references.length) {
            context.unshift({
              role: 'user',
              content: `<context_pins>\n${references.map((pin) => `${pin.kind}: ${pin.target}`).join('\n')}\n</context_pins>`,
              pinned: true,
            });
          }
        }

        let genUiEditTarget:
          | { readonly blockId: string; readonly existingSource: string }
          | undefined;
        let genUiAllowMockCatalog = false;
        // Planned before the prompt is measured: the edit tail is part of the turn's input.
        if (genUiRouting.bundle.effectiveTier === 'frontier-spec') {
          const explicitQuotedId = extractQuotedBlockIds(input.prompt)[0];
          let lookedUpBlock: ResolvedOpenUiBlock | null = null;
          if (explicitQuotedId) {
            lookedUpBlock = await this.worker
              .threadOp<ResolvedOpenUiBlock | null>('getOpenUiBlockSource', {
                principalId: this.principalId,
                threadId: input.threadId,
                blockId: explicitQuotedId,
              })
              .catch(() => null);
          } else if (isImplicitUiEditPrompt(input.prompt)) {
            lookedUpBlock = await this.worker
              .threadOp<ResolvedOpenUiBlock | null>('getLatestTurnOpenUiBlock', {
                principalId: this.principalId,
                threadId: input.threadId,
                beforeTurnId: input.turnId,
              })
              .catch(() => null);
          }
          const editPlan = buildGenUiTurnEditPlan({
            prompt: input.prompt,
            explicitEditTargetBlockId: explicitQuotedId,
            isSubagent: false,
            lookupBlockById: () => lookedUpBlock,
            lookupLatestPreviousTurnBlock: () => lookedUpBlock,
          });
          if (editPlan.editTarget) {
            genUiEditTarget = {
              blockId: editPlan.editTarget.blockId,
              existingSource: editPlan.editTarget.source,
            };
          }
          genUiAllowMockCatalog = editPlan.includeMockCatalog;
          if (editPlan.includeMockCatalog) {
            this.ensureMockPreviewServer(input.worktreeRoot ?? this.defaultWorktreeRoot);
          }
          if (editPlan.dynamicTail) {
            uiAnswerDelta.push(editPlan.dynamicTail);
          }
        }

        const targetFamily = inferProviderFamily({
          route: input.route,
          harnessId: input.harnessId,
          modelId: controls?.modelId ?? null,
          providerId: controls?.providerId ?? null,
        });
        const estimatedInputTokens =
          this.tokenCounter.countMessages(context, targetFamily) +
          this.tokenCounter.countTokens(uiAnswerDelta.join('\n'), targetFamily) +
          this.tokenCounter.countTokens(handoffPrefix ?? '', targetFamily) +
          this.tokenCounter.countTokens(input.prompt, targetFamily);
        const genUiBundle = genUiRouting.bundle;
        if (this.turnGenUiMeta.size >= 256 && !this.turnGenUiMeta.has(input.turnId)) {
          const oldestTurnId = this.turnGenUiMeta.keys().next().value;
          if (oldestTurnId !== undefined) {
            this.turnGenUiMeta.delete(oldestTurnId);
          }
        }
        this.turnGenUiMeta.set(input.turnId, {
          effectiveTier: genUiBundle.effectiveTier,
          ...(genUiBundle.degradedReason ? { degradedReason: genUiBundle.degradedReason } : {}),
        });
        const staticPrefix = await this.compileTurnPrefix({
          worktreeRoot: input.worktreeRoot,
          harnessId: input.harnessId,
          presetInstructions: agent.instructions,
          activeSkillPaths: input.activeSkillPaths,
          bundle: genUiBundle,
        });
        const systemTokens = this.tokenCounter.countTokens(staticPrefix.instructions);
        const toolTokens = this.tokenCounter.countTokens(
          staticPrefix.tools.length ? JSON.stringify(staticPrefix.tools) : '',
        );
        contextMeasurement = {
          contextTokens: estimatedInputTokens + systemTokens + toolTokens,
          contextWindow: parseContextWindow(
            endpointModel?.contextWindow ??
              input.launch?.manifest.models?.find((model) => model.modelId === resolvedModelId)
                ?.contextWindow,
          ),
        };
        contextUsage.measure({
          counter: this.tokenCounter,
          family: targetFamily,
          context,
          inputTokens: estimatedInputTokens,
          systemTokens,
          toolTokens,
          contextWindow: contextMeasurement.contextWindow,
        });
        await this.worker
          .contextOp('upsertTurnTokenUsage', {
            turnId: input.turnId,
            threadId: input.threadId,
            inputTokens: contextMeasurement.contextTokens,
            outputTokens: 0,
            isEstimated: true,
            providerFamily: targetFamily,
          })
          .catch(() => undefined);
        prefixFingerprint = new Bun.CryptoHasher('sha256')
          .update(
            JSON.stringify([
              input.route,
              input.harnessId,
              resolvedProviderId,
              resolvedModelId,
              staticPrefix.serialized,
            ]),
          )
          .digest('hex');
        if (
          !input.pendingHandoff &&
          this.lastStaticPrefixes.get(input.threadId) === prefixFingerprint
        ) {
          await this.appendContextHandoff(
            input.turnId,
            {
              id: input.turnId,
              threadId: input.threadId,
              fromHarness: input.harnessId,
              fromModel: resolvedModelId,
              toHarness: input.harnessId,
              toModel: resolvedModelId,
              strategy: 'cache-prefix-reuse',
              snapshotTokens: 0,
              savedTokensEstimate: 0,
              createdAt: Date.now(),
            },
            {
              system: systemTokens,
              tools: toolTokens,
              pinned: this.tokenCounter.countTokens(
                context
                  .filter((message) => message.pinned)
                  .map((message) => message.content)
                  .join('\n'),
              ),
              history: this.tokenCounter.countTokens(
                context
                  .filter((message) => !message.pinned)
                  .map((message) => message.content)
                  .join('\n'),
              ),
            },
          ).catch(() => undefined);
        }

        const pushProseText = (text: string): void => {
          if (text.length === 0) return;
          const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
          active.chunks.push(bytes);
          active.totalBytes += bytes.length;
          const nextTail = concatTail(
            active.tailBytes,
            active.tailStartByte,
            bytes,
            active.totalBytes,
          );
          active.tailStartByte = nextTail.tailStartByte;
          active.tailBytes = nextTail.tailBytes;
          this.displayController.push(input.turnId, text);
        };

        const pushThoughtText = (text: string): void => {
          if (text.length === 0) return;
          const bytes = new Uint8Array(Buffer.from(text, 'utf8'));
          active.thoughtChunks.push(bytes);
          active.thoughtTotalBytes += bytes.length;
          const nextThoughtTail = concatTail(
            active.thoughtTailBytes,
            active.thoughtTailStartByte,
            bytes,
            active.thoughtTotalBytes,
          );
          active.thoughtTailStartByte = nextThoughtTail.tailStartByte;
          active.thoughtTailBytes = nextThoughtTail.tailBytes;
          this.displayController.push(`${input.turnId}:thought`, text);
        };

        const genUiBlockAccum = new Map<
          string,
          { sourceTier: UiCapabilityTier; patches: JsonPatchOp[] }
        >();
        let genUiPersistSeq = 0;

        const enqueueGenUiPatch = (patch: UiSpecPatch): void => {
          this.genUiCoordinator.registerKnownBlockPatch(
            input.threadId,
            input.turnId,
            patch.blockId,
            patch.patches,
          );
          let accum = genUiBlockAccum.get(patch.blockId);
          if (!accum) {
            accum = { sourceTier: patch.sourceTier, patches: [] };
            genUiBlockAccum.set(patch.blockId, accum);
          }
          appendGenUiPatchOps(accum.patches, patch.patches);
          if (patch.isComplete) {
            // Rows that each fit the history reader's limits (a source near the wire budget plus
            // its edit error may not fit in one); replayed in order they equal the whole list.
            const rows = splitGenUiPatchOpsForPersistence(accum.patches, {
              turnId: input.turnId,
              blockId: patch.blockId,
              sourceTier: accum.sourceTier,
            });
            rows.forEach((rowPatches, index) => {
              const seq = ++genUiPersistSeq;
              const persistOp = this.worker
                .acpOp('appendAcpEvent', {
                  principalId: this.principalId,
                  threadId: input.threadId,
                  turnId: input.turnId,
                  presetId: input.presetId,
                  kind: 'ui.spec_patch',
                  idempotencyKey: `genui-p-${input.turnId.slice(0, 8)}-${seq}`,
                  eventId: `ev-genui-p-${input.turnId.slice(0, 8)}-${seq}`,
                  payload: {
                    blockId: patch.blockId,
                    sourceTier: accum.sourceTier,
                    patches: rowPatches,
                    isComplete: index === rows.length - 1,
                  },
                })
                .catch(() => undefined);
              pendingGenUiPersists.push(persistOp);
            });
          }
          const frame: Message = {
            v: PROTOCOL_VERSION,
            id: `genui-${++this.genUiFrameSeq}`,
            type: 'ui_spec_patch',
            payload: {
              threadId: input.threadId,
              turnId: input.turnId,
              blockId: patch.blockId,
              sourceTier: patch.sourceTier,
              patches: patch.patches,
              isComplete: patch.isComplete,
            },
          };
          pendingGenUiFrames.push(frame);
          if (patch.isComplete && patch.sourceTier === 'guided-tools') {
            flushGenUiFrames();
          }
        };
        // MCP `genui.bridge.call` and ACP elicitations emit through the same 16 ms batch.
        genUiSink.emit = enqueueGenUiPatch;

        const streamTransformer =
          genUiBundle.effectiveTier !== 'markdown-only'
            ? new GenerativeUiStreamTransformer({
                turnId: input.turnId,
                sourceTier: genUiBundle.effectiveTier,
                onProse: pushProseText,
                onPatch: enqueueGenUiPatch,
                ...(genUiEditTarget ? { editTarget: genUiEditTarget } : {}),
                ...(genUiAllowMockCatalog ? { allowMockCatalog: true } : {}),
              })
            : undefined;
        abandonOpenGenUiEdit = streamTransformer
          ? () => streamTransformer.abandonOpenEdit(GENUI_EDIT_INTERRUPTED_MESSAGE)
          : undefined;

        const thinkSplitter = new ThinkTagSplitter({
          onThought: pushThoughtText,
          onProse: (text) => {
            if (streamTransformer) {
              streamTransformer.push(text);
            } else {
              pushProseText(text);
            }
          },
        });

        const toolBridge =
          genUiBundle.tools.length > 0
            ? new GenUiToolBridge({
                coordinator: this.genUiCoordinator,
                onPatch: enqueueGenUiPatch,
              })
            : undefined;

        const turnSemanticTools = this.artifactRegistry.getToolSchemasForThread(
          input.threadId,
          this.recallHistoryRegistry.getToolSchemasForThread(
            input.threadId,
            genUiBundle.tools.length > 0 && toolBridge ? staticPrefix.tools : [],
          ),
        );
        if (input.route === 'acp' && input.prompt.includes('<context ')) {
          turnOrdinal = await this.worker
            .threadOp<ReturnType<ThreadOpsStore['getTurnOrdinal']>>('getTurnOrdinal', {
              principalId: this.principalId,
              threadId: input.threadId,
              turnId: input.turnId,
            })
            .catch(() => null);
        }
        const images = input.route === 'acp' ? await this.loadTurnImages(input) : [];
        for await (const ev of adapter.start(
          {
            turnId: input.turnId,
            prompt: input.prompt,
            seed: seedFromUuid(input.turnId),
            ...(images.length > 0 ? { images } : {}),
          },
          {
            mode: agent.readOnly ? 'review' : 'build',
            instructions: staticPrefix.instructions,
            context,
            uiAnswerDelta,
            handoffPrefix,
            ...(effectiveMcpServers ? { mcpServers: effectiveMcpServers } : {}),
            ...(turnSemanticTools.length > 0
              ? {
                  genUiTools: turnSemanticTools,
                  executeSemanticTool: async ({ callId, toolName, rawArguments, signal }) => {
                    // `tool.call` hooks: may rewrite arguments or block (with an answer stand-in).
                    let parsedArgs: Record<string, unknown> = {};
                    try {
                      const parsed: unknown = JSON.parse(rawArguments || '{}');
                      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        parsedArgs = parsed as Record<string, unknown>;
                      }
                    } catch {
                      // Malformed arguments are left for the bridge to reject.
                    }
                    const hooked = await this.applyToolCallHooks({
                      callId,
                      name: toolName,
                      arguments: parsedArgs,
                    });
                    if (hooked.blocked) {
                      return {
                        error: 'blocked_by_extension',
                        reason: hooked.reason,
                        ...(hooked.answer !== undefined ? { answer: hooked.answer } : {}),
                      };
                    }
                    const effectiveArgs = hooked.rewritten ? hooked.arguments : parsedArgs;
                    if (toolName === RECALL_THREAD_HISTORY_TOOL_NAME) {
                      const query =
                        typeof effectiveArgs.query === 'string' ? effectiveArgs.query : undefined;
                      const eventId =
                        typeof effectiveArgs.eventId === 'number' &&
                        Number.isSafeInteger(effectiveArgs.eventId)
                          ? effectiveArgs.eventId
                          : undefined;
                      const recalled = await this.worker.contextOp<RecallThreadHistoryResult>(
                        'recallThreadHistory',
                        {
                          threadId: input.threadId,
                          ...(query !== undefined ? { query } : {}),
                          ...(eventId !== undefined ? { eventId } : {}),
                        },
                      );
                      return {
                        ok: recalled.ok,
                        content: recalled.content,
                        tokens: recalled.tokens,
                        truncated: recalled.truncated,
                        hitCount: recalled.hits.length,
                      };
                    }
                    if (toolName === SEARCH_ARTIFACT_TOOL_NAME) {
                      const artifactId =
                        typeof effectiveArgs.artifactId === 'string'
                          ? effectiveArgs.artifactId
                          : '';
                      const query =
                        typeof effectiveArgs.query === 'string' ? effectiveArgs.query : '';
                      const maxTokens =
                        typeof effectiveArgs.maxTokens === 'number' &&
                        Number.isSafeInteger(effectiveArgs.maxTokens)
                          ? effectiveArgs.maxTokens
                          : undefined;
                      const searched = await this.worker.contextOp<SearchArtifactResult>(
                        'searchArtifact',
                        {
                          threadId: input.threadId,
                          artifactId,
                          query,
                          ...(maxTokens !== undefined ? { maxTokens } : {}),
                        },
                      );
                      return {
                        ok: searched.ok,
                        artifactId: searched.artifactId,
                        content: searched.content,
                        tokens: searched.tokens,
                        truncated: searched.truncated,
                        matchCount: searched.matches.length,
                        ...(searched.error ? { error: searched.error } : {}),
                      };
                    }
                    if (!toolBridge) {
                      return { error: 'tool_unavailable' };
                    }
                    return toolBridge.executeToolCall({
                      threadId: input.threadId,
                      turnId: input.turnId,
                      callId,
                      toolName,
                      rawArguments: hooked.rewritten
                        ? JSON.stringify(hooked.arguments)
                        : rawArguments,
                      signal,
                    });
                  },
                }
              : {}),
            isCrossProviderSwitch: Boolean(input.pendingHandoff),
            drainSteerNotes: () =>
              this.turnQueueController.atToolBoundary(input.threadId, { turnId: input.turnId }),
          },
        )) {
          if (this.pendingAgentTitles.has(input.threadId)) {
            void this.forwardTitleToAgent(input.threadId, adapter);
          }
          if (ev.kind === 'text' && ev.text.length > 0) {
            thinkSplitter.push(ev.text);
          } else if (ev.kind === 'thought' && ev.text.length > 0) {
            pushThoughtText(ev.text);
          } else if (ev.kind === 'tool_call') {
            if (MUTATING_TOOL_KINDS.has(ev.toolKind)) {
              mutatingToolCalls.add(ev.toolCallId);
              if (ev.status === 'completed') markMutated();
              if (ev.toolKind === 'edit') firstEditedPath ??= ev.paths?.[0] ?? null;
            }
            const retained = mockToolCalls.get(ev.toolCallId);
            const paths = ev.paths?.length ? ev.paths : retained?.paths;
            const toolKind = ev.toolKind || retained?.toolKind || 'other';
            if (ev.status === 'completed') {
              mockToolCalls.delete(ev.toolCallId);
              completedMockToolCalls.add(ev.toolCallId);
              if (genUiAllowMockCatalog && MOCK_WRITE_TOOL_KINDS.has(toolKind) && paths?.length) {
                this.emitOpenMockPreviewIfNeeded(
                  input.threadId,
                  input.turnId,
                  paths,
                  input.worktreeRoot ?? this.defaultWorktreeRoot,
                );
              }
            } else if (
              !completedMockToolCalls.has(ev.toolCallId) &&
              (paths?.length || ev.toolKind)
            ) {
              mockToolCalls.set(ev.toolCallId, {
                toolKind,
                ...(paths?.length ? { paths } : {}),
              });
            }
            void this.astLedger.recordToolEvent({
              threadId: input.threadId,
              title: ev.title,
              paths,
              worktreeRoot: input.worktreeRoot ?? this.defaultWorktreeRoot,
            });
            const idKey = `tc:${input.turnId.slice(0, 16)}:${ev.toolCallId.slice(0, 24)}:${ev.ordinal}`;
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: input.threadId,
              turnId: input.turnId,
              presetId: input.presetId,
              kind: 'tool.call',
              eventId: `ev-${idKey}`,
              idempotencyKey: idKey,
              payload: {
                sessionId: ev.sessionId,
                toolCallId: ev.toolCallId,
                ordinal: ev.ordinal,
                title: ev.title,
                toolKind: ev.toolKind,
                status: ev.status,
                ...(paths?.length ? { paths } : {}),
                ...(ev.urls?.length ? { urls: ev.urls } : {}),
                ...(ev.query ? { query: ev.query } : {}),
                ...(ev.command ? { command: ev.command } : {}),
                ...(ev.description ? { description: ev.description } : {}),
              },
            });
          } else if (ev.kind === 'tool_call_update') {
            if (ev.status === 'completed' && mutatingToolCalls.has(ev.toolCallId)) markMutated();
            const retained = mockToolCalls.get(ev.toolCallId);
            const paths = ev.paths?.length ? ev.paths : retained?.paths;
            if (ev.status === 'completed') {
              mockToolCalls.delete(ev.toolCallId);
              completedMockToolCalls.add(ev.toolCallId);
              if (
                genUiAllowMockCatalog &&
                retained &&
                MOCK_WRITE_TOOL_KINDS.has(retained.toolKind) &&
                paths?.length
              ) {
                this.emitOpenMockPreviewIfNeeded(
                  input.threadId,
                  input.turnId,
                  paths,
                  input.worktreeRoot ?? this.defaultWorktreeRoot,
                );
              }
            } else if (!completedMockToolCalls.has(ev.toolCallId) && (retained || paths?.length)) {
              mockToolCalls.set(ev.toolCallId, {
                toolKind: retained?.toolKind ?? 'other',
                ...(paths?.length ? { paths } : {}),
              });
            }
            void this.astLedger.recordToolEvent({
              threadId: input.threadId,
              summary: ev.summary,
              paths,
              worktreeRoot: input.worktreeRoot ?? this.defaultWorktreeRoot,
            });
            const idKey = `tu:${input.turnId.slice(0, 16)}:${ev.toolCallId.slice(0, 24)}:${ev.ordinal}`;
            const outputFields = ev.output ? toolOutputFields(this.blobStore, ev.output) : {};
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: input.threadId,
              turnId: input.turnId,
              presetId: input.presetId,
              kind: 'tool.update',
              eventId: `ev-${idKey}`,
              idempotencyKey: idKey,
              payload: {
                sessionId: ev.sessionId,
                toolCallId: ev.toolCallId,
                ordinal: ev.ordinal,
                status: ev.status,
                ...(ev.title ? { title: ev.title } : {}),
                ...(ev.summary ? { summary: ev.summary } : {}),
                ...outputFields,
                ...(ev.exitCode !== undefined ? { exitCode: ev.exitCode } : {}),
                ...(paths?.length ? { paths } : {}),
                ...(ev.urls?.length ? { urls: ev.urls } : {}),
                ...(ev.query ? { query: ev.query } : {}),
                ...(ev.command ? { command: ev.command } : {}),
                ...(ev.description ? { description: ev.description } : {}),
              },
            });
            if (ev.status === 'completed' && this.turnQueue.hasSteerNotes(input.threadId)) {
              const steerText = this.turnQueueController.atToolBoundary(input.threadId, {
                turnId: input.turnId,
                toolCallId: ev.toolCallId,
              });
              if (steerText) {
                const steerKey = `steer:${input.turnId.slice(0, 16)}:${ev.toolCallId.slice(0, 24)}:${ev.ordinal}`;
                await this.worker.acpOp('appendAcpEvent', {
                  principalId: this.principalId,
                  threadId: input.threadId,
                  turnId: input.turnId,
                  presetId: input.presetId,
                  kind: 'thought.delta',
                  eventId: `ev-${steerKey}`,
                  idempotencyKey: steerKey,
                  payload: { sessionId: ev.sessionId, text: `\n${steerText}\n` },
                });
              }
            }
          } else if (ev.kind === 'plan') {
            const idKey = `pl:${input.turnId.slice(0, 24)}:${ev.ordinal}`;
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: input.threadId,
              turnId: input.turnId,
              presetId: input.presetId,
              kind: 'plan.update',
              eventId: `ev-${idKey}`,
              idempotencyKey: idKey,
              payload: {
                sessionId: ev.sessionId,
                ordinal: ev.ordinal,
                entries: ev.entries,
              },
            });
          } else if (ev.kind === 'approval_requested') {
            await this.recordApprovalRequested(input, ev);
          } else if (ev.kind === 'approval_resolved') {
            await this.recordApprovalResolved(input, ev);
          } else if (ev.kind === 'session_info') {
            await this.applyAutoTitle(
              input.threadId,
              clampThreadTitle(ev.title, 120),
              'acp_native',
            );
          } else if (ev.kind === 'unknown_update') {
            const idKey = `unk:${input.turnId.slice(0, 24)}:${ev.ordinal}`;
            await this.worker.acpOp('appendAcpEvent', {
              principalId: this.principalId,
              threadId: input.threadId,
              turnId: input.turnId,
              presetId: input.presetId,
              kind: 'acp.unknown',
              eventId: `ev-${idKey}`,
              idempotencyKey: idKey,
              payload: {
                sessionId: ev.sessionId,
                ordinal: ev.ordinal,
                variant: ev.variant,
              },
            });
          }
        }

        thinkSplitter.flush();
        // Finalise an open fence only once the adapter confirms how the turn ended: a stopped
        // turn must not commit a half-streamed in-place edit onto an earlier turn's block.
        const settled = await adapter.settle();
        if (active.stopRequested || settled.outcome === 'stopped') abandonOpenGenUiEdit?.();
        streamTransformer?.flush();
        flushGenUiFrames();
        usage =
          settled.usage.provenance === 'unavailable'
            ? null
            : {
                inputCount: settled.usage.inputTokens,
                outputCount: settled.usage.outputTokens,
              };
        if (settled.usage.provenance === 'reported') {
          usageReported = true;
          this.handoffCompiler.reconcileUsageEvent({
            threadId: input.threadId,
            endpoint: {
              route: input.route,
              harnessId: input.harnessId,
              modelId: controls?.modelId ?? null,
              providerId: endpoint?.providerId ?? controls?.providerId ?? null,
            },
            cacheReadTokens: settled.usage.cacheReadTokens ?? 0,
            cacheWriteTokens: settled.usage.cacheWriteTokens ?? 0,
            inputTokens: settled.usage.inputTokens,
          });
          await this.worker
            .contextOp('reconcileTurnTokenUsage', {
              turnId: input.turnId,
              threadId: input.threadId,
              inputTokens: settled.usage.inputTokens,
              outputTokens: settled.usage.outputTokens,
              cacheReadTokens: settled.usage.cacheReadTokens ?? 0,
              cacheWriteTokens: settled.usage.cacheWriteTokens ?? 0,
              providerFamily: targetFamily,
            })
            .catch(() => undefined);
        }
        if (active.stopRequested || settled.outcome === 'stopped') {
          endStatus = 'stopped';
          endReason = 'requested';
          needsReview = false;
        } else {
          endStatus = 'completed';
          endReason = 'completed';
          needsReview = false;
        }
      } catch (err) {
        hadAcpFailure = true;
        endStatus = 'stopped';
        // The live block may show a partial edit: put the committed source back before release.
        abandonOpenGenUiEdit?.();
        if (err instanceof AcpAuthRequiredError) {
          endReason = 'interrupted';
          needsReview = true;
          const classified = classifyTurnError(err);
          endErrorCode = classified.errorCode;
          endErrorMessage = classified.errorMessage;
        } else {
          endReason = active.stopRequested ? 'requested' : 'adapter_failed';
          needsReview = !active.stopRequested;
          if (!active.stopRequested) {
            // The chat shows a fixed message; the log keeps the harness's own words.
            console.error(
              `usagii-engine: ${input.harnessId ?? input.route} turn failed: ${describeTurnError(err)}`,
            );
            const classified = classifyTurnError(err);
            endErrorCode = classified.errorCode;
            endErrorMessage = classified.errorMessage;
          }
        }
      } finally {
        mockToolCalls.clear();
        completedMockToolCalls.clear();
        const duckSessionId = (adapter as { sessionId?: unknown }).sessionId;
        const recordedSessionId =
          typeof duckSessionId === 'string' && duckSessionId.length > 0 ? duckSessionId : undefined;
        if (input.route === 'acp' && !hadAcpFailure && recordedSessionId) {
          this.recordLastAcpSession(
            input.threadId,
            {
              route: 'acp',
              harnessId: input.launch?.manifest.harnessId ?? input.harnessId,
              providerId: controls?.providerId ?? null,
            },
            recordedSessionId,
          );
        }
        if (adapter instanceof AcpAdapter) {
          if (!hadAcpFailure && adapter.sessionId && acpSessionKey) {
            if (this.acpSessionIds.size >= 128 && !this.acpSessionIds.has(acpSessionKey)) {
              const oldestKey = this.acpSessionIds.keys().next().value;
              if (oldestKey !== undefined) {
                this.acpSessionIds.delete(oldestKey);
              }
            }
            this.acpSessionIds.delete(acpSessionKey);
            this.acpSessionIds.set(acpSessionKey, adapter.sessionId);
          }
          // Not awaited (turn end stays fast), but rewinds of an overlapping root wait for it via
          // the `settle` hold taken below, so they never race broker terminals still shutting down.
          // A terminal that survived termination may still write to the root: the teardown then
          // settles only once that process exits, so the `settle` hold (and rewinds of the root)
          // waits for the last possible writer.
          const disposing = adapter;
          adapterTeardown = disposing
            .dispose()
            .catch(() => undefined)
            .then(() => {
              if (disposing.survivingTerminalCount > 0) {
                console.warn(
                  `[durable-chat] ${disposing.survivingTerminalCount} brokered terminal(s) survived teardown; rewinds of this worktree wait for them to exit`,
                );
              }
              return disposing.whenNoSurvivingTerminals();
            });
        }
        if (active.flushTimer) clearInterval(active.flushTimer);
        if (active.displayTimer) clearInterval(active.displayTimer);
        // Session end: no more cards; pending GenUI MCP calls / elicitations resolve cancelled.
        genUiSink.emit = undefined;
        turnAbort.abort();
        for (const turn of toolTurns) turn.close();
        if (subagentBridgeToken) {
          this.subagentBridgeSessions.delete(subagentBridgeToken);
          await this.subagentOrchestrator
            .abortRunsForTurn(input.threadId, input.turnId)
            .catch(() => undefined);
        }
        this.browserAgent?.endTurn(input.threadId, input.turnId);
        this.genUiCoordinator.abortTurn(input.threadId, input.turnId);
        flushGenUiFrames();
        active.approvals?.cancelAllPending(active.stopRequested ? 'stop' : 'shutdown');
        this.displayController.tick(Date.now() + 32);
        this.displayController.reset(input.turnId);
        this.displayController.reset(`${input.turnId}:thought`);

        await queueFlush().catch(() => undefined);
        if (pendingGenUiPersists.length > 0) {
          await Promise.allSettled(pendingGenUiPersists);
        }

        // `Stop` Auto-Verify completion gate: only for a cleanly completed turn that wrote files.
        let selfHealPrompt: string | null = null;
        let verifierTeardown: Promise<void> | undefined;
        if (endStatus === 'completed' && !active.stopRequested && !hadAcpFailure) {
          const gate = await this.settleAutoVerifyGate({
            threadId: input.threadId,
            turnId: input.turnId,
            presetId: input.presetId,
            attempt: input.autoVerify?.attempt ?? 1,
            worktreeRoot: input.worktreeRoot ?? this.defaultWorktreeRoot ?? null,
            distro: input.distro,
            canSelfHeal: input.autoVerify !== undefined,
            didMutateFiles: active.didMutateFiles,
            signal: active.verifyAbort.signal,
            isStopRequested: () => active.stopRequested,
            // Writers the adapter started (brokered terminals) must exit before the check runs;
            // if they do not within the bound, the `settle` hold below (which includes
            // `adapterTeardown`) keeps the worktree held until they do.
            ...(adapterTeardown
              ? {
                  waitForWriters: () =>
                    settledWithin(
                      adapterTeardown as Promise<void>,
                      AUTO_VERIFY_WRITER_WAIT_MS,
                      active.verifyAbort.signal,
                    ),
                }
              : {}),
          });
          verifierTeardown = gate.unconfirmedExit;
          if (gate.stopped) {
            // Stopped while verifying: the turn ends as a requested stop, not as completed.
            endStatus = 'stopped';
            endReason = 'requested';
            needsReview = false;
          } else {
            if (gate.needsReview) needsReview = true;
            selfHealPrompt = gate.healPrompt;
          }
        }
        const fullText = Buffer.concat(active.chunks, active.totalBytes).toString('utf8');
        let firstChecklistItem: string | null = null;
        if (fullText.trim().length > 0) {
          await this.worker
            .threadOp('upsertSearchDoc', {
              sourceId: `a:${input.turnId.slice(0, 36)}`,
              kind: 'turn',
              threadId: input.threadId,
              title: `${agent.name} (${controls?.modelId ?? modelForRoute(input.route, input.harnessId)})`,
              body: fullText,
            })
            .catch(() => undefined);
          const parsedChecklist = parseChecklistItemsFromText(fullText);
          firstChecklistItem = parsedChecklist[0]?.label ?? null;
          if (parsedChecklist.length > 0) {
            await this.worker
              .threadOp('seedChecklistItems', {
                principalId: this.principalId,
                threadId: input.threadId,
                turnId: input.turnId,
                items: parsedChecklist,
              })
              .catch(() => undefined);
          }
        }
        await this.worker
          .turn<Receipt>('finishTurn', {
            principalId: this.principalId,
            threadId: input.threadId,
            turnId: input.turnId,
            commandId: `finish:${input.turnId}`,
            status: endStatus,
            needsReview,
            reason: endReason,
            usage,
            ...(endErrorCode ? { errorCode: endErrorCode } : {}),
            ...(endErrorMessage ? { errorMessage: endErrorMessage } : {}),
          })
          .then((r) => {
            active.committedSeq = r.lastSeq;
          })
          .catch(() => undefined);

        if (this.lowConfidenceTitles.has(input.turnId)) {
          void this.refineAutoTitle({
            threadId: input.threadId,
            turnId: input.turnId,
            completed: endStatus === 'completed',
            firstChecklistItem,
            editedPath: firstEditedPath,
            root: input.worktreeRoot,
            assistantText: fullText,
          }).catch(() => undefined);
        }

        // Consume the pending handoff packet only after the post-switch turn starts/finishes cleanly;
        // a failed launch leaves the packet pending so the next launch can resume (R12).
        if (input.pendingHandoff && !hadAcpFailure && endStatus === 'completed') {
          await this.worker
            .acpOp('markHandoffConsumed', {
              packetId: input.pendingHandoff.packetId,
              turnId: input.turnId,
            })
            .catch(() => undefined);
        }

        if (endStatus === 'completed') {
          if (prefixFingerprint) {
            this.lastStaticPrefixes.delete(input.threadId);
            this.lastStaticPrefixes.set(input.threadId, prefixFingerprint);
            if (this.lastStaticPrefixes.size > 256) {
              const oldest = this.lastStaticPrefixes.keys().next().value;
              if (oldest) this.lastStaticPrefixes.delete(oldest);
            }
          }
          if (contextMeasurement && usage && usageReported && usage.inputCount > 0) {
            contextMeasurement = {
              ...contextMeasurement,
              contextTokens: Math.max(contextMeasurement.contextTokens, usage.inputCount),
            };
            contextUsage.reconcile(usage.inputCount);
          }
          void this.compactor
            .maybeCompact(input.threadId, contextMeasurement)
            .catch(() => undefined);
        }

        active.finished = true;
        const settleTeardown =
          adapterTeardown && verifierTeardown
            ? Promise.all([adapterTeardown, verifierTeardown]).then(() => undefined)
            : (adapterTeardown ?? verifierTeardown);
        if (settleTeardown && (worktreeRootKey || input.unresolvedWslDistro)) {
          // Taken before the active entry goes away, so the root is never briefly unclaimed.
          const releaseSettle = this.acquireWorktreeHold({
            kind: 'settle',
            ...(worktreeRootKey ? { key: worktreeRootKey } : {}),
            ...(input.unresolvedWslDistro
              ? { unresolvedWslDistro: input.unresolvedWslDistro }
              : {}),
            settled: settleTeardown,
          });
          void settleTeardown.finally(releaseSettle);
        }
        this.activeTurns.delete(input.threadId);
        this.notifyLifecycle((l) =>
          l.onTurnFinished?.(input.threadId, input.turnId, endStatus, endReason),
        );
        if (active.stopRequested) {
          // An explicit stop cancels everything the user buffered behind this turn.
          this.turnQueueController.onTurnSettled(input.threadId, {
            turnId: input.turnId,
            stopped: true,
          });
        } else if (selfHealPrompt && input.autoVerify) {
          // Steer notes that never reached a tool boundary belong to *this* turn: turn them into
          // front-of-queue follow-ups instead of letting them leak into a later, unrelated turn.
          this.turnQueue.requeueSteerNotes(input.threadId);
          // Auto-Verify self-heal goes ahead of the user's queued follow-ups (it finishes the
          // same task); those dispatch when the self-heal turn ends. Wait for verifier exit
          // confirmation before dispatching so a surviving background writer cannot race with
          // the self-heal turn on the same worktree files.
          const autoVerifyCtx = input.autoVerify;
          const healPrompt = selfHealPrompt;
          const dispatchHeal = (): void => {
            this.dispatchSelfHealTurn(
              input.threadId,
              {
                turnId: input.turnId,
                presetId: input.presetId,
                worktreeRootKey: worktreeRootKey ?? null,
              },
              autoVerifyCtx,
              healPrompt,
            );
          };
          const healOrigin = { turnId: input.turnId, presetId: input.presetId };
          if (this.abortingAllCount > 0) {
            // `abortAll()` is in progress: never register or launch a new self-heal turn. The
            // turn was recorded completed on the promise of that retry, so settle it instead.
            void this.suppressSelfHeal(input.threadId, healOrigin, autoVerifyCtx.attempt);
          } else if (verifierTeardown) {
            this.scheduleSelfHealAfterTeardown(
              input.threadId,
              healOrigin,
              autoVerifyCtx.attempt,
              verifierTeardown,
              dispatchHeal,
            );
          } else {
            dispatchHeal();
          }
        } else {
          // Steer notes that never reached a tool boundary belong to *this* turn and become
          // front-of-queue follow-ups, and queued follow-ups dispatch (a failed turn does not
          // cancel them).
          this.turnQueueController.onTurnSettled(input.threadId, {
            turnId: input.turnId,
            stopped: false,
          });
        }
      }
    })();
  }
}

/**
 * Formats a pinned Side chat quote as the `> `-quoted block a first prompt starts with. Mirrors
 * `formatAnchoredPassageQuote` in `packages/ui/src/lib/passage-anchor.ts`, so the Side chat pane strips
 * the block from the first turn and shows only the prompt under the quote card.
 */
function formatSideChatQuoteBlock(quote: string): string {
  const lines = quote
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `${lines}\n\n`;
}
