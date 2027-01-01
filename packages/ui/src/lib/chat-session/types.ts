/** Normalized chat data: hydrated threads and turns, saved notes, side chat. Types and constants only. */
import type {
  ApprovalDecision,
  AutoVerifyStatus,
  ContextUsage,
  HydratedMessagePart,
  InlineShellRun,
  PermissionLevel,
  ReasoningEffort,
  ToolOutputRef,
} from '@usagii/shared';
import type { GenUiBlockState } from '../genui-store';
import type { PassageAnchor } from '../passage-anchor';

/** What the host bound a new-session draft's first thread to, when that was not the project root. */
export interface NewSessionCheckout {
  /** The branch the thread runs on (the new worktree's own branch). */
  readonly branch?: string;
  /** True when the thread got its own new worktree. */
  readonly worktree?: boolean;
}

/** The last thread a new-session draft created: its project, and its own branch / worktree if any. */
export interface NewSessionThreadRecord {
  /** The new-session draft it was sent from. */
  readonly draftKey?: string;
  readonly threadId: string;
  readonly projectId: string | null;
  readonly branch?: string;
  readonly worktree?: boolean;
}

/** Maximum hydrated threads kept warm in JS RAM (1 active + up to 2 MRU). */
export const HOT_THREAD_MRU_MAX = 3 as const;

export interface HydratedToolCall {
  readonly toolCallId: string;
  readonly title: string;
  readonly toolKind: string;
  readonly status: string;
  readonly summary?: string;
  /** Full tool output when persisted inline (display-only; never sent back as context). */
  readonly fullOutput?: string;
  /** Reference to a large tool output kept in the engine text-blob store; fetch lazily on expand. */
  readonly outputRef?: ToolOutputRef;
  readonly exitCode?: number;
}

/** What a turn did, in order: thinking, tool calls, and what the agent wrote in between and at the end. */
export type HydratedActivity =
  | {
      readonly kind: 'thought' | 'message';
      readonly id: string;
      readonly text: string;
      readonly createdAt?: number;
      /** When the last text was added, if any came after the first. */
      readonly updatedAt?: number;
    }
  | {
      /** A message the user sent while the turn ran, where the model got it. */
      readonly kind: 'steer';
      readonly id: string;
      /** The queued follow-up it was. */
      readonly itemId: string;
      readonly text: string;
      readonly createdAt?: number;
      readonly updatedAt?: undefined;
    }
  | (HydratedToolCall & {
      readonly kind: 'tool';
      readonly id: string;
      /** The first title, which for most harnesses is the tool's name; later ones describe the call. */
      readonly name?: string;
      readonly createdAt?: number;
      readonly updatedAt?: number;
      readonly paths?: readonly string[];
      readonly query?: string;
      readonly urls?: readonly string[];
      readonly command?: string;
      readonly description?: string;
      /** The subagent this call starts, and the model it runs on. */
      readonly agent?: string;
      readonly model?: string;
    });

export interface HydratedPlanEntry {
  readonly content: string;
  readonly status: string;
  readonly priority: string;
}

export interface HydratedApprovalEvent {
  readonly requestId: string;
  readonly toolCallId: string;
  readonly toolKey: string;
  readonly title: string;
  readonly toolKind: string;
  readonly decision?: ApprovalDecision;
  readonly reason?: string;
}

/** The handoff the engine recorded when the thread moved to another harness (`context_handoff`). */
export interface HydratedContextHandoff {
  readonly fromHarness: string | null;
  readonly toHarness: string | null;
  readonly fromModel: string | null;
  readonly toModel: string | null;
  readonly strategy: 'cache-prefix-reuse' | 'lean-snapshot-replay' | 'warm-session-delta';
  readonly snapshotTokens: number;
  readonly savedTokensEstimate: number;
}

/** A compaction checkpoint whose cut sits at the end of this turn (`context_compacted`). */
export interface HydratedCompaction {
  /** Tokens of history before the cut. */
  readonly sourceTokens: number;
  /** Tokens the compacted context keeps (system + tools + history; history holds the pins). */
  readonly keptTokens: number;
  /** Tokens kept word for word because they are pinned (plans, user pins). */
  readonly pinnedTokens: number;
  /** The checkpoint document the model now reads instead of the summarised turns. */
  readonly summaryMd?: string;
  /** True when the engine cut `summaryMd` to its size cap. */
  readonly summaryTruncated?: boolean;
  /** `stage1` = deterministic snapshot, `stage2` = utility-model summary. */
  readonly stage?: 'stage1' | 'stage2';
  /** `provider:model`, or `deterministic-snapshot`. */
  readonly modelUsed?: string;
  readonly failedModel?: string;
  /** True when the user started it with Compact. */
  readonly manual?: boolean;
}

export interface HydratedHandoffNotice {
  readonly packetId: string;
  readonly digest: string;
  readonly selectedCount: number;
  readonly omittedCount: number;
  readonly targetRoute: string;
  readonly targetHarnessId: string | null;
  readonly targetProviderId?: string | null;
}

/** Latest `auto_verify.result` receipt of one verification attempt (running → passed/failed). */
export interface HydratedAutoVerifyReceipt {
  readonly status: AutoVerifyStatus;
  readonly passed: boolean;
  readonly attempt: number;
  readonly maxRetries: number;
  readonly command: string;
  readonly summary: string;
  readonly willRetry?: boolean;
  readonly exitCode?: number | null;
  readonly durationMs?: number;
  /** The end of a failed command's output, with secrets removed. */
  readonly diagnostics?: string;
  /** When a check that still runs began. */
  readonly startedAt?: number;
}

export interface HydratedTurn {
  readonly turnId: string;
  readonly presetId: string;
  readonly presetVersion: number;
  readonly route: 'fake' | 'openrouter' | 'acp';
  readonly harnessId: string | null;
  readonly providerId?: string | null;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly reasoningDuration?: number;
  readonly model: string;
  readonly effort: ReasoningEffort | null;
  readonly permission: PermissionLevel | null;
  readonly prompt: string;
  /** The profile a shared session's turn was written in; left out for the open one. */
  readonly profile?: string;
  readonly parts: readonly HydratedMessagePart[];
  readonly assistantText: string;
  readonly thoughtText: string;
  readonly tools: readonly HydratedToolCall[];
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly approvals: readonly HydratedApprovalEvent[];
  /** `Stop` Auto-Verify receipts, one per verification attempt (absent on older turns). */
  readonly autoVerify?: readonly HydratedAutoVerifyReceipt[];
  readonly handoffs: readonly HydratedHandoffNotice[];
  /** Latest handoff recorded on this turn when the thread then moved to another harness. */
  readonly contextHandoff?: HydratedContextHandoff;
  /** Latest compaction whose cut ends at this turn. */
  readonly compaction?: HydratedCompaction;
  /** The engine's count of this turn's prompt by category (`context_usage`). */
  readonly contextUsage?: ContextUsage;
  readonly genUiBlocks?: readonly GenUiBlockState[];
  readonly unknownVariants: readonly string[];
  readonly status: 'open' | 'completed' | 'stopped';
  readonly needsReview: boolean;
  readonly reason: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly lastSeq: string;
  readonly byteEnd: number;
  /** UTF-8 length of `thoughtText`, when the fold already measured it. */
  readonly thoughtByteEnd?: number;
}

export interface HydratedThread {
  readonly threadId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly pinned: boolean;
  readonly turns: readonly HydratedTurn[];
  /** Finished inline shell runs journaled on this thread (thread-level `inline_shell_run` rows). */
  readonly shellRuns?: readonly InlineShellRun[];
}

export interface SavedNote {
  readonly id: string;
  readonly anchor: PassageAnchor;
  readonly createdAt: number;
}

export interface SideChatEntry {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface SideChatState {
  readonly open: boolean;
  readonly anchor: PassageAnchor | null;
  readonly entries: readonly SideChatEntry[];
}

/** A context compaction running on a thread, from `context.compaction.state`. */
export interface CompactionInProgress {
  /** True when started with Compact; false for background compaction after a turn. */
  readonly manual: boolean;
  readonly startedAt: number;
  /** The summary so far, while a utility model writes it; absent until the first part arrives. */
  readonly summaryMd?: string;
}

/** How long a `running` compaction stays shown without its settle push. */
export const COMPACTION_STALE_MS = 5 * 60_000;
