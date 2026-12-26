import {
  type Agent,
  type AhpEnvelope,
  type AhpErrorCode,
  type ApprovalDecision,
  AUTO_VERIFY_ROW_KIND,
  type AutoVerifyStatus,
  autoVerifyResultPayloadSchema,
  type BlobMediaType,
  BUILTIN_AGENTS,
  type ChatPermission,
  type ChecklistItem,
  COMPACTION_SUMMARY_MAX_CHARS,
  type CommittedRow,
  chatPermission,
  type HarnessModelChoice,
  type HarnessSummary,
  type HydratedMessagePart,
  type InlineShellRun,
  InlineShellRunSchema,
  type JsonPatchOp,
  modelIdSchema,
  type PendingApprovalItem,
  type PermissionLevel,
  permissionLevelSchema,
  type QueuedFollowUpItem,
  type ReasoningEffort,
  type RewindScope,
  reasoningEffortSchema,
  SafeJsonSchema,
  type SearchHitItem,
  type SendQueueMode,
  type SwitchReplayMode,
  type ThreadFilter,
  type ThreadListItem,
  type ToolOutputRef,
  toolOutputRefSchema,
  UiCapabilityTierSchema,
  UiSpecPatchWirePayloadSchema,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { AhpClient, AhpDispatchResult } from './ahp-client';
import {
  type ComposerPreferences,
  type ComposerRoute,
  type ComposerStoragePort,
  type ComposerTarget,
  composerTargetKey,
  createLocalStorageComposerPort,
  type HarnessPickerPreferences,
  readComposerPreferences,
  type SavedSessionModel,
} from './composer-preferences';
import { AppearanceIpcError, type ChatSessionIpc, type PayloadOf } from './engine-ipc';
import {
  applyLocalPatchesToBlock,
  applyUiActionResultToBlock,
  applyUiSpecPatchToBlock,
  applyUiTransportErrorToBlock,
  extractSubmittedComponentKey,
  type GenUiBlockState,
  mergeGenUiBlocks,
  readBlockStateAt,
} from './genui-store';
import { decodeImageDimensionsFromBase64 } from './image-dimensions';
import { trimMarkdownHighlightCache } from './markdown';
import {
  createDraftSaver,
  type DraftStorage,
  draftHasContent,
  fromSavedParts,
  type NewSessionDraft,
  toSavedParts,
} from './new-session-drafts';
import {
  jsonByteLength,
  MAX_OPS_PER_BATCH,
  OPENUI_VAR_SAVE_BUDGET_BYTES,
  packPatchBatches,
} from './openui-var-saver';
import {
  createOrderedDraft,
  type DraftPosition,
  draftTitle,
  failImageSlot,
  type OrderedDraftState,
  rememberAnnotations,
  reserveImageSlotAt,
  resolveImageSlot,
  toPlainPrompt,
  toWireParts,
} from './ordered-draft';
import { formatAnchoredPassageQuote, type PassageAnchor } from './passage-anchor';
import { createSyncedSignal } from './sync-signal';
import {
  clearThreadTitleOverride,
  fitThreadTitle,
  setThreadTitleOverride,
  threadTitleOverrides,
} from './thread-titles';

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

const SHARED_TEXT_ENCODER = new TextEncoder();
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

export type HydratedActivity =
  | {
      readonly kind: 'thought';
      readonly id: string;
      readonly text: string;
      readonly createdAt?: number;
      /** When the last text was added, if any came after the first. */
      readonly updatedAt?: number;
    }
  | (HydratedToolCall & {
      readonly kind: 'tool';
      readonly id: string;
      readonly createdAt?: number;
      readonly updatedAt?: number;
      readonly paths?: readonly string[];
      readonly query?: string;
      readonly urls?: readonly string[];
      readonly command?: string;
      readonly description?: string;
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
  readonly genUiBlocks?: readonly GenUiBlockState[];
  readonly unknownVariants: readonly string[];
  readonly status: 'open' | 'completed' | 'stopped';
  readonly needsReview: boolean;
  readonly reason: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly lastSeq: string;
  readonly byteEnd: number;
}

/** Applies local `/state` ops saved while a thread was closed to its hydrated GenUI blocks. */
function applyDeferredLiveOps(
  turns: readonly HydratedTurn[],
  deferred: readonly {
    readonly turnId: string;
    readonly blockId: string;
    readonly ops: readonly JsonPatchOp[];
  }[],
): HydratedTurn[] {
  return turns.map((turn) => {
    const entries = deferred.filter((entry) => entry.turnId === turn.turnId);
    if (entries.length === 0 || !turn.genUiBlocks) return turn;
    let blocks = turn.genUiBlocks;
    for (const entry of entries) {
      blocks = blocks.map((block) =>
        block.blockId === entry.blockId ? applyLocalPatchesToBlock(block, entry.ops) : block,
      );
    }
    return { ...turn, genUiBlocks: blocks };
  });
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

/** Persisted inline shell runs among a thread's rows; the last row per `runId` wins. */
export function parseShellRunRows(rows: readonly CommittedRow[]): InlineShellRun[] {
  const byId = new Map<string, InlineShellRun>();
  for (const row of rows) {
    if (row.kind !== 'inline_shell_run' || !row.payloadJson) continue;
    try {
      const parsed = InlineShellRunSchema.safeParse(JSON.parse(row.payloadJson));
      if (parsed.success) byId.set(parsed.data.runId, parsed.data);
    } catch {
      // A malformed row is skipped.
    }
  }
  return [...byId.values()];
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

export interface ChatSessionOptions {
  readonly pollIntervalMs?: number;
  readonly composerStorage?: ComposerStoragePort;
  /** Keeps unsent new sessions across restarts. Without it they last until the app closes. */
  readonly draftStorage?: DraftStorage;
  /**
   * AHP client (desktop). When live, stop, approvals, checklist toggles and AHP-expressible sends
   * go through AHP; v1 stays authoritative for snapshots, streamed text and checklist revisions,
   * and every other case falls back to v1.
   */
  readonly ahp?: AhpClient;
  /** The permission level of the open chat's project, when it sets its own. */
  readonly projectPermission?: () => PermissionLevel | null;
  /** The WSL distro the project of a new chat lives in; without `projectId`, the open chat's project. */
  readonly distro?: (projectId?: string | null) => string | null;
  /** The model new chats of a project start with, when it sets its own. */
  readonly projectModel?: (projectId: string) => HarnessModelChoice | null;
  /** The agents a chat can use. Omitted: Build and Ask. */
  readonly agents?: SessionAgents;
  /** Optional dynamic render mode resolver (`auto` vs `text-only` when visual responses are disabled). */
  readonly renderMode?: () => 'auto' | 'cards' | 'text-only';
  /**
   * Runs when sending a new-session draft creates its thread, before the first turn is sent, so the
   * host can bind the thread to the draft's project (its worktree root). `projectId` is null for the
   * Workspace draft.
   */
  readonly onNewSessionThreadCreated?: (
    threadId: string,
    projectId: string | null,
  ) => Promise<NewSessionCheckout | undefined> | NewSessionCheckout | undefined;
}

/** What a chat in this distro can use: only the distro's own copy counts. */
function harnessInDistro(harness: HarnessSummary, distro: string): HarnessSummary {
  const { endpointOnly: _onWindows, ...rest } = harness;
  const there = harness.wsl?.find((entry) => entry.distro.toLowerCase() === distro.toLowerCase());
  return {
    ...rest,
    availability: there?.availability ?? 'unavailable',
    blocker: there ? there.blocker : 'binary_not_found',
    verifiedVersion: there?.verifiedVersion ?? null,
    ...(there?.endpointOnly ? { endpointOnly: true as const } : {}),
  };
}

const AHP_GATE_DECISION: Readonly<
  Record<ApprovalDecision, 'allow' | 'deny' | 'allow_for_session'>
> = {
  allow_once: 'allow',
  reject_once: 'deny',
  allow_tool_in_thread: 'allow_for_session',
};

/** AHP rejection codes in the chat's existing error-code vocabulary. */
const AHP_ERROR_CODE: Readonly<Record<AhpErrorCode, string>> = {
  CONFLICT_STALE_ACTION: 'approval_stale',
  MUTEX_LOCKED: 'thread_busy',
  THREAD_NOT_FOUND: 'not_found',
  INVALID_PERMISSIONS: 'invalid_permissions',
  INTERNAL_ERROR: 'worker_failed',
};

const KNOWN_REFS = ['issue:42', 'pr:7', 'issue:1'] as const;
const NEW_DRAFT_KEY = '__new__';

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Truncates to at most `maxGraphemes` grapheme clusters, never splitting a surrogate pair,
 * ZWJ emoji sequence, flag, or combining cluster (unlike a UTF-16 `slice`).
 */
export function truncateToGraphemes(text: string, maxGraphemes: number): string {
  if (maxGraphemes <= 0) return '';
  let out = '';
  let count = 0;
  for (const part of graphemeSegmenter.segment(text)) {
    if (count >= maxGraphemes) break;
    out += part.segment;
    count += 1;
  }
  return out;
}

type ToolActivity = Extract<HydratedActivity, { kind: 'tool' }>;

const GENERIC_EXECUTE_TITLES = new Set([
  'shell',
  'bash',
  'sh',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
  'execute',
  'run',
]);

function isGenericToolTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_EXECUTE_TITLES.has(title.trim().toLowerCase());
}

function toolActivityMetadata(payload: Record<string, unknown>, previous?: ToolActivity) {
  const record = (value: unknown) =>
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() || undefined : undefined;
  const strings = (value: unknown) =>
    (Array.isArray(value) ? value : [value]).flatMap((entry) => text(entry) ?? []);
  const commandText = (value: unknown): string | undefined => {
    const direct = text(value);
    if (direct) return direct;
    if (Array.isArray(value)) {
      const joined = strings(value).join(' ').trim();
      return joined || undefined;
    }
    return undefined;
  };
  const input = record(payload.rawInput);
  const locations = Array.isArray(payload.locations)
    ? payload.locations.flatMap((location) => strings(record(location)?.path ?? location))
    : [];
  const paths = [
    ...new Set([
      ...locations,
      ...strings(payload.paths),
      ...strings(input?.path ?? input?.filePath ?? input?.paths),
    ]),
  ];
  const urls = [
    ...new Set([...strings(payload.urls), ...strings(input?.url), ...strings(input?.urls)]),
  ];
  return {
    paths: paths.length > 0 ? paths : previous?.paths,
    urls: urls.length > 0 ? urls : previous?.urls,
    query: text(payload.query) ?? text(input?.query) ?? previous?.query,
    command:
      text(payload.command) ??
      // Separate lookups, so an empty `command` cannot shadow a populated `cmd`/`script`.
      commandText(input?.command) ??
      commandText(input?.cmd) ??
      commandText(input?.script) ??
      previous?.command,
    description:
      text(payload.description) ??
      text(input?.description ?? input?.purpose ?? input?.reason) ??
      previous?.description,
  };
}

/** Folds committed journal rows into hydrated turns (exported for tests). */
/** `thread.send`'s prompt limit in UTF-8 bytes (see `turn-protocol.ts`). */
const THREAD_SEND_PROMPT_MAX_BYTES = USER_TURN_PROMPT_MAX_BYTES;
/** Attached sessions together, so one attachment can't fill the model's context by itself. */
const SESSION_CONTEXT_MAX_BYTES = 32_768;
const CONTEXT_SEPARATOR = '\n\n---\n\n';
const CONTEXT_HEADER = 'Context from the attached session "';

/** First line of an attached session's transcript, as the model reads it. */
export const sessionContextHeader = (title: string, refId: string): string =>
  `${CONTEXT_HEADER}${title}" (${refId}):\n\n`;

/** The person's own words: a sent prompt without the attached transcripts only the model needs. */
export function withoutSessionContext(prompt: string): string {
  const start = prompt.indexOf(`${CONTEXT_SEPARATOR}${CONTEXT_HEADER}`);
  return start < 0 ? prompt : prompt.slice(0, start);
}
/** Pages of 16 rows read from an attached session: far past any real session, still bounded. */
const ATTACHED_SESSION_MAX_PAGES = 4_096;
const CONTEXT_ELLIPSIS = '…';

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** The end of `text` that fits in `maxBytes` of UTF-8, cut on a character boundary. */
function utf8Tail(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  if (maxBytes <= 0) return '';
  let start = bytes.length - maxBytes;
  // Skip continuation bytes (10xxxxxx) so the cut lands at the start of a character.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  return new TextDecoder().decode(bytes.subarray(start));
}

/**
 * Appends attached-session transcripts to `prompt` so that the result stays within
 * {@link THREAD_SEND_PROMPT_MAX_BYTES}. The bytes the prompt leaves are shared out, shortest
 * transcript first, so a short one keeps all of it and the rest goes to the longer ones. A
 * transcript that doesn't fit whole keeps its newest end behind an ellipsis.
 */
export function fitSessionContext(
  prompt: string,
  sessions: readonly { readonly header: string; readonly transcript: string }[],
): string {
  if (sessions.length === 0) return prompt;
  const fixed =
    utf8Length(prompt) +
    sessions.reduce(
      (sum, s) =>
        sum + utf8Length(CONTEXT_SEPARATOR) + utf8Length(s.header) + utf8Length(CONTEXT_ELLIPSIS),
      0,
    );
  let left = Math.min(THREAD_SEND_PROMPT_MAX_BYTES - fixed, SESSION_CONTEXT_MAX_BYTES);
  if (left <= 0) return prompt;
  const sizes = sessions.map((s) => utf8Length(s.transcript));
  const budget = new Array<number>(sessions.length).fill(0);
  const order = sizes.map((_, i) => i).sort((a, b) => (sizes[a] ?? 0) - (sizes[b] ?? 0));
  order.forEach((index, position) => {
    const share = Math.floor(left / (order.length - position));
    const given = Math.min(sizes[index] ?? 0, share);
    budget[index] = given;
    left -= given;
  });
  const blocks = sessions
    .map((s, i) => {
      const room = budget[i] ?? 0;
      const body =
        (sizes[i] ?? 0) <= room
          ? s.transcript
          : `${CONTEXT_ELLIPSIS}${utf8Tail(s.transcript, room)}`;
      return body.length > CONTEXT_ELLIPSIS.length ? `${s.header}${body}` : '';
    })
    .filter(Boolean);
  if (blocks.length === 0) return prompt;
  const result = `${prompt}${CONTEXT_SEPARATOR}${blocks.join(CONTEXT_SEPARATOR)}`;
  return utf8Length(result) <= THREAD_SEND_PROMPT_MAX_BYTES ? result : prompt;
}

/** The block with its pending-revision lock released. */
/**
 * Drops copies of one block stored under turn keys other than `keepTurnId`. A block edited while
 * its thread was not open is first stored under the editing turn; once its owner is known, every
 * writer keeps exactly one live entry, so no update lands on a copy that is not displayed.
 */
function withoutLiveAliases(
  byTurn: Record<string, readonly GenUiBlockState[]>,
  keepTurnId: string,
  threadId: string,
  blockId: string,
): Record<string, readonly GenUiBlockState[]> {
  let next = byTurn;
  for (const [turnKey, list] of Object.entries(byTurn)) {
    if (turnKey === keepTurnId) continue;
    if (!list.some((b) => b.blockId === blockId && b.threadId === threadId)) continue;
    if (next === byTurn) next = { ...byTurn };
    next[turnKey] = list.filter((b) => !(b.blockId === blockId && b.threadId === threadId));
  }
  return next;
}

function withoutRevision(block: GenUiBlockState): GenUiBlockState {
  if (block.revisingTurnId === undefined) return block;
  const { revisingTurnId: _released, ...rest } = block;
  return rest;
}

const nonNegative = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const idOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** Reads a `handoff_event` row's `context_handoff` payload; anything malformed reads as none. */
function readContextHandoff(payload: Record<string, unknown>): HydratedContextHandoff | null {
  if (!payload || typeof payload !== 'object' || payload.kind !== 'context_handoff') return null;
  const handoff = payload.handoff;
  if (!handoff || typeof handoff !== 'object') return null;
  const h = handoff as Record<string, unknown>;
  const strategy = h.strategy;
  if (
    strategy !== 'cache-prefix-reuse' &&
    strategy !== 'lean-snapshot-replay' &&
    strategy !== 'warm-session-delta'
  ) {
    return null;
  }
  return {
    fromHarness: idOrNull(h.fromHarness),
    toHarness: idOrNull(h.toHarness),
    fromModel: idOrNull(h.fromModel),
    toModel: idOrNull(h.toModel),
    strategy,
    snapshotTokens: nonNegative(h.snapshotTokens),
    savedTokensEstimate: nonNegative(h.savedTokensEstimate),
  };
}

/** Reads a `context_compacted` row; anything malformed reads as none. */
function readCompaction(payload: Record<string, unknown>): HydratedCompaction | null {
  if (!payload || typeof payload !== 'object' || payload.kind !== 'context_compacted') return null;
  const tokens = payload.tokens;
  if (!tokens || typeof tokens !== 'object') return null;
  const tk = tokens as Record<string, unknown>;
  return {
    sourceTokens: nonNegative(payload.sourceTokens),
    // `history` is the whole checkpoint, which already holds the pinned verbatim section, so
    // `pinned` is not added again.
    keptTokens: nonNegative(tk.system) + nonNegative(tk.tools) + nonNegative(tk.history),
    pinnedTokens: nonNegative(tk.pinned),
    ...(typeof payload.summaryMd === 'string' && payload.summaryMd.trim().length > 0
      ? { summaryMd: payload.summaryMd.slice(0, COMPACTION_SUMMARY_MAX_CHARS) }
      : {}),
    ...(payload.summaryTruncated === true ? { summaryTruncated: true } : {}),
    ...(payload.stage === 'stage1' || payload.stage === 'stage2' ? { stage: payload.stage } : {}),
    ...(typeof payload.modelUsed === 'string' && payload.modelUsed.length > 0
      ? { modelUsed: payload.modelUsed.slice(0, 256) }
      : {}),
    ...(typeof payload.failedModel === 'string' && payload.failedModel.length > 0
      ? { failedModel: payload.failedModel.slice(0, 256) }
      : {}),
    ...(typeof payload.manual === 'boolean' ? { manual: payload.manual } : {}),
  };
}

export function parseRowsIntoTurns(
  rows: readonly CommittedRow[],
  partsByTurn: ReadonlyMap<string, readonly HydratedMessagePart[]>,
  threadId = '',
): HydratedTurn[] {
  interface MutableTurn {
    turnId: string;
    presetId: string;
    presetVersion: number;
    route: 'fake' | 'openrouter' | 'acp';
    harnessId: string | null;
    providerId: string | null;
    startedAt?: number;
    endedAt?: number;
    firstThoughtAt?: number;
    lastThoughtAt?: number;
    firstTextAt?: number;
    lastActivityId?: string;
    model: string;
    effort: ReasoningEffort | null;
    permission: PermissionLevel | null;
    prompt: string;
    profile?: string;
    textChunks: Array<{ startByte: number; text: string }>;
    thoughtChunks: Array<{ startByte: number; text: string }>;
    toolOrder: string[];
    tools: Map<string, HydratedToolCall>;
    activity: Map<string, HydratedActivity>;
    plan: HydratedPlanEntry[];
    approvalOrder: string[];
    approvals: Map<string, HydratedApprovalEvent>;
    autoVerify: Map<number, HydratedAutoVerifyReceipt>;
    handoffs: HydratedHandoffNotice[];
    contextHandoff?: HydratedContextHandoff;
    compaction?: HydratedCompaction;
    genUiOrder: string[];
    genUiBlocks: Map<string, GenUiBlockState>;
    unknownVariants: string[];
    status: 'open' | 'completed' | 'stopped';
    needsReview: boolean;
    reason: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    lastSeq: string;
  }

  const order: string[] = [];
  const map = new Map<string, MutableTurn>();
  const genUiOwnerTurn = new Map<string, string>();

  for (const row of rows) {
    const turnId = row.turnId;
    if (!turnId || !row.kind) continue;

    let payload: Record<string, unknown> = {};
    if (row.payloadJson) {
      try {
        payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      } catch {
        payload = {};
      }
    }

    if (row.kind === 'turn.started') {
      const agent = (payload.agent ?? {}) as {
        route?: string;
        model?: string;
        harnessId?: string | null;
        providerId?: unknown;
        effort?: unknown;
        permission?: unknown;
      };
      const effort = reasoningEffortSchema.safeParse(agent.effort);
      const permission = permissionLevelSchema.safeParse(agent.permission);
      const existing = map.get(turnId);
      if (!existing) {
        order.push(turnId);
      }
      const nextRoute: 'fake' | 'openrouter' | 'acp' =
        agent.route === 'acp' ? 'acp' : agent.route === 'openrouter' ? 'openrouter' : 'fake';
      map.set(turnId, {
        turnId,
        presetId: row.presetId ?? 'builder',
        presetVersion: row.presetVersion ?? 1,
        route: nextRoute,
        harnessId: typeof agent.harnessId === 'string' ? agent.harnessId : null,
        providerId: typeof agent.providerId === 'string' ? agent.providerId : null,
        startedAt: row.createdAt,
        model: typeof agent.model === 'string' ? agent.model : 'fake-v1',
        effort: effort.success ? effort.data : null,
        permission: permission.success ? permission.data : null,
        prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
        ...(typeof payload.profile === 'string' ? { profile: payload.profile } : {}),
        textChunks: existing?.textChunks ?? [],
        thoughtChunks: existing?.thoughtChunks ?? [],
        toolOrder: existing?.toolOrder ?? [],
        tools: existing?.tools ?? new Map(),
        activity: existing?.activity ?? new Map(),
        plan: existing?.plan ?? [],
        approvalOrder: existing?.approvalOrder ?? [],
        approvals: existing?.approvals ?? new Map(),
        autoVerify: existing?.autoVerify ?? new Map(),
        handoffs: existing?.handoffs ?? [],
        ...(existing?.contextHandoff ? { contextHandoff: existing.contextHandoff } : {}),
        ...(existing?.compaction ? { compaction: existing.compaction } : {}),
        genUiOrder: existing?.genUiOrder ?? [],
        genUiBlocks: existing?.genUiBlocks ?? new Map(),
        unknownVariants: existing?.unknownVariants ?? [],
        status: existing?.status ?? 'open',
        needsReview: existing?.needsReview ?? false,
        reason: existing?.reason ?? null,
        errorCode: existing?.errorCode ?? null,
        errorMessage: existing?.errorMessage ?? null,
        lastSeq: row.seq,
      });
      continue;
    }

    const turn = map.get(turnId);
    if (!turn) continue;
    turn.lastSeq = row.seq;

    if (row.kind === 'text.range') {
      const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
      const text = typeof payload.text === 'string' ? payload.text : '';
      turn.textChunks.push({ startByte, text });
      if (text && row.createdAt !== undefined) {
        turn.firstTextAt ??= row.createdAt;
      }
    } else if (row.kind === 'thought.range') {
      const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
      const text = typeof payload.text === 'string' ? payload.text : '';
      turn.thoughtChunks.push({ startByte, text });
      if (text) {
        const prev = turn.lastActivityId ? turn.activity.get(turn.lastActivityId) : undefined;
        if (prev?.kind === 'thought') {
          turn.activity.set(prev.id, {
            ...prev,
            text: prev.text + text,
            ...(row.createdAt === undefined ? {} : { updatedAt: row.createdAt }),
          });
        } else {
          const id = `thought:${row.seq}`;
          turn.activity.set(id, { kind: 'thought', id, text, createdAt: row.createdAt });
          turn.lastActivityId = id;
        }
      }
      if (text && row.createdAt !== undefined) {
        turn.firstThoughtAt ??= row.createdAt;
        turn.lastThoughtAt = row.createdAt;
      }
    } else if (row.kind === 'tool.call' || row.kind === 'tool.update') {
      const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
      if (!toolCallId) continue;
      const id = `tool:${toolCallId}`;
      const previous = turn.activity.get(id);
      const previousTool = previous?.kind === 'tool' ? previous : undefined;
      const prev = turn.tools.get(toolCallId);
      if (!prev) turn.toolOrder.push(toolCallId);
      const nextTitle =
        typeof payload.title === 'string' && payload.title.trim().length > 0
          ? !prev?.title || !isGenericToolTitle(payload.title) || isGenericToolTitle(prev.title)
            ? payload.title.trim()
            : prev.title
          : (prev?.title ?? toolCallId);
      const incomingOutput =
        typeof payload.output === 'string' && payload.output.length > 0
          ? payload.output
          : undefined;
      const outputRefParsed = toolOutputRefSchema.safeParse(payload.outputRef);
      const incomingOutputRef = outputRefParsed.success ? outputRefParsed.data : undefined;
      const tool: HydratedToolCall = {
        toolCallId,
        title: nextTitle,
        toolKind:
          typeof payload.toolKind === 'string' ? payload.toolKind : (prev?.toolKind ?? 'other'),
        status:
          typeof payload.status === 'string'
            ? payload.status
            : (prev?.status ?? (row.kind === 'tool.call' ? 'pending' : 'in_progress')),
        summary: typeof payload.summary === 'string' ? payload.summary : prev?.summary,
        // Inline output supersedes any earlier ref; a new ref supersedes earlier inline output.
        // A later update carrying neither keeps the previous full output/ref (old payloads
        // without either field simply leave both undefined).
        ...(incomingOutput !== undefined
          ? { fullOutput: incomingOutput }
          : incomingOutputRef
            ? {}
            : prev?.fullOutput
              ? { fullOutput: prev.fullOutput }
              : {}),
        ...(incomingOutputRef
          ? { outputRef: incomingOutputRef }
          : incomingOutput !== undefined
            ? {}
            : prev?.outputRef
              ? { outputRef: prev.outputRef }
              : {}),
        exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : prev?.exitCode,
      };
      turn.tools.set(toolCallId, tool);
      turn.activity.set(id, {
        ...tool,
        ...toolActivityMetadata(payload, previousTool),
        kind: 'tool',
        id,
        createdAt:
          previousTool?.createdAt ?? (row.kind === 'tool.call' ? row.createdAt : undefined),
        updatedAt: row.createdAt ?? previousTool?.updatedAt,
      });
      turn.lastActivityId = id;
    } else if (row.kind === AUTO_VERIFY_ROW_KIND) {
      const parsed = autoVerifyResultPayloadSchema.safeParse(payload);
      if (parsed.success) {
        const r = parsed.data;
        turn.autoVerify.set(r.attempt, {
          status: r.status,
          passed: r.passed,
          attempt: r.attempt,
          maxRetries: r.maxRetries,
          command: r.command,
          summary: r.summary,
          ...(r.willRetry !== undefined ? { willRetry: r.willRetry } : {}),
          ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}),
          ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
          ...(r.diagnostics !== undefined ? { diagnostics: r.diagnostics } : {}),
          ...(r.status === 'running' && row.createdAt !== undefined
            ? { startedAt: row.createdAt }
            : {}),
        });
      }
    } else if (row.kind === 'plan.update' && Array.isArray(payload.entries)) {
      turn.plan = payload.entries
        .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
        .map((e) => ({
          content: typeof e.content === 'string' ? e.content : '',
          status: typeof e.status === 'string' ? e.status : 'pending',
          priority: typeof e.priority === 'string' ? e.priority : 'medium',
        }))
        .filter((e) => e.content.length > 0);
    } else if (row.kind === 'approval.requested') {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      if (!requestId) continue;
      if (!turn.approvals.has(requestId)) {
        turn.approvalOrder.push(requestId);
      }
      const existing = turn.approvals.get(requestId);
      turn.approvals.set(requestId, {
        requestId,
        toolCallId: typeof payload.toolCallId === 'string' ? payload.toolCallId : '',
        toolKey: typeof payload.toolKey === 'string' ? payload.toolKey : '',
        title: typeof payload.title === 'string' ? payload.title : requestId,
        toolKind: typeof payload.toolKind === 'string' ? payload.toolKind : 'other',
        decision: existing?.decision,
        reason: existing?.reason,
      });
    } else if (row.kind === 'approval.resolved') {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      if (!requestId) continue;
      if (!turn.approvals.has(requestId)) {
        turn.approvalOrder.push(requestId);
      }
      const existing = turn.approvals.get(requestId);
      const dec = payload.decision;
      const validDecision: ApprovalDecision | undefined =
        dec === 'allow_once' || dec === 'allow_tool_in_thread' || dec === 'reject_once'
          ? dec
          : undefined;
      turn.approvals.set(requestId, {
        requestId,
        toolCallId: existing?.toolCallId ?? '',
        toolKey: existing?.toolKey ?? '',
        title: existing?.title ?? requestId,
        toolKind: existing?.toolKind ?? 'other',
        decision: validDecision,
        reason: typeof payload.reason === 'string' ? payload.reason : undefined,
      });
    } else if (row.kind === 'handoff.packet') {
      const packetId = typeof payload.packetId === 'string' ? payload.packetId : '';
      if (!packetId) continue;
      turn.handoffs.push({
        packetId,
        digest: typeof payload.digest === 'string' ? payload.digest : '',
        selectedCount: typeof payload.selectedCount === 'number' ? payload.selectedCount : 0,
        omittedCount: typeof payload.omittedCount === 'number' ? payload.omittedCount : 0,
        targetRoute: typeof payload.targetRoute === 'string' ? payload.targetRoute : 'acp',
        targetHarnessId:
          typeof payload.targetHarnessId === 'string' ? payload.targetHarnessId : null,
      });
    } else if (row.kind === 'handoff_event') {
      const handoff = readContextHandoff(payload);
      if (handoff) turn.contextHandoff = handoff;
    } else if (row.kind === 'context_compacted') {
      const compaction = readCompaction(payload);
      if (compaction) turn.compaction = compaction;
    } else if (row.kind === 'acp.unknown') {
      const variant = typeof payload.variant === 'string' ? payload.variant : 'unknown';
      turn.unknownVariants.push(variant);
    } else if (row.kind === 'ui.spec_patch') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const tierCheck = UiCapabilityTierSchema.safeParse(payload.sourceTier);
      const parsedWire = UiSpecPatchWirePayloadSchema.safeParse({
        threadId: threadId || '00000000-0000-4000-8000-000000000000',
        turnId,
        blockId,
        sourceTier: tierCheck.success ? tierCheck.data : 'frontier-spec',
        patches: Array.isArray(payload.patches) ? payload.patches : [],
        isComplete: payload.isComplete !== false,
      });
      if (parsedWire.success) {
        const ownerTurnId = genUiOwnerTurn.get(blockId) ?? turnId;
        const ownerTurn = map.get(ownerTurnId) ?? turn;
        if (!ownerTurn.genUiBlocks.has(blockId)) {
          ownerTurn.genUiOrder.push(blockId);
          genUiOwnerTurn.set(blockId, ownerTurn.turnId);
        }
        ownerTurn.genUiBlocks.set(
          blockId,
          applyUiSpecPatchToBlock(ownerTurn.genUiBlocks.get(blockId), {
            ...parsedWire.data,
            turnId: ownerTurn.turnId,
            threadId,
          }),
        );
      }
    } else if (row.kind === 'ui.action_result') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const existing = blockId ? turn.genUiBlocks.get(blockId) : undefined;
      if (existing && payload.status === 'ok') {
        turn.genUiBlocks.set(
          blockId,
          applyUiActionResultToBlock(
            existing,
            {
              threadId,
              turnId,
              blockId,
              actionId: typeof payload.actionId === 'string' ? payload.actionId : 'hydrated',
              status: 'ok',
            },
            payload.submittedValue,
          ),
        );
      }
    } else if (row.kind === 'turn.ended') {
      turn.endedAt = row.createdAt;
      const status = payload.status;
      turn.status = status === 'stopped' ? 'stopped' : 'completed';
      turn.needsReview = Boolean(payload.needsReview);
      turn.reason = typeof payload.reason === 'string' ? payload.reason : null;
      turn.errorCode = typeof payload.errorCode === 'string' ? payload.errorCode : null;
      turn.errorMessage = typeof payload.errorMessage === 'string' ? payload.errorMessage : null;
    }
  }

  const encoder = new TextEncoder();
  return order.map((turnId) => {
    const t = map.get(turnId);
    if (!t) {
      throw new Error('unreachable');
    }
    const sortedText = [...t.textChunks].sort((a, b) => a.startByte - b.startByte);
    const assistantText = sortedText.map((c) => c.text).join('');
    const sortedThought = [...t.thoughtChunks].sort((a, b) => a.startByte - b.startByte);
    const thoughtText = sortedThought.map((c) => c.text).join('');
    const tools = t.toolOrder
      .map((id) => t.tools.get(id))
      .filter((item): item is HydratedToolCall => item !== undefined);
    const approvals = t.approvalOrder
      .map((id) => t.approvals.get(id))
      .filter((item): item is HydratedApprovalEvent => item !== undefined);
    let reasoningDuration: number | undefined;
    if (t.firstThoughtAt !== undefined) {
      if (t.lastThoughtAt !== undefined && t.lastThoughtAt > t.firstThoughtAt) {
        reasoningDuration = t.lastThoughtAt - t.firstThoughtAt;
      } else if (
        t.firstTextAt !== undefined &&
        t.startedAt !== undefined &&
        t.firstTextAt > t.startedAt
      ) {
        reasoningDuration = t.firstTextAt - t.startedAt;
      } else if (
        t.lastThoughtAt !== undefined &&
        t.startedAt !== undefined &&
        t.lastThoughtAt > t.startedAt
      ) {
        reasoningDuration = t.lastThoughtAt - t.startedAt;
      } else if (t.endedAt !== undefined && t.startedAt !== undefined && t.endedAt > t.startedAt) {
        reasoningDuration = t.endedAt - t.startedAt;
      }
    }
    return {
      turnId: t.turnId,
      presetId: t.presetId,
      presetVersion: t.presetVersion,
      route: t.route,
      harnessId: t.harnessId,
      providerId: t.providerId,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      reasoningDuration,
      model: t.model,
      effort: t.effort,
      permission: t.permission,
      prompt: t.prompt,
      ...(t.profile === undefined ? {} : { profile: t.profile }),
      parts: partsByTurn.get(t.turnId) ?? [],
      assistantText,
      thoughtText,
      tools,
      activity: [...t.activity.values()],
      plan: t.plan,
      approvals,
      ...(t.autoVerify.size > 0
        ? { autoVerify: [...t.autoVerify.values()].sort((a, b) => a.attempt - b.attempt) }
        : {}),
      handoffs: t.handoffs,
      ...(t.contextHandoff ? { contextHandoff: t.contextHandoff } : {}),
      ...(t.compaction ? { compaction: t.compaction } : {}),
      genUiBlocks: t.genUiOrder
        .map((id) => t.genUiBlocks.get(id))
        .filter((item): item is GenUiBlockState => item !== undefined),
      unknownVariants: t.unknownVariants,
      status: t.status,
      needsReview: t.needsReview,
      reason: t.reason,
      errorCode: t.errorCode,
      errorMessage: t.errorMessage,
      lastSeq: t.lastSeq,
      byteEnd: encoder.encode(assistantText).length,
    };
  });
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

/** Where a chat session gets its agents from. */
export interface SessionAgents {
  /** Every agent, also those not in the menu. */
  readonly all: () => readonly Agent[];
  /** The menu of the open chat's project. */
  readonly menu: () => readonly Agent[];
  /** The agent new sessions of a project start with; without `projectId`, the open chat's project. */
  readonly start: (projectId?: string | null) => string;
}

/** Sessions per request; the most the engine hands out at once. */
const THREAD_PAGE_SIZE = 128;

export interface ChatSession {
  readonly threads: Accessor<readonly ThreadListItem[]>;
  readonly filter: Accessor<ThreadFilter>;
  readonly activeThreadId: Accessor<string | null>;
  readonly activeThread: Accessor<HydratedThread | null>;
  readonly streamingTextByTurn: Accessor<Readonly<Record<string, string>>>;
  readonly streamingReasoningByTurn?: Accessor<Readonly<Record<string, string>>>;
  readonly searchQuery: Accessor<string>;
  readonly searchHits: Accessor<readonly SearchHitItem[]>;
  readonly preset: Accessor<string>;
  readonly setPreset: (preset: string) => void;
  /** The agents in this chat's menu, with the one it uses. */
  readonly agents?: Accessor<readonly Agent[]>;
  readonly route: Accessor<ComposerRoute>;
  readonly setRoute: (route: ComposerRoute) => void;
  readonly harnesses: Accessor<readonly HarnessSummary[]>;
  readonly harnessPicker: Accessor<HarnessPickerPreferences>;
  readonly setHarnessPicker: (preferences: HarnessPickerPreferences) => void;
  readonly selectedHarnessId: Accessor<string | null>;
  readonly setSelectedHarnessId: (harnessId: string | null) => void;
  readonly modelId: Accessor<string | null>;
  readonly setModelId: (modelId: string | null, target?: ComposerTarget) => void;
  /** Custom endpoint of the chosen model on the current target; null = built-in default. */
  readonly providerId: Accessor<string | null>;
  /** Chooses a model and the endpoint it belongs to in one step (D7). */
  readonly setModelSelection: (
    selection: { readonly modelId: string | null; readonly providerId?: string | null },
    target?: ComposerTarget,
  ) => void;
  /** Optional explicit default model/target for newly created sessions (null = use last used). */
  readonly defaultNewSession?: Accessor<SavedSessionModel | null>;
  readonly setDefaultNewSession?: (next: SavedSessionModel | null) => void;
  readonly effort: Accessor<ReasoningEffort>;
  readonly setEffort: (effort: ReasoningEffort) => void;
  /** The open chat's level; `null` asks on writes. */
  readonly permission: Accessor<PermissionLevel | null>;
  /** Changes this chat only. */
  readonly setPermission: (permission: PermissionLevel | null) => void;
  /** What new sessions start with, whatever the open chat or its project says. */
  readonly appPermission?: Accessor<PermissionLevel | null>;
  readonly setAppPermission?: (permission: ChatPermission) => void;
  /** What new sessions start with when their project does not set a model. */
  readonly appModel?: Accessor<HarnessModelChoice | null>;
  readonly isLocalFavorite: (modelId: string, target?: ComposerTarget) => boolean;
  readonly setLocalFavorite: (modelId: string, favorite: boolean, target?: ComposerTarget) => void;
  readonly pendingApprovals: Accessor<readonly PendingApprovalItem[]>;
  /**
   * Re-reads `approval.list` for `threadId` (default: the active thread) and updates
   * `pendingApprovals` when it is still active. For approvals that open without a running turn
   * (user `/spawn:` dispatches), which no AHP gate event announces.
   */
  readonly refreshApprovals: (threadId?: string) => Promise<void>;
  readonly lastHandoff: Accessor<PayloadOf<'harness.switched'> | null>;
  readonly switchReplayOverride: Accessor<SwitchReplayMode | null>;
  readonly setSwitchReplayOverride: (mode: SwitchReplayMode | null) => void;
  readonly currentDraft: Accessor<OrderedDraftState>;
  readonly checklistTurnId: Accessor<string | null>;
  readonly checklistItems: Accessor<readonly ChecklistItem[]>;
  readonly checklistStale: Accessor<boolean>;
  readonly attachments: Accessor<Readonly<Record<string, PayloadOf<'attachment.result'>>>>;
  readonly notes: Accessor<readonly SavedNote[]>;
  readonly highlightedAnchor: Accessor<PassageAnchor | null>;
  readonly thumbsUp: Accessor<Readonly<Record<string, boolean>>>;
  readonly sideChat: Accessor<SideChatState>;
  readonly errorCode: Accessor<string | null>;
  readonly load: () => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly refreshHarnesses: () => Promise<void>;
  readonly switchThreadHarness: (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ) => Promise<boolean>;
  readonly respondToApproval: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  readonly setThreadWorktree: (rootPath: string) => Promise<boolean>;
  readonly setFilter: (next: ThreadFilter) => Promise<void>;
  readonly createAndOpenThread: (title: string) => Promise<string | null>;
  /**
   * Opens a blank new-session draft in a project (null or omitted: the Workspace, no project). A
   * draft with anything in it is kept and stays in `newSessionDrafts`. The thread is created when
   * the first message is sent.
   */
  readonly startNewSession: (projectId?: string | null) => void;
  /**
   * The new-session drafts with words or attachments in them, newest first. Erasing or sending one
   * takes it out. Optional for test doubles.
   */
  readonly newSessionDrafts?: Accessor<readonly NewSessionDraft[]>;
  /** Goes back to one of `newSessionDrafts`; a no-op when it is gone. */
  readonly openNewSessionDraft?: (id: string) => void;
  /** The new-session draft the composer shows; null while a thread is open. */
  readonly openDraftId?: Accessor<string | null>;
  /**
   * Writes waiting draft changes now, and loads the saved drafts if that has not worked yet. Run it
   * before the app closes and after the engine comes back.
   */
  readonly syncDrafts?: () => Promise<void>;
  /** The project whose new-session draft is open while no thread is (null: the Workspace). */
  readonly newSessionProjectId?: () => string | null;
  /**
   * Moves the open new-session draft to another project (null: the Workspace), carrying what is
   * typed. Drafts already in that project are left alone. No-op while a thread is open. Optional
   * for test doubles.
   */
  readonly retargetNewSession?: (projectId: string | null) => void;
  /**
   * Called after a project is removed: its new-session drafts can no longer start a turn there, so
   * if one is open a blank Workspace draft opens instead. The drafts stay with the project (never
   * moved or sent elsewhere), so they are back if the same folder is added again. Returns `kept`
   * when any had content, or `empty`. Optional for test doubles.
   */
  readonly releaseProjectDraft?: (projectId: string) => 'kept' | 'empty';
  /** The last thread a new-session draft created, with the draft's project; null until one is. */
  readonly lastNewSessionThread?: () => NewSessionThreadRecord | null;
  readonly selectThread: (threadId: string) => Promise<void>;
  /** Evicts cold hydrated threads beyond the 1+2 MRU budget and trims Markdown highlight caches. */
  readonly evictColdThreads?: (keepMax?: number) => number;
  /** Currently hydrated thread IDs kept in the JS MRU cache (ordered oldest -> newest). */
  readonly hotThreadIds?: () => readonly string[];
  /**
   * Renames a session: shows at once, then locks the title in the engine. A rename the engine did
   * not take stays stored on this device and is sent again at the next start.
   */
  readonly renameThread?: (threadId: string, title: string) => Promise<void>;
  readonly archiveThread: (threadId: string, archived: boolean) => Promise<void>;
  /**
   * Deletes a session for good (the engine hides it from every list). Resolves false when it could
   * not be deleted, for example while a turn runs (`thread_busy`). Optional for test doubles.
   */
  /** Deletes a session. `homeProjectId` is its project, where a blank new-session draft opens if it was open. */
  readonly deleteThread?: (threadId: string, homeProjectId?: string | null) => Promise<boolean>;
  readonly pinThread: (threadId: string, pinned: boolean) => Promise<void>;
  readonly search: (query: string) => Promise<void>;
  readonly jumpToSearchHit: (hit: SearchHitItem) => Promise<void>;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  /** The composer's caret in the current draft, so attachments from elsewhere go in there. */
  readonly draftCaret?: Accessor<DraftPosition | undefined>;
  readonly setDraftCaret?: (pos: DraftPosition | undefined) => void;
  /**
   * Updates the draft of a specific thread (`null` = the no-thread draft). Async flows resolve the
   * thread before awaiting and write back here, so a thread switch mid-flight never edits the
   * wrong draft. Optional so lightweight test doubles can omit it (callers fall back).
   */
  readonly updateDraftForThread?: (
    threadId: string | null,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  /**
   * Opaque key of the draft the composer shows now (a thread's, or a new session's). An async flow captures it before awaiting and writes back through
   * `updateDraftForKey` / `attachImageAsync({ draftKey })`, so a switch mid-flight never edits
   * the wrong draft. Optional so lightweight test doubles can omit it.
   */
  readonly currentDraftKey?: () => string;
  /**
   * Updates the draft under a key from `currentDraftKey`; does nothing and returns false when that
   * draft is gone (its session was deleted). Optional for test doubles.
   */
  readonly updateDraftForKey?: (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => boolean;
  /**
   * Reserves an image slot and resolves it once the bytes are stored. `draftKey` (from
   * `currentDraftKey`) targets that draft, and nothing is attached when it is gone; without it
   * the slot goes in the current draft.
   */
  readonly attachImageAsync: (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
    readonly draftKey?: string;
  }) => Promise<void>;
  readonly sendCurrentDraft: (
    effortOverride?: ReasoningEffort,
  ) => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
  /**
   * Sends while a turn runs. `draft` adds its attachments; pictures can't join a running turn, so a
   * steer with one is queued as the next message instead.
   */
  readonly sendMidStream: (
    mode: SendQueueMode,
    prompt: string,
    draft?: OrderedDraftState,
  ) => Promise<boolean>;
  readonly queuedItems: () => readonly QueuedFollowUpItem[];
  /** Set while the active thread's context is being compacted; null otherwise. */
  readonly compactionInProgress: () => CompactionInProgress | null;
  /**
   * `threadId` pins the thread captured when the rewind was requested, so a thread switch while
   * the confirm is open can never send one thread's turn id to another. Defaults to the active one.
   */
  readonly rewindTurn: (
    turnId: string,
    scope?: RewindScope,
    threadId?: string,
  ) => Promise<PayloadOf<'turn.rewind.result'> | null>;
  readonly listQueue: (threadId?: string) => Promise<readonly QueuedFollowUpItem[]>;
  /**
   * Resolves false when the item was already gone (dispatched/cancelled) or the call failed.
   * `threadId` (the item's own thread) defaults to the active thread.
   */
  readonly cancelQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  /** Resolves false when the item was already gone or the call failed. */
  readonly promoteQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  readonly stopActiveTurn: (turnId: string) => Promise<void>;
  readonly retryTurn: (turnId: string) => Promise<void>;
  readonly splitFromTurn: (turnId: string, caretByte: number) => Promise<void>;
  readonly toggleChecklistItem: (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ) => Promise<void>;
  readonly refreshChecklist: () => Promise<void>;
  readonly refreshAttachments: (threadId?: string) => Promise<void>;
  readonly grantAttachment: (refId: string) => Promise<void>;
  readonly revokeAttachment: (refId: string) => Promise<void>;
  readonly commentOnPassage: (anchor: PassageAnchor) => void;
  readonly addPassageToNotes: (anchor: PassageAnchor) => void;
  readonly togglePassageThumbsUp: (messageId: string) => void;
  readonly jumpToNote: (note: SavedNote) => Promise<void>;
  /**
   * Lazily fetches the full output behind a tool step's `outputRef` (text blob). Resolves
   * `undefined` when the engine/IPC cannot serve it; callers keep showing `summary`.
   */
  readonly fetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
  /** A sent picture as a `data:` URL; `undefined` when it can't be read. */
  readonly readImage?: (digest: string) => Promise<string | undefined>;
  readonly openSideChat: (anchor: PassageAnchor) => void;
  readonly hideSideChat: () => void;
  readonly discardSideChat: () => void;
  readonly askSideChat: (question: string) => void;
  readonly promoteSideChat: () => Promise<void>;
  readonly genUiBlocksForTurn?: (turnId: string) => readonly GenUiBlockState[];
  readonly submitUiInteraction?: (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }) => Promise<PayloadOf<'ui_action_result'> | null>;
  /**
   * Applies `/state` patches locally, then saves them to the block's own thread (`threadId`, or
   * the active thread when omitted); resolves `false` when the save failed. The paths of failed
   * ops are kept per block until a later save of that path (or a path above it) or
   * {@link ChatSession.retryUiLocalSave} lands, and the block's `localSaveError` stays set while any
   * are left. A save waits for any save in flight that touches the same value, so the newest edit
   * of a value is the last one the engine records.
   */
  readonly dispatchUiLocalPatch?: (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }) => Promise<boolean>;
  /**
   * Saves the block's current value at every `/state` path whose save failed (a list whole); a
   * failed list with a `test` op is sent again as it was, followed by the current values it
   * changed, as one save (a later edit of the tested value can still make history skip it, as it
   * would the first send). Resolves `false` if any still fail.
   */
  readonly retryUiLocalSave?: (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
  }) => Promise<boolean>;
  readonly dispose: () => void;
}

/** Reactive workspace session binding per-thread drafts, streaming display, search, grants and Side Chat. */
export function createChatSession(
  ipc: ChatSessionIpc,
  options: ChatSessionOptions = {},
): ChatSession {
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>([]);
  const [filter, setFilterSignal] = createSyncedSignal<ThreadFilter>('active');
  const [activeThreadId, setActiveThreadId] = createSyncedSignal<string | null>(null);
  const [activeThread, setActiveThread] = createSyncedSignal<HydratedThread | null>(null);
  const [streamingTextByTurn, setStreamingTextByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [streamingReasoningByTurn, setStreamingReasoningByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [liveGenUiByTurn, setLiveGenUiByTurn] = createSyncedSignal<
    Readonly<Record<string, readonly GenUiBlockState[]>>
  >({});
  // Local `/state` ops sent for a thread that was not open and had no live block to patch (a saver
  // flushed on unmount after a switch): a list that gives the same result when applied again (see
  // `dispatchUiLocalPatch`), or a batch the engine refused, which history will not hold.
  // Applied to that block in the turns published when the thread is next hydrated, and then kept in
  // the live cache, so any return that loads history before the save lands still shows the edit.
  const deferredLiveOps = new Map<
    string,
    { readonly turnId: string; readonly blockId: string; readonly ops: readonly JsonPatchOp[] }[]
  >();
  const [queuedByThread, setQueuedByThread] = createSyncedSignal<
    Readonly<Record<string, readonly QueuedFollowUpItem[]>>
  >({});
  // Per-thread queue version, bumped by every `queue.updated` push. A request/reply snapshot
  // (queue.list / cancel / promote) is applied only if no push landed while it was in flight,
  // so an older reply can never overwrite a newer pushed state.
  const queueVersions = new Map<string, number>();
  const queueVersion = (tid: string): number => queueVersions.get(tid) ?? 0;
  const applyQueuePush = (tid: string, items: readonly QueuedFollowUpItem[]): void => {
    queueVersions.set(tid, queueVersion(tid) + 1);
    setQueuedByThread((prev) => ({ ...prev, [tid]: items }));
  };
  const applyQueueReply = (
    tid: string,
    items: readonly QueuedFollowUpItem[],
    versionAtRequest: number,
  ): void => {
    if (queueVersion(tid) !== versionAtRequest) return;
    setQueuedByThread((prev) => ({ ...prev, [tid]: items }));
  };
  // Threads whose context is being compacted right now (`context.compaction.state` pushes).
  const [compactingByThread, setCompactingByThread] = createSyncedSignal<
    Readonly<Record<string, CompactionInProgress>>
  >({});
  const compactionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearCompacting = (tid: string): void => {
    const timer = compactionTimers.get(tid);
    if (timer) clearTimeout(timer);
    compactionTimers.delete(tid);
    setCompactingByThread((prev) => {
      if (!(tid in prev)) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
  };
  const applyCompactionPush = (payload: PayloadOf<'context.compaction.state'>): void => {
    const tid = payload.threadId;
    if (payload.state === 'running') {
      // A later `running` push carries the summary so far: keep when the compaction started.
      setCompactingByThread((prev) => {
        const summaryMd = payload.summaryMd ?? prev[tid]?.summaryMd;
        return {
          ...prev,
          [tid]: {
            manual: payload.manual,
            startedAt: prev[tid]?.startedAt ?? Date.now(),
            ...(summaryMd ? { summaryMd } : {}),
          },
        };
      });
      const old = compactionTimers.get(tid);
      if (old) clearTimeout(old);
      // A lost settle push (engine restart) must not leave the block up forever.
      compactionTimers.set(
        tid,
        setTimeout(() => clearCompacting(tid), COMPACTION_STALE_MS),
      );
      return;
    }
    clearCompacting(tid);
    if (payload.state !== 'done') return;
    // The new `context_compacted` row was written after the turn ended: reload to show it.
    hotThreads.delete(tid);
    // Peek: showing the new row must not resume the thread's queued follow-ups.
    if (activeThreadId() === tid) void hydrateThread(tid, true, true).catch(() => undefined);
  };
  const compactionInProgress = (): CompactionInProgress | null => {
    const tid = activeThreadId();
    return tid ? (compactingByThread()[tid] ?? null) : null;
  };
  const queuedItems = (): readonly QueuedFollowUpItem[] => {
    const tid = activeThreadId();
    return tid ? (queuedByThread()[tid] ?? []) : [];
  };
  let genUiActionSeq = 0;
  const [searchQuery, setSearchQuery] = createSyncedSignal('');
  const [searchHits, setSearchHits] = createSyncedSignal<readonly SearchHitItem[]>([]);
  /** Agents picked per chat. A chat without a pick goes on with its last turn's, a new one starts with the default. */
  const [agentPicks, setAgentPicks] = createSyncedSignal<Readonly<Record<string, string>>>({});
  const agentSource: SessionAgents = options.agents ?? {
    all: () => BUILTIN_AGENTS,
    menu: () => BUILTIN_AGENTS,
    start: () => 'builder',
  };
  const preset = (): string => {
    const picked = agentPicks()[draftKey()];
    const thread = activeThreadId();
    const wanted =
      picked ??
      (activeThread()?.threadId === thread ? activeThread()?.turns.at(-1)?.presetId : undefined);
    // An agent that left the menu stays with the chats that use it.
    const offered = thread ? agentSource.all() : agentSource.menu();
    return wanted !== undefined && offered.some((agent) => agent.id === wanted)
      ? wanted
      : agentSource.start(thread ? undefined : newSessionProjectId());
  };
  const chatAgents = (): readonly Agent[] => {
    const menu = agentSource.menu();
    const used = agentSource.all().find((agent) => agent.id === preset());
    return !used || menu.some((agent) => agent.id === used.id) ? menu : [...menu, used];
  };
  const setPreset = (id: string): void => {
    setAgentPicks((prev) => ({ ...prev, [draftKey()]: id }));
    applyModelChoice(agentSource.all().find((agent) => agent.id === id)?.model ?? null);
  };
  const composerStorage = options.composerStorage ?? createLocalStorageComposerPort();
  const initialComposer = readComposerPreferences(composerStorage);
  const [composer, setComposer] = createSyncedSignal(initialComposer);
  // readComposerPreferences turns a saved legacy `openrouter` target into `acp` with no harness,
  // and applyHarnesses() then auto-selects the first available harness.
  const [route, setRouteSignal] = createSyncedSignal<ComposerRoute>(
    initialComposer.lastTarget?.route ?? 'acp',
  );
  const [allHarnesses, setHarnesses] = createSyncedSignal<readonly HarnessSummary[]>([]);
  let shownHarnesses: {
    readonly all: readonly HarnessSummary[];
    readonly distro: string | null;
    readonly list: readonly HarnessSummary[];
  } | null = null;
  /** The harnesses as they are where a chat runs: on Windows, or in the WSL distro of its project. */
  const harnesses = (projectId?: string | null): readonly HarnessSummary[] => {
    const all = allHarnesses();
    if (all.length === 0) return all;
    const distro = options.distro?.(projectId) ?? null;
    if (shownHarnesses?.all !== all || shownHarnesses.distro !== distro) {
      shownHarnesses = {
        all,
        distro,
        list: distro ? all.map((harness) => harnessInDistro(harness, distro)) : all,
      };
    }
    return shownHarnesses.list;
  };
  const [selectedHarnessId, setSelectedHarnessIdSignal] = createSyncedSignal<string | null>(
    initialComposer.lastTarget?.harnessId ?? null,
  );
  const [pendingApprovals, setPendingApprovals] = createSyncedSignal<
    readonly PendingApprovalItem[]
  >([]);
  const [lastHandoff, setLastHandoff] = createSyncedSignal<PayloadOf<'harness.switched'> | null>(
    null,
  );
  const [switchReplayOverride, setSwitchReplayOverride] =
    createSyncedSignal<SwitchReplayMode | null>(null);
  const [checklistTurnId, setChecklistTurnId] = createSyncedSignal<string | null>(null);
  const [checklistItems, setChecklistItems] = createSyncedSignal<readonly ChecklistItem[]>([]);
  const [checklistStale, setChecklistStale] = createSyncedSignal(false);
  const [attachments, setAttachments] = createSyncedSignal<
    Readonly<Record<string, PayloadOf<'attachment.result'>>>
  >({});
  const [notes, setNotes] = createSyncedSignal<readonly SavedNote[]>([]);
  const [highlightedAnchor, setHighlightedAnchor] = createSyncedSignal<PassageAnchor | null>(null);
  const [thumbsUp, setThumbsUp] = createSyncedSignal<Readonly<Record<string, boolean>>>({});
  const [sideChat, setSideChat] = createSyncedSignal<SideChatState>({
    open: false,
    anchor: null,
    entries: [],
  });
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);

  const currentTarget = (): ComposerTarget => ({ route: route(), harnessId: selectedHarnessId() });
  const modelId = () => composer().models[composerTargetKey(currentTarget())] ?? null;
  const providerId = () => composer().providers?.[composerTargetKey(currentTarget())] ?? null;
  const effort = () => composer().effort ?? 'default';
  /** Permissions picked per chat. A chat without a pick goes on with its last turn's, a new one starts with the default. */
  const [chatPermissions, setChatPermissions] = createSyncedSignal<
    Readonly<Record<string, ChatPermission | null>>
  >({});
  const permission = (): ChatPermission | null => {
    if (Object.hasOwn(chatPermissions(), draftKey())) return chatPermissions()[draftKey()] ?? null;
    const thread = activeThreadId();
    const last =
      activeThread()?.threadId === thread ? activeThread()?.turns.at(-1)?.permission : null;
    const level = last ?? options.projectPermission?.() ?? composer().defaultPermission;
    return level ? chatPermission(level) : null;
  };
  const setPermission = (value: PermissionLevel | null): void => {
    setChatPermissions((prev) => ({
      ...prev,
      [draftKey()]: value ? chatPermission(value) : null,
    }));
  };
  const saveComposer = (next: ComposerPreferences): void => {
    setComposer(next);
    composerStorage.save(next);
  };
  const setRoute = (nextRoute: ComposerRoute): void => {
    setRouteSignal(nextRoute);
    saveComposer({
      ...composer(),
      lastTarget: {
        route: nextRoute,
        harnessId: nextRoute === 'acp' ? selectedHarnessId() : null,
      },
    });
  };
  const setSelectedHarnessId = (nextHarnessId: string | null): void => {
    setSelectedHarnessIdSignal(nextHarnessId);
    if (
      composer().lastTarget?.harnessId === nextHarnessId &&
      composer().lastTarget?.route === route()
    ) {
      return;
    }
    saveComposer({
      ...composer(),
      lastTarget: { route: route(), harnessId: nextHarnessId },
    });
  };
  const defaultNewSession = (): SavedSessionModel | null => composer().defaultNewSession ?? null;
  const setDefaultNewSession = (next: SavedSessionModel | null): void => {
    const { defaultNewSession: _prev, ...rest } = composer();
    saveComposer(next ? { ...rest, defaultNewSession: next } : rest);
  };
  const setModelSelection: ChatSession['setModelSelection'] = (
    selection,
    target = currentTarget(),
  ) => {
    const id = selection.modelId;
    const endpoint = selection.providerId ?? null;
    if (id !== null && !modelIdSchema.safeParse(id).success) return;
    if (endpoint !== null && !/^[A-Za-z0-9._:+-]{1,64}$/.test(endpoint)) return;
    const key = composerTargetKey(target);
    const models = { ...composer().models };
    const providers = { ...(composer().providers ?? {}) };
    if (id === null) delete models[key];
    else models[key] = id;
    if (id === null || endpoint === null) delete providers[key];
    else providers[key] = endpoint;
    saveComposer({ ...composer(), models, providers, lastTarget: target });
  };
  const setModelId: ChatSession['setModelId'] = (id, target = currentTarget()) =>
    setModelSelection({ modelId: id, providerId: null }, target);
  const localFavoriteKey = (id: string, target: ComposerTarget) =>
    JSON.stringify([composerTargetKey(target), id]);
  const isLocalFavorite: ChatSession['isLocalFavorite'] = (id, target = currentTarget()) =>
    composer().favorites[localFavoriteKey(id, target)] === true;
  const setLocalFavorite: ChatSession['setLocalFavorite'] = (
    id,
    favorite,
    target = currentTarget(),
  ) => {
    if (!modelIdSchema.safeParse(id).success) return;
    const key = localFavoriteKey(id, target);
    const favorites = { ...composer().favorites };
    if (favorite) favorites[key] = true;
    else delete favorites[key];
    saveComposer({ ...composer(), favorites });
  };
  const turnSelection = (effortOverride?: ReasoningEffort) => {
    const activeRoute = route();
    const chosenModel = modelId();
    const chosenProvider = providerId();
    const chosenEffort = effortOverride ?? composer().effort;
    const chosenPermission = permission();
    return {
      presetId: preset(),
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? selectedHarnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      ...(chosenEffort !== null ? { effort: chosenEffort } : {}),
      ...(chosenPermission !== null ? { permission: chosenPermission } : {}),
      ...(options.renderMode ? { renderMode: options.renderMode() } : {}),
    };
  };

  const drafts = new Map<string, OrderedDraftState>();
  const [draftVersion, setDraftVersion] = createSyncedSignal(0);
  const displayBytes = new Map<string, number>();
  const thoughtDisplayBytes = new Map<string, number>();

  let disposed = false;
  let sendingDraft = false;
  let pollHandle: ReturnType<typeof setInterval> | undefined;
  let pollingBusy = false;
  let lastCompletionCheckAt = 0;

  // The new-session drafts by draft key: any number per project (null: the Workspace). An emptied one
  // is used again by the next New session there.
  interface NewDraftRecord {
    readonly id: string;
    projectId: string | null;
    createdAt: number;
    updatedAt: number;
  }
  const newDrafts = new Map<string, NewDraftRecord>();
  let lastDraftAt = 0;
  const newDraftKey = (id: string): string => `${NEW_DRAFT_KEY}:${id}`;
  const createBlankDraft = (projectId: string | null): string => {
    const id = crypto.randomUUID();
    newDrafts.set(newDraftKey(id), { id, projectId, createdAt: 0, updatedAt: 0 });
    return newDraftKey(id);
  };
  const [newSessionProjectId, setNewSessionProjectId] = createSyncedSignal<string | null>(null);
  const [openDraftKey, setOpenDraftKey] = createSyncedSignal(createBlankDraft(null));
  const [lastNewSessionThread, setLastNewSessionThread] =
    createSyncedSignal<NewSessionThreadRecord | null>(null);
  const draftKey = (): string => activeThreadId() ?? openDraftKey();
  const openDraftId = (): string | null =>
    activeThreadId() === null ? (newDrafts.get(openDraftKey())?.id ?? null) : null;

  const draftStorage = options.draftStorage;
  const draftSaver = draftStorage
    ? createDraftSaver(draftStorage, (id) => {
        const record = newDrafts.get(newDraftKey(id));
        const state = drafts.get(newDraftKey(id));
        if (!record || !state || !draftHasContent(state)) return null;
        const parts = toSavedParts(state.parts);
        return parts.length > 0 ? { ...record, parts } : null;
      })
    : undefined;

  const getDraftForKey = (key: string): OrderedDraftState => {
    const existing = drafts.get(key);
    if (existing) return existing;
    const created = createOrderedDraft();
    drafts.set(key, created);
    return created;
  };

  const currentDraft = (): OrderedDraftState => {
    draftVersion();
    return getDraftForKey(draftKey());
  };

  const updateDraftForKey = (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ): void => {
    const prev = getDraftForKey(key);
    const next = updater(prev);
    drafts.set(key, next);
    const record = newDrafts.get(key);
    if (record && next.parts !== prev.parts) {
      record.updatedAt = Date.now();
      if (!draftHasContent(prev) && draftHasContent(next)) {
        // Strictly rising, so drafts started within one millisecond keep their order.
        lastDraftAt = Math.max(record.updatedAt, lastDraftAt + 1);
        record.createdAt = lastDraftAt;
      }
      draftSaver?.touch(record.id);
    }
    setDraftVersion((v) => v + 1);
  };

  const newSessionDrafts = (): readonly NewSessionDraft[] => {
    draftVersion();
    return [...newDrafts]
      .flatMap(([key, record]) => {
        const state = drafts.get(key);
        return state && draftHasContent(state) ? [{ record, state }] : [];
      })
      .sort((a, b) => b.record.createdAt - a.record.createdAt)
      .map(({ record, state }) => ({
        id: record.id,
        projectId: record.projectId,
        title: draftTitle(state),
      }));
  };

  let restoringDrafts: Promise<void> | undefined;
  /** Loads the saved drafts once; a failed load can be tried again. */
  const restoreDrafts = (): Promise<void> => {
    if (!draftStorage) return Promise.resolve();
    restoringDrafts ??= draftStorage.list().then(
      (saved) => {
        if (disposed) return;
        draftSaver?.markStored(saved.map((draft) => draft.id));
        for (const { parts, ...record } of saved) {
          const key = newDraftKey(record.id);
          if (newDrafts.has(key)) continue;
          lastDraftAt = Math.max(lastDraftAt, record.createdAt);
          newDrafts.set(key, record);
          drafts.set(key, fromSavedParts(parts));
        }
        setDraftVersion((v) => v + 1);
      },
      () => {
        restoringDrafts = undefined;
      },
    );
    return restoringDrafts;
  };
  const syncDrafts = async (): Promise<void> => {
    await Promise.all([draftSaver?.flush(), restoreDrafts()]);
  };

  /**
   * `updateDraftForKey` for a key captured before an await: drops the update (returns false)
   * when that draft no longer exists (its session was deleted) instead of recreating it.
   */
  const updateLiveDraftForKey = (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ): boolean => {
    if (!drafts.has(key)) return false;
    updateDraftForKey(key, updater);
    return true;
  };

  const updateCurrentDraft = (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
    updateDraftForKey(draftKey(), updater);
  };

  const caretByKey = new Map<string, DraftPosition>();
  const [caretVersion, setCaretVersion] = createSyncedSignal(0);
  const draftCaret = (): DraftPosition | undefined => {
    caretVersion();
    return caretByKey.get(draftKey());
  };
  const setDraftCaret = (pos: DraftPosition | undefined): void => {
    const key = draftKey();
    if (pos) caretByKey.set(key, pos);
    else caretByKey.delete(key);
    setCaretVersion((v) => v + 1);
  };

  const updateDraftForThread: NonNullable<ChatSession['updateDraftForThread']> = (
    threadId,
    updater,
  ) => {
    updateDraftForKey(threadId ?? openDraftKey(), updater);
  };

  const captureError = (err: unknown): void => {
    if (err instanceof AppearanceIpcError) {
      setErrorCode(err.code);
      return;
    }
    setErrorCode('worker_failed');
  };

  const ahp = options.ahp;
  /**
   * True when AHP settled the action (ok, or rejected with its code shown). False means "use
   * v1": not live, invalid input, failed send, or no ACK in time for an idempotent action.
   */
  const ahpSettled = (result: AhpDispatchResult): boolean => {
    if (result.status === 'rejected') {
      setErrorCode(AHP_ERROR_CODE[result.errorCode]);
      return true;
    }
    return result.status === 'ok';
  };

  /** AHP `send_turn` carries only prompt, harness and model; anything more goes over v1. */
  const ahpSendable = (
    selection: ReturnType<typeof turnSelection>,
    parts: readonly { readonly kind: string }[],
  ): { readonly harnessId: string; readonly modelId: string } | null => {
    if (selection.presetId !== 'builder') return null;
    if (selection.providerId !== undefined || selection.permission !== undefined) return null;
    if (selection.effort !== undefined && selection.effort !== 'default') return null;
    if (parts.some((part) => part.kind !== 'text')) return null;
    if (selection.route === 'fake') return { harnessId: 'fake', modelId: 'fake' };
    if (!selection.modelId) return null;
    return selection.harnessId
      ? { harnessId: selection.harnessId, modelId: selection.modelId }
      : null;
  };

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  /** Reads every row of a thread; `peek` reads without resuming its queued follow-ups. */
  const fetchAllThreadRows = async (
    threadId: string,
    maxPages = 64,
    peek = false,
  ): Promise<{
    title: string;
    archived: boolean;
    pinned: boolean;
    rows: CommittedRow[];
  }> => {
    let afterSeq: string | null = null;
    const allRows: CommittedRow[] = [];
    let title = '';
    let archived = false;
    let pinned = false;

    for (let page = 0; page < maxPages; page++) {
      const snap: PayloadOf<'thread.snapshot'> = peek
        ? await ipc.openThread(threadId, afterSeq, 16, true)
        : await ipc.openThread(threadId, afterSeq, 16);
      title = snap.title;
      archived = Boolean(snap.archived);
      pinned = Boolean(snap.pinned);
      allRows.push(...snap.rows);
      if (!snap.nextAfterSeq) {
        break;
      }
      afterSeq = snap.nextAfterSeq;
    }
    return { title, archived, pinned, rows: allRows };
  };

  const hydrateAttachmentsForThread = async (
    threadId: string,
    isCurrent = () => !disposed,
  ): Promise<void> => {
    const entries: Record<string, PayloadOf<'attachment.result'>> = {};
    for (const refId of KNOWN_REFS) {
      try {
        entries[refId] = await ipc.readAttachment(threadId, refId);
      } catch {
        entries[refId] = { threadId, refId, granted: false };
      }
    }
    if (isCurrent()) {
      setAttachments(entries);
    }
  };

  // Bounded MRU cache of hydrated threads (1 active + up to 2 MRU = HOT_THREAD_MRU_MAX).
  // Threads outside this window are evicted from JS RAM and rehydrated on demand from SQLite WAL.
  const hotThreads = new Map<string, HydratedThread>();

  const pruneEvictedTurnState = (evicted: HydratedThread): void => {
    const evictedTurnIds = new Set(evicted.turns.map((t) => t.turnId));
    if (evictedTurnIds.size === 0) return;
    for (const turnId of evictedTurnIds) {
      displayBytes.delete(turnId);
      thoughtDisplayBytes.delete(turnId);
    }
    setStreamingTextByTurn((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (evictedTurnIds.has(k)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
    setStreamingReasoningByTurn((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (evictedTurnIds.has(k)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
  };

  const evictColdThreads = (keepMax: number = HOT_THREAD_MRU_MAX): number => {
    const cap = Math.max(1, Math.floor(keepMax));
    const currentId = activeThreadId();
    let evictedCount = 0;
    for (const [tid, cached] of hotThreads) {
      if (hotThreads.size <= cap) break;
      if (tid === currentId) continue;
      hotThreads.delete(tid);
      pruneEvictedTurnState(cached);
      evictedCount++;
    }
    if (evictedCount > 0 || cap === 1) {
      trimMarkdownHighlightCache(cap === 1 ? 0 : 128);
    }
    return evictedCount;
  };

  const rememberHotThread = (hydrated: HydratedThread): void => {
    hotThreads.delete(hydrated.threadId);
    hotThreads.set(hydrated.threadId, hydrated);
    if (hotThreads.size > HOT_THREAD_MRU_MAX) {
      evictColdThreads(HOT_THREAD_MRU_MAX);
    }
  };

  let hydrationSelection = 0;
  let requestedThreadId: string | null = null;
  const hydrateThread = async (
    threadId: string,
    refreshOnly = false,
    peek = false,
  ): Promise<void> => {
    if (!refreshOnly) {
      hydrationSelection += 1;
      requestedThreadId = threadId;
      // Instant paint from MRU cache if warm while SQLite WAL revalidates in background.
      const warm = hotThreads.get(threadId);
      if (warm && !disposed) {
        hotThreads.delete(threadId);
        hotThreads.set(threadId, warm);
        if (activeThreadId() !== threadId) {
          // Approvals and the checklist belong to the thread being left; never show them (or let
          // them be answered) under the warm thread before its own copies arrive below.
          setPendingApprovals([]);
          setChecklistTurnId(null);
          setChecklistItems([]);
          setChecklistStale(false);
        }
        setActiveThreadId(threadId);
        setActiveThread(warm);
      }
    }
    const selection = hydrationSelection;
    const isCurrent = (): boolean =>
      !disposed &&
      selection === hydrationSelection &&
      (!refreshOnly || (activeThreadId() === threadId && requestedThreadId === threadId));
    if (!isCurrent()) return;
    const { title, archived, pinned, rows } = await fetchAllThreadRows(threadId, 64, peek);
    const turnIds = new Set<string>();
    for (const row of rows) {
      if (row.turnId && row.kind === 'turn.started') {
        turnIds.add(row.turnId);
      }
    }

    const partsByTurn = new Map<string, readonly HydratedMessagePart[]>();
    await Promise.all(
      [...turnIds].map(async (turnId) => {
        try {
          const parts = await ipc.getMessageParts(threadId, turnId, 0);
          if (parts.length > 0) {
            partsByTurn.set(turnId, parts);
          }
        } catch {
          // Non-fatal if turn has no parts yet.
        }
      }),
    );

    const turns = parseRowsIntoTurns(rows, partsByTurn, threadId);
    const latestTurn = turns[turns.length - 1] ?? null;
    const nextChecklistTurnId = latestTurn?.turnId ?? null;
    const [checklist, approvals] = await Promise.all([
      nextChecklistTurnId !== null
        ? ipc.getChecklist(threadId, nextChecklistTurnId).catch(() => [])
        : Promise.resolve([]),
      ipc.listApprovals(threadId).catch(() => []),
    ]);

    if (!isCurrent()) return;

    const encoder = SHARED_TEXT_ENCODER;
    // Saves sent while this thread was closed go into the published turns themselves, so a block
    // that mounts during the publish seeds its controls from the saved values.
    const deferred = deferredLiveOps.get(threadId);
    deferredLiveOps.delete(threadId);
    const publishedTurns = deferred ? applyDeferredLiveOps(turns, deferred) : turns;
    const hydrated: HydratedThread = {
      threadId,
      title,
      archived,
      pinned,
      turns: publishedTurns,
      shellRuns: parseShellRunRows(rows),
    };
    setActiveThreadId(threadId);
    if (composer().lastThreadId !== threadId) {
      saveComposer({ ...composer(), lastThreadId: threadId });
    }
    setActiveThread(hydrated);
    rememberHotThread(hydrated);
    setChecklistTurnId(nextChecklistTurnId);
    setChecklistItems(checklist);
    setChecklistStale(false);
    setPendingApprovals(approvals);
    // Keep those saves in the live cache too, so a later return before history has caught up still
    // shows them.
    for (const entry of deferred ?? []) {
      updateLiveGenUiBlock(entry.turnId, entry.blockId, (existing) => existing);
    }
    for (const turn of turns) {
      if (turn.status === 'open') {
        const currentLive = streamingTextByTurn()[turn.turnId] ?? turn.assistantText;
        if (encoder.encode(currentLive).length < turn.byteEnd) {
          setStreamingTextByTurn((prev) => ({ ...prev, [turn.turnId]: turn.assistantText }));
          displayBytes.set(turn.turnId, turn.byteEnd);
        }
        const thoughtByteEnd = encoder.encode(turn.thoughtText).length;
        const currentLiveThought = streamingReasoningByTurn()[turn.turnId] ?? turn.thoughtText;
        if (encoder.encode(currentLiveThought).length < thoughtByteEnd) {
          setStreamingReasoningByTurn((prev) => ({ ...prev, [turn.turnId]: turn.thoughtText }));
          thoughtDisplayBytes.set(turn.turnId, thoughtByteEnd);
        }
      } else {
        if (turn.turnId in streamingReasoningByTurn()) {
          setStreamingReasoningByTurn((prev) => {
            const next = { ...prev };
            delete next[turn.turnId];
            return next;
          });
        }
        thoughtDisplayBytes.delete(turn.turnId);
      }
    }

    await hydrateAttachmentsForThread(threadId, isCurrent);
    if (!isCurrent()) return;
    const hasOpenTurn = turns.some((t) => t.status === 'open');
    if (hasOpenTurn) {
      ensurePolling(threadId);
    } else {
      stopPolling();
    }
  };

  const pollActiveTurn = async (threadId: string): Promise<void> => {
    if (disposed || pollingBusy || activeThreadId() !== threadId) {
      return;
    }
    const thread = activeThread();
    const openTurn = thread?.turns.find((t) => t.status === 'open');
    if (!openTurn) {
      stopPolling();
      return;
    }
    pollingBusy = true;
    try {
      const encoder = SHARED_TEXT_ENCODER;
      const afterByte = displayBytes.get(openTurn.turnId) ?? openTurn.byteEnd;
      const afterThoughtByte =
        thoughtDisplayBytes.get(openTurn.turnId) ?? encoder.encode(openTurn.thoughtText).length;
      const [disp, approvals] = await Promise.all([
        ipc.getTurnDisplay(threadId, openTurn.turnId, afterByte, afterThoughtByte),
        ipc.listApprovals(threadId).catch(() => []),
      ]);
      if (disposed || activeThreadId() !== threadId) return;
      const latestOpenTurn = activeThread()?.turns.find(
        (t) => t.turnId === openTurn.turnId && t.status === 'open',
      );
      if (!latestOpenTurn) return;
      const prevApprovals = pendingApprovals();
      const approvalsChanged =
        prevApprovals.length !== approvals.length ||
        approvals.some((a, i) => {
          const prev = prevApprovals[i];
          return (
            !prev ||
            prev.requestId !== a.requestId ||
            prev.turnId !== a.turnId ||
            prev.toolCallId !== a.toolCallId ||
            prev.toolKey !== a.toolKey ||
            prev.title !== a.title ||
            prev.toolKind !== a.toolKind ||
            Boolean(prev.change) !== Boolean(a.change)
          );
        });
      if (approvalsChanged) {
        setPendingApprovals(approvals);
      }

      let needsHydrate = false;
      let anyDelta = false;

      if (disp.delivery.kind === 'delta') {
        anyDelta = true;
        const deltaText = disp.delivery.text;
        const deltaBytes = encoder.encode(deltaText).length;
        const nextEnd = disp.delivery.startByte + deltaBytes;
        displayBytes.set(latestOpenTurn.turnId, nextEnd);
        setStreamingTextByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${prev[latestOpenTurn.turnId] ?? latestOpenTurn.assistantText}${deltaText}`,
        }));
      } else if (disp.delivery.kind === 'reset') {
        displayBytes.delete(latestOpenTurn.turnId);
        setStreamingTextByTurn((prev) => {
          if (!(latestOpenTurn.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      if (disp.thoughtDelivery?.kind === 'delta') {
        anyDelta = true;
        const deltaThought = disp.thoughtDelivery.text;
        const deltaBytes = encoder.encode(deltaThought).length;
        const nextEnd = disp.thoughtDelivery.startByte + deltaBytes;
        thoughtDisplayBytes.set(latestOpenTurn.turnId, nextEnd);
        setStreamingReasoningByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${prev[latestOpenTurn.turnId] ?? latestOpenTurn.thoughtText}${deltaThought}`,
        }));
      } else if (disp.thoughtDelivery?.kind === 'reset') {
        thoughtDisplayBytes.delete(latestOpenTurn.turnId);
        setStreamingReasoningByTurn((prev) => {
          if (!(latestOpenTurn.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      if (needsHydrate) {
        await hydrateThread(threadId);
      } else if (anyDelta) {
        lastCompletionCheckAt = 0;
      } else if (Date.now() - lastCompletionCheckAt >= 1000) {
        // Throttle the persisted-completion recheck. Doing this on every 50ms poll replaces the
        // thread list objects, which recreates sidebar rows (~20x/s): that eats clicks mid-flight
        // and restarts the Running-pill spinner animation on every frame.
        lastCompletionCheckAt = Date.now();
        await hydrateThread(threadId);
        await refreshThreads();
      }
    } catch {
      // Ignore transient poll error; next tick or manual action recovers.
    } finally {
      pollingBusy = false;
    }
  };

  const ensurePolling = (threadId: string): void => {
    stopPolling();
    pollHandle = setInterval(() => {
      void pollActiveTurn(threadId);
    }, pollIntervalMs);
  };

  const applyHarnesses = (all: readonly HarnessSummary[]): void => {
    setHarnesses(all);
    const list = harnesses();
    const currentId = selectedHarnessId();
    const current = list.find((h) => h.harnessId === currentId);
    if (current?.availability === 'available' || (current?.endpointOnly && providerId())) return;

    // The selected harness is missing or unavailable (uninstalled, or a restored target from an
    // older build). Auto-select the first available harness so Send is never silently blocked;
    // this is in-memory only, so the saved target is not overwritten. With nothing available, a
    // listed-but-unavailable harness stays selected (the composer's no-harness alert explains);
    // one missing from the roster is cleared so no phantom tab is shown.
    const nextId = list.find((h) => h.availability === 'available')?.harnessId ?? null;
    if (nextId === null && current !== undefined) return;
    if (nextId !== currentId) {
      setSelectedHarnessIdSignal(nextId);
    }
  };

  const refreshHarnesses = async (): Promise<void> => {
    try {
      const list = await ipc.listHarnesses();
      if (!disposed) {
        applyHarnesses(list);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const switchThreadHarness = async (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      const replayMode = options?.replayMode ?? switchReplayOverride() ?? undefined;
      const switched = await ipc.switchHarness({
        threadId,
        targetRoute,
        targetHarnessId: targetHarnessId ?? null,
        ...(replayMode ? { replayMode } : {}),
        ...(options?.targetModelId ? { targetModelId: options.targetModelId } : {}),
        ...(options?.targetProviderId ? { targetProviderId: options.targetProviderId } : {}),
      });
      if (disposed || activeThreadId() !== threadId) return false;
      setLastHandoff(switched);
      setSwitchReplayOverride(null);
      await hydrateThread(threadId);
      return !disposed;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const respondToApproval = async (
    requestId: string,
    decision: ApprovalDecision,
  ): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const before = pendingApprovals();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              {
                type: 'approve_gate',
                threadId,
                gateId: requestId,
                decision: AHP_GATE_DECISION[decision],
              },
              {
                apply: () => setPendingApprovals(before.filter((p) => p.requestId !== requestId)),
                rollback: () => setPendingApprovals(before),
              },
            ),
          )
        : false;
      if (!viaAhp) {
        await ipc.respondApproval({ threadId, requestId, decision });
      }
      const pending = await ipc.listApprovals(threadId).catch(() => []);
      if (!disposed) {
        setPendingApprovals(pending);
      }
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const setThreadWorktree = async (rootPath: string): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      await ipc.setThreadWorktree(threadId, rootPath);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  let threadsAsked = 0;
  let threadsShown = 0;
  /** Every session, not only the newest: the engine hands them out in pages. */
  const listAllThreads = async (): Promise<readonly ThreadListItem[]> => {
    const items = new Map<string, ThreadListItem>();
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof ipc.listThreads>> = await ipc.listThreads(
        cursor,
        THREAD_PAGE_SIZE,
      );
      for (const item of page.items) items.set(item.threadId, item);
      cursor = page.nextCursor === cursor ? null : page.nextCursor;
    } while (cursor !== null && !disposed);
    return [...items.values()];
  };

  const refreshThreads = async (): Promise<void> => {
    threadsAsked += 1;
    const asked = threadsAsked;
    try {
      const items = await listAllThreads();
      // A slower, older answer must not replace a newer one.
      if (!disposed && asked > threadsShown) {
        threadsShown = asked;
        // Preserve existing references for unchanged rows so `<For>` in the sidebar does not
        // recreate DOM nodes (which restarts the Running-pill spinner and eats in-flight clicks).
        setThreads((prev) => mergeThreadItems(prev, items));
      }
    } catch (err) {
      captureError(err);
    }
  };

  const mergeThreadItems = (
    prev: readonly ThreadListItem[],
    next: readonly ThreadListItem[],
  ): readonly ThreadListItem[] => {
    const byId = new Map(prev.map((item) => [item.threadId, item]));
    return next.map((item) => {
      const old = byId.get(item.threadId);
      if (
        old &&
        old.title === item.title &&
        old.archived === item.archived &&
        old.pinned === item.pinned &&
        old.updatedAt === item.updatedAt &&
        old.activeTurnId === item.activeTurnId
      ) {
        return old;
      }
      return item;
    });
  };

  /** Shows an engine-stored title in the list, the open session and the warm cache. */
  const applyThreadTitle = (threadId: string, title: string): void => {
    setThreads((prev) =>
      prev.some((item) => item.threadId === threadId && item.title !== title)
        ? prev.map((item) => (item.threadId === threadId ? { ...item, title } : item))
        : prev,
    );
    const warm = hotThreads.get(threadId);
    if (warm) hotThreads.set(threadId, { ...warm, title });
    setActiveThread((prev) =>
      prev && prev.threadId === threadId && prev.title !== title ? { ...prev, title } : prev,
    );
  };

  /** Hands one device-stored rename to the engine; `false` when the engine could not be reached. */
  const pushThreadRename = async (threadId: string, title: string): Promise<boolean> => {
    if (!ipc.setThreadTitle) return false;
    const fitted = fitThreadTitle(title);
    if (!fitted) {
      clearThreadTitleOverride(threadId, title);
      return true;
    }
    try {
      const saved = await ipc.setThreadTitle(threadId, fitted);
      if (disposed) return true;
      applyThreadTitle(threadId, saved.title);
      clearThreadTitleOverride(threadId, title);
      return true;
    } catch (err) {
      if (err instanceof AppearanceIpcError && err.code === 'not_found') {
        clearThreadTitleOverride(threadId, title);
        return true;
      }
      return false;
    }
  };

  const renameThread = async (threadId: string, title: string): Promise<void> => {
    const next = title.trim();
    if (!next) return;
    setThreadTitleOverride(threadId, next);
    await pushThreadRename(threadId, next);
  };

  /** Renames made before the engine stored titles (or while it was away) move over once. */
  const migrateStoredRenames = async (): Promise<void> => {
    if (!ipc.setThreadTitle) return;
    for (const [threadId, title] of Object.entries(threadTitleOverrides())) {
      if (disposed || !(await pushThreadRename(threadId, title))) return;
    }
  };

  const load = async (): Promise<void> => {
    void restoreDrafts();
    try {
      const [currentFilter, list, harnessList] = await Promise.all([
        ipc.getThreadFilter(),
        listAllThreads(),
        ipc.listHarnesses().catch(() => []),
      ]);
      if (disposed) return;
      setFilterSignal(currentFilter);
      setThreads(list);
      applyHarnesses(harnessList);
      void migrateStoredRenames();

      const last = composer().lastThreadId;
      const firstId = (list.find((item) => item.threadId === last) ?? list[0])?.threadId;
      if (firstId && !activeThreadId()) {
        await hydrateThread(firstId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const setFilter = async (next: ThreadFilter): Promise<void> => {
    try {
      setErrorCode(null);
      const saved = await ipc.setThreadFilter(next);
      setFilterSignal(saved);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  /** What the composer had picked before a project's own model replaced it. */
  let beforeProject: {
    readonly target: ComposerTarget;
    readonly modelId: string | null;
    readonly providerId: string | null;
    readonly effort: ReasoningEffort | null;
  } | null = null;
  /** The model a new chat has to start with: its project's, else its agent's. */
  const newSessionChoice = (projectId: string | null): HarnessModelChoice | null => {
    const own = projectId ? options.projectModel?.(projectId) : null;
    if (own) return own;
    const agent = agentSource.start(projectId);
    return agentSource.all().find((entry) => entry.id === agent)?.model ?? null;
  };
  /** Puts the chat on a project's or an agent's model; false when there is none or it can't run now. */
  const applyModelChoice = (
    choice: HarnessModelChoice | null,
    projectId?: string | null,
  ): boolean => {
    const usable =
      choice &&
      harnesses(projectId).some(
        (h) =>
          h.harnessId === choice.harnessId &&
          (h.availability === 'available' || (h.endpointOnly && !!choice.providerId)),
      );
    if (choice && usable) {
      beforeProject ??= {
        target: currentTarget(),
        modelId: modelId(),
        providerId: providerId(),
        effort: composer().effort,
      };
      const target: ComposerTarget = { route: 'acp', harnessId: choice.harnessId };
      setRouteSignal('acp');
      setSelectedHarnessIdSignal(choice.harnessId);
      setModelSelection({ modelId: choice.modelId, providerId: choice.providerId }, target);
      saveComposer({ ...composer(), effort: choice.effort });
      return true;
    }
    return false;
  };
  /** Starts a new chat on the model it has to use, or gives back what was picked before one did. */
  const applyProjectModel = (projectId: string | null): boolean => {
    if (applyModelChoice(newSessionChoice(projectId), projectId)) return true;
    const before = beforeProject;
    beforeProject = null;
    if (before) {
      setRouteSignal(before.target.route);
      setSelectedHarnessIdSignal(before.target.harnessId ?? null);
      setModelSelection({ modelId: before.modelId, providerId: before.providerId }, before.target);
      saveComposer({ ...composer(), effort: before.effort });
    }
    return false;
  };

  /** Applies the pinned default route, harness and model for a fresh session, when one is set and usable. */
  const applyDefaultNewSession = (projectId: string | null = null): void => {
    if (applyProjectModel(projectId)) return;
    const pinnedDefault = defaultNewSession();
    if (
      pinnedDefault &&
      (pinnedDefault.route !== 'acp' ||
        harnesses(projectId).some(
          (h) =>
            h.harnessId === pinnedDefault.harnessId &&
            (h.availability === 'available' || (h.endpointOnly && !!pinnedDefault.providerId)),
        ))
    ) {
      const harnessId = pinnedDefault.route === 'acp' ? (pinnedDefault.harnessId ?? null) : null;
      setRouteSignal(pinnedDefault.route);
      setSelectedHarnessIdSignal(harnessId);
      if (pinnedDefault.modelId !== undefined) {
        setModelSelection(
          {
            modelId: pinnedDefault.modelId ?? null,
            providerId: pinnedDefault.providerId ?? null,
          },
          { route: pinnedDefault.route, harnessId },
        );
      }
    }
  };

  /**
   * Leaves the open thread for a new-session draft. No thread exists until the first message is
   * sent: sending with no active thread creates one titled from the prompt.
   */
  const showNewDraft = (key: string): void => {
    setNewSessionProjectId(newDrafts.get(key)?.projectId ?? null);
    setOpenDraftKey(key);
    hydrationSelection += 1;
    requestedThreadId = null;
    setErrorCode(null);
    applyDefaultNewSession(newSessionProjectId());
    setActiveThreadId(null);
    setActiveThread(null);
    setChecklistTurnId(null);
    setChecklistItems([]);
    setChecklistStale(false);
    setPendingApprovals([]);
  };

  const startNewSession = (projectId: string | null = null): void => {
    const isBlank = (key: string): boolean =>
      newDrafts.get(key)?.projectId === projectId && !draftHasContent(getDraftForKey(key));
    let key = [openDraftKey(), ...newDrafts.keys()].find(isBlank);
    if (key === undefined) {
      key = createBlankDraft(projectId);
    } else if (key !== draftKey()) {
      // A new session starts clean: no leftover spaces, and no undo back to an erased message.
      // Nor does it keep the agent or permission picked for that message.
      const reused = key;
      drafts.set(reused, createOrderedDraft());
      caretByKey.delete(reused);
      setAgentPicks(({ [reused]: _dropped, ...rest }) => rest);
      setChatPermissions(({ [reused]: _dropped, ...rest }) => rest);
      setDraftVersion((v) => v + 1);
    }
    showNewDraft(key);
  };

  const openNewSessionDraft = (id: string): void => {
    const key = newDraftKey(id);
    if (newDrafts.has(key)) showNewDraft(key);
  };

  const retargetNewSession = (projectId: string | null): void => {
    if (activeThreadId() !== null) return;
    const record = newDrafts.get(openDraftKey());
    if (!record || record.projectId === projectId) return;
    record.projectId = projectId;
    record.updatedAt = Date.now();
    draftSaver?.touch(record.id);
    setDraftVersion((v) => v + 1);
    setNewSessionProjectId(projectId);
    if (beforeProject || newSessionChoice(projectId)) {
      applyDefaultNewSession(projectId);
    }
  };

  const releaseProjectDraft = (projectId: string): 'kept' | 'empty' => {
    if (activeThreadId() === null && newSessionProjectId() === projectId) startNewSession(null);
    return newSessionDrafts().some((draft) => draft.projectId === projectId) ? 'kept' : 'empty';
  };

  const createAndOpenThread = async (title: string): Promise<string | null> => {
    try {
      setErrorCode(null);
      const cleanTitle = title.trim() || 'New conversation';
      const accepted = await ipc.createThread(cleanTitle);
      applyDefaultNewSession();
      await refreshThreads();
      await hydrateThread(accepted.threadId);
      return accepted.threadId;
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const selectThread = async (threadId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await hydrateThread(threadId);
      await listQueue(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const archiveThread = async (threadId: string, archived: boolean): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.archiveThread(threadId, archived);
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const deleteThread = async (
    threadId: string,
    homeProjectId?: string | null,
  ): Promise<boolean> => {
    if (!ipc.deleteThread) {
      setErrorCode('unavailable');
      return false;
    }
    try {
      setErrorCode(null);
      await ipc.deleteThread(threadId);
      drafts.delete(threadId);
      hotThreads.delete(threadId);
      // The open session went away: show a blank draft in its own project instead.
      if (activeThreadId() === threadId) startNewSession(homeProjectId ?? null);
      await refreshThreads();
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const pinThread = async (threadId: string, pinned: boolean): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.pinThread(threadId, pinned);
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const search = async (query: string): Promise<void> => {
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchHits([]);
      return;
    }
    try {
      setErrorCode(null);
      const hits = await ipc.searchThreads(query, 20);
      if (!disposed) {
        setSearchHits(hits);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const jumpToSearchHit = async (hit: SearchHitItem): Promise<void> => {
    await selectThread(hit.threadId);
  };

  const attachImageAsync = async (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
    readonly draftKey?: string;
  }): Promise<void> => {
    const key = input.draftKey ?? draftKey();
    let slotId = '';
    const reserve = (prev: OrderedDraftState): OrderedDraftState => {
      const reserved = reserveImageSlotAt(prev, { label: input.label }, input.pos);
      slotId = reserved.slotId;
      return reserved.state;
    };
    // A captured key whose draft is gone (session deleted mid-flight) takes nothing.
    if (input.draftKey !== undefined) {
      if (!updateLiveDraftForKey(key, reserve)) return;
    } else {
      updateDraftForKey(key, reserve);
    }

    try {
      const base64 = input.contentBase64 ?? (await input.readBase64?.());
      if (!base64) {
        throw new AppearanceIpcError('decode_failed');
      }
      const size = decodeImageDimensionsFromBase64(input.mediaType, base64) ?? input;
      const stored = await ipc.putBlob({
        mediaType: input.mediaType,
        width: size.width,
        height: size.height,
        contentBase64: base64,
      });
      if (disposed) return;
      updateLiveDraftForKey(key, (prev) =>
        resolveImageSlot(prev, slotId, {
          digest: stored.digest,
          mediaType: stored.mediaType,
          width: stored.width,
          height: stored.height,
        }),
      );
    } catch (err) {
      if (disposed) return;
      const code = err instanceof AppearanceIpcError ? err.code : 'upload_failed';
      updateLiveDraftForKey(key, (prev) => failImageSlot(prev, slotId, code));
    }
  };

  /**
   * The model reads the prompt text, so an attached session ("session:<threadId>" reference) is
   * expanded into that session's transcript after the person's own words. The whole prompt must
   * stay within `thread.send`'s UTF-8 byte limit, so the transcripts share the bytes the person's
   * words leave, and each keeps its newest turns. A session that can't be read, or that no room is
   * left for, keeps only its bracketed reference.
   */
  const withSessionContext = async (prompt: string, draft: OrderedDraftState): Promise<string> => {
    const seen = new Set<string>();
    const found: { header: string; transcript: string }[] = [];
    for (const part of draft.parts) {
      if (part.kind !== 'forge_ref' || part.kindTag !== 'session') continue;
      const threadId = part.refId.startsWith('session:')
        ? part.refId.slice('session:'.length)
        : part.refId;
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      try {
        // Read to the end: rows come oldest first, and the newest turns are the ones kept.
        const { title, rows } = await fetchAllThreadRows(
          threadId,
          ATTACHED_SESSION_MAX_PAGES,
          // Reading another session to attach it must never start that session's queued turn.
          true,
        );
        const transcript = parseRowsIntoTurns(rows, new Map(), threadId)
          .map((turn) =>
            [
              `User: ${turn.prompt.trim()}`,
              turn.assistantText.trim() && `Assistant: ${turn.assistantText.trim()}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          )
          .join('\n\n');
        if (!transcript) continue;
        found.push({
          header: sessionContextHeader(title || part.label, part.refId),
          transcript,
        });
      } catch {
        // Unreadable session: the bracketed reference in the prompt still names it.
      }
    }
    return fitSessionContext(prompt, found);
  };

  const sendCurrentDraft: ChatSession['sendCurrentDraft'] = async (effortOverride) => {
    if (sendingDraft) return 'rejected';
    const keyBefore = draftKey();
    const draft = getDraftForKey(keyBefore);
    const prompt = toPlainPrompt(draft);
    if (!prompt) return 'rejected';
    if (utf8Length(prompt) > THREAD_SEND_PROMPT_MAX_BYTES) {
      setErrorCode('prompt_too_long');
      return 'rejected';
    }

    let parts: ReturnType<typeof toWireParts>;
    try {
      parts = toWireParts(draft);
    } catch {
      setErrorCode('pending_images');
      return 'rejected';
    }

    sendingDraft = true;
    let settledOutcome: 'accepted' | 'unknown' | null = null;
    try {
      setErrorCode(null);
      const selection = turnSelection(effortOverride);
      let targetThreadId = activeThreadId();
      const lastTurn = activeThread()?.turns.at(-1);
      const handoff = lastTurn?.handoffs.at(-1);
      const currentRoute = handoff?.targetRoute ?? lastTurn?.route;
      const currentHarnessId = handoff ? handoff.targetHarnessId : lastTurn?.harnessId;
      if (
        targetThreadId &&
        currentRoute &&
        (currentRoute !== selection.route ||
          (selection.route === 'acp' && currentHarnessId !== selection.harnessId))
      ) {
        if (
          !(await switchThreadHarness(selection.route, selection.harnessId, {
            replayMode: switchReplayOverride() ?? undefined,
            targetModelId: selection.modelId,
            targetProviderId: selection.providerId,
          }))
        ) {
          return 'rejected';
        }
      }
      if (!targetThreadId) {
        const draftProjectId = newSessionProjectId();
        const accepted = await ipc.createThread(truncateToGraphemes(draftTitle(draft), 64));
        targetThreadId = accepted.threadId;
        // Bind the thread to the draft's project before its first turn runs. If that fails, the
        // turn must not run somewhere else: drop the empty thread and keep the draft to retry.
        let checkout: NewSessionCheckout | undefined;
        try {
          checkout = await options.onNewSessionThreadCreated?.(targetThreadId, draftProjectId);
        } catch (err) {
          captureError(err);
          try {
            await ipc.deleteThread?.(targetThreadId);
          } catch {
            // Left behind empty; it holds no turns.
          }
          void refreshThreads();
          return 'rejected';
        }
        const createdFor = targetThreadId;
        setAgentPicks(({ [keyBefore]: _moved, ...rest }) => ({
          ...rest,
          [createdFor]: selection.presetId,
        }));
        const draftPermission = chatPermissions()[keyBefore];
        if (draftPermission !== undefined) {
          const createdId = targetThreadId;
          setChatPermissions(({ [keyBefore]: _moved, ...rest }) => ({
            ...rest,
            [createdId]: draftPermission,
          }));
        }
        setLastNewSessionThread({
          threadId: targetThreadId,
          projectId: draftProjectId,
          draftKey: keyBefore,
          ...(checkout?.branch
            ? { branch: checkout.branch, worktree: checkout.worktree === true }
            : {}),
        });
      }
      // What the model reads: the person's words plus any attached session's transcript.
      const modelPrompt = await withSessionContext(prompt, draft);
      let sentViaAhp = false;
      const ahpTurn = ahp ? ahpSendable(selection, parts) : null;
      if (ahp && ahpTurn) {
        const result = await ahp.dispatch({
          type: 'send_turn',
          threadId: targetThreadId,
          prompt: modelPrompt,
          ...ahpTurn,
        });
        if (result.status === 'rejected') {
          setErrorCode(AHP_ERROR_CODE[result.errorCode]);
          return 'rejected';
        }
        // No ACK in time: the turn may already have started, so never resend it over v1.
        if (result.status === 'timeout') {
          setErrorCode('ahp_timeout');
          settledOutcome = 'unknown';
          await hydrateThread(targetThreadId);
          return 'unknown';
        }
        sentViaAhp = result.status === 'ok';
      }
      let turnId: string | null = null;
      if (!sentViaAhp) {
        const res = await ipc.sendTurn({
          threadId: targetThreadId,
          prompt: modelPrompt,
          ...selection,
          parts,
        });
        turnId = res.turnId;
      }
      settledOutcome = 'accepted';
      // Clear only the draft this send consumed. If the person edited that draft while the send
      // was in flight, their newer text stays.
      if (drafts.get(keyBefore) === draft) {
        updateDraftForKey(keyBefore, () => createOrderedDraft());
        // Now, not in a moment: a sent message must not be back as a draft after a crash.
        void draftSaver?.flush();
      }
      if (targetThreadId !== keyBefore) drafts.set(targetThreadId, createOrderedDraft());
      setDraftVersion((v) => v + 1);
      if (turnId) {
        displayBytes.set(turnId, 0);
        thoughtDisplayBytes.set(turnId, 0);
      }
      await refreshThreads();
      await hydrateThread(targetThreadId);
      return 'accepted';
    } catch (err) {
      captureError(err);
      return settledOutcome ?? 'rejected';
    } finally {
      sendingDraft = false;
    }
  };

  const listQueue: ChatSession['listQueue'] = async (threadIdOverride) => {
    const tid = threadIdOverride ?? activeThreadId();
    if (!tid || !ipc.listQueue) return [];
    const since = queueVersion(tid);
    try {
      const res = await ipc.listQueue(tid);
      applyQueueReply(tid, res.items, since);
      return queuedByThread()[tid] ?? res.items;
    } catch {
      return queuedByThread()[tid] ?? [];
    }
  };

  const sendMidStream: ChatSession['sendMidStream'] = async (mode, prompt, draft) => {
    const clean = prompt.trim();
    const tid = activeThreadId();
    if (!clean || !tid) return false;
    if (utf8Length(clean) > THREAD_SEND_PROMPT_MAX_BYTES) {
      setErrorCode('prompt_too_long');
      return false;
    }
    try {
      setErrorCode(null);
      const attached = draft?.parts.some((part) => part.kind !== 'text' && part.kind !== 'mention');
      const hasImage = draft?.parts.some(
        (part) => part.kind === 'image' || part.kind === 'browser_annotation',
      );
      if (draft) rememberAnnotations(draft);
      const selection = turnSelection();
      const accepted = await ipc.sendTurn({
        threadId: tid,
        prompt: draft && attached ? await withSessionContext(clean, draft) : clean,
        ...(draft && attached ? { parts: toWireParts(draft) } : {}),
        ...selection,
        queueMode: hasImage ? 'queue' : mode,
      });
      // The turn can end just before this send lands; the engine then starts a fresh turn
      // instead of buffering (no `queue.updated`, `firstSeq` past the `'0'` buffered marker).
      // Hydrate like a regular send so that turn shows up and streams.
      if (accepted.firstSeq !== '0') {
        if (accepted.turnId) {
          displayBytes.set(accepted.turnId, 0);
          thoughtDisplayBytes.set(accepted.turnId, 0);
        }
        await refreshThreads();
        await hydrateThread(tid);
        return true;
      }
      // No follow-up queue.list: the engine pushes `queue.updated` for the enqueue, and a
      // racing list reply could only be older than that push. Clients without the push
      // channel still refresh explicitly.
      if (!ipc.subscribeQueue) await listQueue(tid);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const cancelQueued: ChatSession['cancelQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.cancelQueued) return false;
    const since = queueVersion(tid);
    try {
      setErrorCode(null);
      const res = await ipc.cancelQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const promoteQueued: ChatSession['promoteQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.promoteQueued) return false;
    const since = queueVersion(tid);
    try {
      setErrorCode(null);
      const res = await ipc.promoteQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const rewindTurn: ChatSession['rewindTurn'] = async (turnId, scope, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.rewindTurn) return null;
    try {
      setErrorCode(null);
      return await ipc.rewindTurn({
        threadId: tid,
        turnId,
        ...(scope ? { scope } : {}),
      });
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const stopActiveTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const viaAhp = ahp ? ahpSettled(await ahp.dispatch({ type: 'abort_turn', threadId })) : false;
      if (!viaAhp) {
        await ipc.stopTurn(threadId, turnId);
      }
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const retryTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      // A retry runs with what the composer shows now, unless that is for another harness.
      const turn = activeThread()?.turns.find((entry) => entry.turnId === turnId);
      const {
        harnessId,
        modelId: model,
        providerId: provider,
        effort: level,
        permission: access,
      } = turnSelection();
      const res = await ipc.retryTurn(
        threadId,
        turnId,
        turn?.route === 'acp' && turn.harnessId === harnessId
          ? {
              ...(model ? { modelId: model } : {}),
              ...(provider ? { providerId: provider } : {}),
              ...(level ? { effort: level } : {}),
              ...(access ? { permission: access } : {}),
            }
          : undefined,
      );
      if (res.turnId) {
        displayBytes.set(res.turnId, 0);
        thoughtDisplayBytes.set(res.turnId, 0);
      }
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const splitFromTurn = async (turnId: string, caretByte: number): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const split = await ipc.splitTurn(threadId, turnId, caretByte);
      await refreshThreads();
      await hydrateThread(split.threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const toggleChecklistItem = async (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      setErrorCode(null);
      const before = checklistItems();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              { type: 'toggle_checklist', threadId, checklistItemId: itemId, completed: checked },
              {
                apply: () =>
                  setChecklistItems(
                    before.map((item) => (item.itemId === itemId ? { ...item, checked } : item)),
                  ),
                rollback: () => setChecklistItems(before),
              },
            ),
          )
        : false;
      if (viaAhp) {
        // Last-write-wins on the engine; v1 stays authoritative for the new revision.
        setChecklistStale(false);
        await refreshChecklist();
        return;
      }
      const res = await ipc.toggleChecklist({
        threadId,
        turnId,
        itemId,
        expectedRevision,
        checked,
      });
      if (res.kind === 'stale') {
        setChecklistStale(true);
        setChecklistItems((prev) =>
          prev.map((item) =>
            item.itemId === itemId
              ? {
                  ...item,
                  revision: res.payload.currentRevision,
                  checked: res.payload.checked,
                }
              : item,
          ),
        );
        return;
      }
      setChecklistStale(false);
      await refreshChecklist();
    } catch (err) {
      captureError(err);
    }
  };

  const refreshChecklist = async (): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      const items = await ipc.getChecklist(threadId, turnId);
      if (!disposed) {
        setChecklistItems(items);
        setChecklistStale(false);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const refreshAttachments = async (explicitThreadId?: string): Promise<void> => {
    const threadId = explicitThreadId ?? activeThreadId();
    if (!threadId) return;
    await hydrateAttachmentsForThread(threadId);
  };

  const grantAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.issueGrant(refId, 'read');
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const revokeAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.revokeGrant(refId);
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const commentOnPassage = (anchor: PassageAnchor): void => {
    const quote = formatAnchoredPassageQuote(anchor);
    updateCurrentDraft((prev) => ({
      ...prev,
      parts: [...prev.parts, { id: `quote-${prev.nextSeq}`, kind: 'text', text: quote }],
      nextSeq: prev.nextSeq + 1,
    }));
  };

  const addPassageToNotes = (anchor: PassageAnchor): void => {
    const id = `note-${anchor.messageId}-${anchor.utf16Start}-${notes().length + 1}`;
    setNotes((prev) => [...prev, { id, anchor, createdAt: Date.now() }]);
  };

  const togglePassageThumbsUp = (messageId: string): void => {
    setThumbsUp((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }));
  };

  const jumpToNote = async (note: SavedNote): Promise<void> => {
    setHighlightedAnchor(note.anchor);
  };

  const openSideChat = (anchor: PassageAnchor): void => {
    setSideChat((prev) => ({
      open: true,
      anchor,
      entries: prev.entries,
    }));
  };

  const hideSideChat = (): void => {
    setSideChat((prev) => ({ ...prev, open: false }));
  };

  const discardSideChat = (): void => {
    setSideChat({ open: false, anchor: null, entries: [] });
  };

  const askSideChat = (question: string): void => {
    const trimmed = question.trim();
    if (!trimmed) return;
    setSideChat((prev) => {
      const nextEntries: SideChatEntry[] = [
        ...prev.entries,
        { id: `sc-u-${prev.entries.length + 1}`, role: 'user', text: trimmed },
        {
          id: `sc-a-${prev.entries.length + 2}`,
          role: 'assistant',
          text: prev.anchor
            ? `Aside on "${truncateToGraphemes(prev.anchor.text, 64)}": ${trimmed}`
            : `Scratch reply: ${trimmed}`,
        },
      ];
      return { ...prev, entries: nextEntries };
    });
  };

  const promoteSideChat = async (): Promise<void> => {
    const state = sideChat();
    const lines: string[] = [];
    if (state.anchor) {
      lines.push(formatAnchoredPassageQuote(state.anchor).trimEnd());
    }
    for (const entry of state.entries) {
      lines.push(`${entry.role === 'user' ? 'Question' : 'Note'}: ${entry.text}`);
    }
    const prompt = lines.join('\n').trim();
    if (!prompt) {
      discardSideChat();
      return;
    }
    const selection = turnSelection();
    let threadId = activeThreadId();
    if (!threadId) {
      threadId = await createAndOpenThread(truncateToGraphemes(prompt, 64));
    }
    if (!threadId) return;
    try {
      await ipc.sendTurn({
        threadId,
        prompt,
        ...selection,
      });
      discardSideChat();
      await refreshThreads();
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  /** One v1 refresh per AHP tick: frames say *what* changed; v1 stays the source of truth. */
  const onAhpEnvelopes = async (envelopes: readonly AhpEnvelope[]): Promise<void> => {
    if (disposed) return;
    const active = activeThreadId();
    let turnChanged = false;
    let gatesChanged = false;
    let checklistChanged = false;
    let otherThreadTurn = false;
    for (const envelope of envelopes) {
      const kind = envelope.payload.kind;
      if (envelope.threadId !== active) {
        if (kind === 'turn.status') otherThreadTurn = true;
        continue;
      }
      if (kind === 'turn.status') turnChanged = true;
      else if (kind === 'gate.status') gatesChanged = true;
      else if (kind === 'checklist.status') checklistChanged = true;
    }
    try {
      if (active && turnChanged) {
        await hydrateThread(active);
      } else if (active) {
        if (gatesChanged) {
          const pending = await ipc.listApprovals(active).catch(() => pendingApprovals());
          if (!disposed && activeThreadId() === active) setPendingApprovals(pending);
        }
        if (checklistChanged) await refreshChecklist();
      }
      if (turnChanged || otherThreadTurn) await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const unsubscribeAhp = ahp?.subscribe({
    envelopes: (envelopes) => {
      void onAhpEnvelopes(envelopes);
    },
    fullReload: () => {
      const active = activeThreadId();
      if (active) void hydrateThread(active);
      void refreshThreads();
    },
  });

  // `/state` paths whose save failed, per block (`threadId turnId blockId`), each with the sequence
  // number of the newest op that failed there. Retry does not resend those ops: it sends the block's
  // current value at each path, so it can never undo, repeat or reorder an edit. Session-owned so a
  // remounted, scrolled-away or other-thread block can still retry; each block's `localSaveError` is
  // derived from it in `genUiBlocksForTurn`.
  const failedLocalOps = new Map<string, Map<string, number>>();
  // Failed lists that held a `test` op, per block: the list as sent, and each failed path it owns
  // with the sequence number it failed at. A path belongs to the newest edit that failed there, so a
  // newer failure (guarded or not) takes it over. Retry sends each list that still owns a path as a
  // single save: its own ops as they were, so every test sees what it saw the first time, then the
  // current value of each value it changed, so the save ends on what the block shows.
  const failedLocalGuards = new Map<
    string,
    { readonly ops: readonly JsonPatchOp[]; readonly owned: ReadonlyMap<string, number> }[]
  >();
  const [failedLocalVersion, setFailedLocalVersion] = createSyncedSignal(0);
  const bumpFailedLocal = (): void => {
    if (!disposed) setFailedLocalVersion((v) => v + 1);
  };
  const localBlockKey = (threadId: string, turnId: string, blockId: string): string =>
    `${threadId} ${turnId} ${blockId}`;
  const genUiBlocksForTurn = (turnId: string): readonly GenUiBlockState[] => {
    const thread = activeThread();
    const currentThreadId = activeThreadId();
    const hydrated = thread?.turns.find((t) => t.turnId === turnId)?.genUiBlocks ?? [];
    // A live block belongs to the turn that owns it in hydrated history. An edit that arrived before
    // that history loaded (another thread was active) is stored under the edit turn; without this it
    // would render under both turns once the thread hydrates.
    const hydratedOwner = new Map<string, string>();
    for (const t of thread?.turns ?? []) {
      for (const b of t.genUiBlocks ?? []) hydratedOwner.set(b.blockId, t.turnId);
    }
    // One live copy per block; the copy stored under this turn wins over one stored elsewhere.
    const liveById = new Map<string, GenUiBlockState>();
    const ownLive: GenUiBlockState[] = [];
    for (const [storedTurnId, list] of Object.entries(liveGenUiByTurn())) {
      for (const b of list) {
        if (currentThreadId && b.threadId !== currentThreadId) continue;
        if ((hydratedOwner.get(b.blockId) ?? storedTurnId) !== turnId) continue;
        if (storedTurnId === turnId) ownLive.push(b);
        else if (!liveById.has(b.blockId)) liveById.set(b.blockId, b);
      }
    }
    for (const b of ownLive) liveById.set(b.blockId, b);
    const live = [...liveById.values()];
    const merged = mergeGenUiBlocks(hydrated, live);
    failedLocalVersion();
    if (failedLocalOps.size === 0 && !merged.some((b) => b.localSaveError)) return merged;
    return merged.map((b) => {
      const failing =
        (failedLocalOps.get(localBlockKey(b.threadId || currentThreadId || '', turnId, b.blockId))
          ?.size ?? 0) > 0;
      return Boolean(b.localSaveError) === failing
        ? b
        : { ...b, localSaveError: failing || undefined };
    });
  };

  const updateLiveGenUiBlock = (
    turnId: string,
    blockId: string,
    updater: (existing: GenUiBlockState) => GenUiBlockState,
  ): void => {
    const currentList = genUiBlocksForTurn(turnId);
    const existing = currentList.find((b) => b.blockId === blockId);
    if (!existing) return;
    const nextBlock = updater(existing);
    setLiveGenUiByTurn((prev) => {
      const turnList = prev[turnId] ?? currentList;
      const idx = turnList.findIndex((b) => b.blockId === blockId);
      const updated =
        idx >= 0 ? turnList.map((b, i) => (i === idx ? nextBlock : b)) : [...turnList, nextBlock];
      // `existing` is the displayed copy; once it is stored under the owning turn, drop the rest.
      const rest = withoutLiveAliases(prev, turnId, existing.threadId, blockId);
      return { ...rest, [turnId]: updated };
    });
  };

  const latestUiActionByBlock = new Map<string, string>();

  const submitUiInteraction = async (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }): Promise<PayloadOf<'ui_action_result'> | null> => {
    const threadId = activeThreadId();
    if (!threadId || !SafeJsonSchema.safeParse(input.value).success) return null;
    const actionId = `act-${Date.now().toString(36)}-${++genUiActionSeq}`;
    const componentKey = extractSubmittedComponentKey(input.value);
    updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => {
      if (componentKey) {
        return {
          ...existing,
          childSubmissions: {
            ...(existing.childSubmissions ?? {}),
            [componentKey]: {
              status: 'submitting',
              rejectionCode: undefined,
              transportError: undefined,
            },
          },
        };
      }
      return {
        ...existing,
        status: 'submitting',
        rejectionCode: undefined,
        transportError: undefined,
      };
    });

    const blockKey = componentKey
      ? `${input.turnId}:${input.blockId}:${componentKey}`
      : `${input.turnId}:${input.blockId}`;
    latestUiActionByBlock.set(blockKey, actionId);

    let transportFailed = false;
    const result: PayloadOf<'ui_action_result'> = ipc.submitUiInteraction
      ? await ipc
          .submitUiInteraction({
            threadId,
            turnId: input.turnId,
            blockId: input.blockId,
            actionId,
            interaction: { kind: 'submit', value: input.value },
          })
          .catch(() => {
            transportFailed = true;
            return {
              threadId,
              turnId: input.turnId,
              blockId: input.blockId,
              actionId,
              status: 'rejected' as const,
              code: 'invalid_value' as const,
            };
          })
      : {
          threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId,
          status: 'ok',
        };

    if (!disposed && latestUiActionByBlock.get(blockKey) === actionId) {
      if (transportFailed) {
        // Distinguish uncertain IPC transport failure from a confirmed `stale_action`:
        // keep the card retryable and reconcile with the engine via hydrateThread.
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiTransportErrorToBlock(existing, componentKey),
        );
        void hydrateThread(threadId, true).catch(() => undefined);
      } else {
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiActionResultToBlock(existing, result, input.value, componentKey),
        );
        if (result.status === 'ok') {
          void hydrateThread(threadId, true).catch(() => undefined);
        }
      }
    }
    return result;
  };

  const isSameOrBelow = (path: string, ancestor: string): boolean =>
    path === ancestor || path.startsWith(`${ancestor}/`);
  // Newest accepted op for each block slot. A slot is the op's path when the op sets one value
  // (`add` / `replace`, not an array append, no other op of its list at, above or below that path);
  // any other op gets a slot of its own, so it is always sent and kept in order. Reserved when a
  // dispatch or retry accepts its ops, so an op that waits behind an earlier batch is dropped (not
  // sent, not marked failed) once a later edit of the same path has been accepted.
  type LocalReservation = { readonly seq: number; readonly slot: string };
  // `tests` are the test ops of the op's list (its value counts only where they hold), and
  // `applied` is false when the list's tests failed on the block it was shown on.
  type LocalOpEntry = {
    readonly seq: number;
    readonly op: JsonPatchOp;
    readonly tests: readonly JsonPatchOp[];
    readonly applied: boolean;
  };
  const localOpSeq = new Map<string, LocalOpEntry>();
  let localOpCounter = 0;
  const retryingLocal = new Set<string>();
  // Ops Retry made from a block's current value (and not from an edit), so a guarded list that
  // fails again is replayed from its own ops, without them.
  const retryValueOps = new WeakSet<JsonPatchOp>();
  // For each op of a guarded list, what each value the list changes held on the block just before
  // the list was shown, so Retry can save a parent around that list without its newer value.
  const guardCheckpoints = new WeakMap<
    JsonPatchOp,
    ReadonlyMap<string, { readonly found: boolean; readonly value: unknown }>
  >();
  // Saves in flight, per block, with the paths their ops touch. A save waits for every one in flight
  // that touches the same value, at, above or below it, so saves of one value (an edit, a Retry)
  // reach the engine in the order they were made and the newest is recorded last.
  const localInFlight = new Map<
    string,
    { readonly paths: readonly string[]; readonly settled: Promise<void> }[]
  >();
  const opPaths = (ops: readonly JsonPatchOp[]): string[] =>
    ops.flatMap((op) => (op.op === 'move' || op.op === 'copy' ? [op.path, op.from] : [op.path]));
  const overlappingFlights = (key: string, ops: readonly JsonPatchOp[]): Promise<void>[] => {
    const mine = opPaths(ops);
    return (localInFlight.get(key) ?? [])
      .filter((flight) =>
        flight.paths.some((a) => mine.some((b) => isSameOrBelow(a, b) || isSameOrBelow(b, a))),
      )
      .map((flight) => flight.settled);
  };
  // Newest saved op that set the whole value at a path, per `key path`; a failure of an older op at
  // or below that path is not recorded, since that save already carried the newer value.
  const savedLocalSeq = new Map<string, number>();

  // An `add` at an array index or `-` inserts (and shifts items) rather than setting one value,
  // so it gets a slot of its own; a numeric object key is treated the same, which only sends more.
  const setsOneValue = (op: JsonPatchOp): boolean =>
    op.op === 'replace' || (op.op === 'add' && !/\/(-|\d+)$/.test(op.path));
  const slotsFor = (
    ops: readonly JsonPatchOp[],
  ): { readonly op: JsonPatchOp; readonly slot: string }[] =>
    ops.map((op) => {
      const alone =
        setsOneValue(op) &&
        ops.every(
          (other) =>
            other === op ||
            (!isSameOrBelow(other.path, op.path) && !isSameOrBelow(op.path, other.path)),
        );
      return { op, slot: alone ? op.path : `${op.path}#${++localOpCounter}` };
    });

  const reserveLocalOps = (
    key: string,
    entries: readonly { readonly op: JsonPatchOp; readonly slot: string }[],
    applied = true,
  ): Map<JsonPatchOp, LocalReservation> => {
    const reserved = new Map<JsonPatchOp, LocalReservation>();
    const tests = entries.map((e) => e.op).filter((op) => op.op === 'test');
    for (const { op, slot } of entries) {
      const seq = ++localOpCounter;
      localOpSeq.set(`${key} ${slot}`, { seq, op, tests, applied });
      reserved.set(op, { seq, slot });
    }
    return reserved;
  };
  const isCurrentLocalOp = (key: string, reservation: LocalReservation | undefined): boolean =>
    reservation !== undefined &&
    localOpSeq.get(`${key} ${reservation.slot}`)?.seq === reservation.seq;
  // Whole values the block's later edits set at, above or below what `ops` changed, oldest first,
  // each with its list's tests: kept on top of a refused list once it is shown. An edit whose tests
  // failed where it was shown changed nothing, so it is left out.
  const newerLocalOps = (
    key: string,
    ops: readonly JsonPatchOp[],
    seqs: readonly number[],
  ): LocalOpEntry[] =>
    [...localOpSeq]
      .filter(
        ([slotKey, entry]) =>
          slotKey.startsWith(`${key} `) &&
          entry.applied &&
          setsWholeValue(entry.op) &&
          ops.some(
            (op, i) =>
              op.op !== 'test' &&
              entry.seq > (seqs[i] ?? 0) &&
              opPaths([op]).some(
                (path) => isSameOrBelow(path, entry.op.path) || isSameOrBelow(entry.op.path, path),
              ),
          ),
      )
      .map(([, entry]) => entry)
      .sort((a, b) => a.seq - b.seq);

  // The path whose whole value Retry sends for a path an op changed: cut at the first array index
  // or append (`-`), so a list is always sent whole and an insert or append is never repeated. A
  // numeric object key is cut there too, which only sends a larger value.
  const wholeValuePath = (path: string): string => {
    const segments = path.split('/');
    const cut = segments.findIndex((seg, i) => i > 0 && (seg === '-' || /^\d+$/.test(seg)));
    return cut < 0 ? path : segments.slice(0, cut).join('/');
  };
  const changedPaths = (op: JsonPatchOp): string[] => {
    if (op.op === 'test') return [];
    const paths = [wholeValuePath(op.path)];
    if (op.op === 'move') paths.push(wholeValuePath(op.from));
    return paths;
  };
  // A saved op that set the whole value at its path (not a list item or append).
  const setsWholeValue = (op: JsonPatchOp): boolean =>
    (op.op === 'add' || op.op === 'replace' || op.op === 'remove') &&
    wholeValuePath(op.path) === op.path;
  const savedAtOrAbove = (key: string, path: string): number => {
    let newest = 0;
    const segments = path.split('/');
    for (let i = 2; i <= segments.length; i += 1) {
      newest = Math.max(newest, savedLocalSeq.get(`${key} ${segments.slice(0, i).join('/')}`) ?? 0);
    }
    return newest;
  };

  const markLocalSaved = (key: string, op: JsonPatchOp, seq: number): void => {
    if (!setsWholeValue(op)) return;
    const savedKey = `${key} ${op.path}`;
    savedLocalSeq.set(savedKey, Math.max(savedLocalSeq.get(savedKey) ?? 0, seq));
    const failed = failedLocalOps.get(key);
    if (!failed) return;
    let changed = false;
    for (const [path, failedSeq] of [...failed]) {
      if (failedSeq < seq && isSameOrBelow(path, op.path)) {
        failed.delete(path);
        changed = true;
      }
    }
    if (!changed) return;
    if (failed.size === 0) failedLocalOps.delete(key);
    pruneLocalGuards(key);
    bumpFailedLocal();
  };
  // Clears the failures named in `clears` (path to the failure's seq) that no newer one replaced.
  const clearLocalFailures = (
    key: string,
    clears: ReadonlyMap<string, number> | undefined,
  ): void => {
    const failed = failedLocalOps.get(key);
    if (!failed || !clears) return;
    let changed = false;
    for (const [path, seq] of clears) {
      if (failed.get(path) === seq) {
        failed.delete(path);
        changed = true;
      }
    }
    if (!changed) return;
    if (failed.size === 0) failedLocalOps.delete(key);
    pruneLocalGuards(key);
    bumpFailedLocal();
  };
  // A guarded list owns a failed path while that path's newest failure is its own.
  const guardOwns = (
    key: string,
    guard: { readonly owned: ReadonlyMap<string, number> },
    path: string,
  ): boolean => {
    const seq = failedLocalOps.get(key)?.get(path);
    return seq !== undefined && seq === guard.owned.get(path);
  };
  // Drops guarded lists that no longer own a failed path.
  const pruneLocalGuards = (key: string): void => {
    const guards = failedLocalGuards.get(key);
    if (!guards) return;
    const left = guards.filter((g) => [...g.owned.keys()].some((path) => guardOwns(key, g, path)));
    if (left.length > 0) failedLocalGuards.set(key, left);
    else failedLocalGuards.delete(key);
  };
  const markLocalFailed = (key: string, op: JsonPatchOp, seq: number): string[] => {
    const recorded: string[] = [];
    for (const path of changedPaths(op)) {
      if (savedAtOrAbove(key, path) > seq) continue;
      let failed = failedLocalOps.get(key);
      if (!failed) {
        failed = new Map();
        failedLocalOps.set(key, failed);
      }
      failed.set(path, Math.max(failed.get(path) ?? 0, seq));
      recorded.push(path);
    }
    if (recorded.length > 0) bumpFailedLocal();
    return recorded;
  };

  // Sends ops in batches that fit one interaction, in order. Each batch first waits for saves in
  // flight that touch the same values, then drops ops a later edit has replaced. A list with a `test`
  // op is never split, since a failed test only guards the ops sent with it. A batch over the
  // interaction budget (one value too large to save) fails here without a send. The paths of a
  // failed batch's ops are kept in `failedLocalOps`, and a failed list with tests in
  // `failedLocalGuards`. `refresh` (Retry) reads each op's value again just before its batch is
  // sent, so an edit accepted while it waited is carried, not overwritten. `onNotSaved` gets a batch
  // the engine refused or that was never sent, so it is known not to be in history.
  // A value Retry read from the block (read again just before its save) that the list's own last
  // write there already sets, so sending it again would only add bytes and ops.
  const repeatsOwnWrite = (op: JsonPatchOp, before: readonly JsonPatchOp[]): boolean => {
    if (!retryValueOps.has(op)) return false;
    const last = before.findLast(
      (prev) =>
        prev.op !== 'test' &&
        opPaths([prev]).some((p) => isSameOrBelow(p, op.path) || isSameOrBelow(op.path, p)),
    );
    if (!last || last.path !== op.path || !setsWholeValue(last)) return false;
    if (op.op === 'remove' || last.op === 'remove') return op.op === last.op;
    // A `replace` does nothing where the value is missing (as in history that lacks it), unless an
    // earlier `add` of the list set that value and nothing removed it since.
    if (last.op === 'replace') {
      const i = before.lastIndexOf(last);
      const setter = before
        .slice(0, i)
        .findLast(
          (prev) =>
            prev.op !== 'test' &&
            opPaths([prev]).some((p) => isSameOrBelow(p, op.path) || isSameOrBelow(op.path, p)),
        );
      if (setter?.op !== 'add' || setter.path !== op.path) return false;
    } else if (last.op !== 'add') return false;
    return (
      'value' in last && 'value' in op && JSON.stringify(last.value) === JSON.stringify(op.value)
    );
  };

  const sendLocalOps = async (
    threadId: string,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
    reserved: Map<JsonPatchOp, LocalReservation>,
    refresh?: (op: JsonPatchOp) => JsonPatchOp,
    onNotSaved?: (batch: readonly JsonPatchOp[], newer: readonly LocalOpEntry[]) => void,
    clears?: ReadonlyMap<string, number>,
  ): Promise<boolean> => {
    if (ops.length === 0 || !ipc.submitUiInteraction) return true;
    const submit = ipc.submitUiInteraction;
    const key = localBlockKey(threadId, turnId, blockId);
    const batches = ops.some((op) => op.op === 'test') ? [ops] : packPatchBatches(ops);
    let allSaved = true;
    for (const packed of batches) {
      // Checked again after each wait, with no await in between, so the first save to wake sends
      // before the next one looks.
      for (
        let busy = overlappingFlights(key, packed);
        busy.length > 0;
        busy = overlappingFlights(key, packed)
      ) {
        await Promise.all(busy);
      }
      const pairs = packed
        .filter((op) => isCurrentLocalOp(key, reserved.get(op)))
        .map((op) => [op, refresh ? refresh(op) : op] as const)
        .filter(
          ([, op], i, all) =>
            !repeatsOwnWrite(
              op,
              all.slice(0, i).map(([, prev]) => prev),
            ),
        );
      if (pairs.length === 0) continue;
      const current = pairs.map(([op]) => op);
      const batch = pairs.map(([, op]) => op);
      let saved: boolean;
      let refused = false;
      if (
        jsonByteLength(batch) > OPENUI_VAR_SAVE_BUDGET_BYTES ||
        batch.length > MAX_OPS_PER_BATCH
      ) {
        saved = false;
        refused = true;
      } else {
        const done = Promise.withResolvers<void>();
        const flight = { paths: opPaths(batch), settled: done.promise };
        localInFlight.set(key, [...(localInFlight.get(key) ?? []), flight]);
        const actionId = `loc-${Date.now().toString(36)}-${++genUiActionSeq}`;
        try {
          const res = await submit({
            threadId,
            turnId,
            blockId,
            actionId,
            interaction: { kind: 'local', patches: batch },
          });
          saved = res.status !== 'rejected';
          refused = !saved;
        } catch {
          saved = false;
        } finally {
          const left = (localInFlight.get(key) ?? []).filter((f) => f !== flight);
          if (left.length > 0) localInFlight.set(key, left);
          else localInFlight.delete(key);
          done.resolve();
        }
      }
      if (!saved) allSaved = false;
      const owned = new Map<string, number>();
      // A guarded list's values count only where its tests hold when history loads, so its save
      // clears only the failures it was sent to retry, never an older edit's.
      const guarded = batch.some((op) => op.op === 'test');
      if (saved && guarded) clearLocalFailures(key, clears);
      batch.forEach((op, i) => {
        const seq = reserved.get(current[i] ?? op)?.seq ?? 0;
        if (saved) {
          if (!guarded) markLocalSaved(key, op, seq);
          return;
        }
        for (const path of markLocalFailed(key, op, seq)) {
          owned.set(path, Math.max(owned.get(path) ?? 0, seq));
        }
      });
      if (!saved) {
        if (owned.size > 0 && batch.some((op) => op.op === 'test')) {
          failedLocalGuards.set(key, [
            ...(failedLocalGuards.get(key) ?? []),
            { ops: batch, owned },
          ]);
        }
        // A newer failure takes its paths over from older guarded lists.
        pruneLocalGuards(key);
        // Shown as it was sent (so its tests see what they checked), then the later edits it
        // touched, so they stay on top.
        if (refused && onNotSaved) {
          onNotSaved(
            batch,
            newerLocalOps(
              key,
              batch,
              batch.map((op, i) => reserved.get(current[i] ?? op)?.seq ?? 0),
            ),
          );
        }
      }
    }
    return allSaved;
  };

  // The block as it shows now (with its unsaved local edits), in its own thread.
  const currentLocalBlock = (
    threadId: string,
    turnId: string,
    blockId: string,
  ): GenUiBlockState | undefined =>
    threadId === activeThreadId()
      ? genUiBlocksForTurn(turnId).find((b) => b.blockId === blockId)
      : liveGenUiByTurn()[turnId]?.find((b) => b.blockId === blockId && b.threadId === threadId);

  // Shows local ops on the block where it is now: the open thread's block, or a closed thread's
  // cached live block (which would win over its hydrated state on return). With neither, ops kept
  // for that thread's next hydration when `keep` is set. False when they could not be shown.
  const showLocalOps = (
    threadId: string | null | undefined,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
    keep: boolean,
  ): boolean => {
    if (!threadId || threadId === activeThreadId()) {
      updateLiveGenUiBlock(turnId, blockId, (existing) => applyLocalPatchesToBlock(existing, ops));
      return true;
    }
    const isBlock = (b: GenUiBlockState): boolean =>
      b.blockId === blockId && b.threadId === threadId;
    if (liveGenUiByTurn()[turnId]?.some(isBlock)) {
      setLiveGenUiByTurn((prev) => ({
        ...prev,
        [turnId]: (prev[turnId] ?? []).map((b) =>
          isBlock(b) ? applyLocalPatchesToBlock(b, ops) : b,
        ),
      }));
      return true;
    }
    if (!keep) return false;
    const pending = deferredLiveOps.get(threadId) ?? [];
    pending.push({ turnId, blockId, ops });
    deferredLiveOps.set(threadId, pending);
    return true;
  };
  // Every path of `ops` lies at or below a whole value already kept (outside a guarded list) for
  // the block's next hydration, so replaying them after it gives the same result whether or not
  // history has them.
  const coveredByDeferred = (
    threadId: string,
    turnId: string,
    blockId: string,
    ops: readonly JsonPatchOp[],
  ): boolean => {
    const kept = (deferredLiveOps.get(threadId) ?? [])
      .filter(
        (e) =>
          e.turnId === turnId && e.blockId === blockId && !e.ops.some((op) => op.op === 'test'),
      )
      .flatMap((e) => e.ops)
      .filter((op) => op.op !== 'remove' && setsWholeValue(op))
      .map((op) => op.path);
    return opPaths(ops).every((path) => kept.some((whole) => isSameOrBelow(path, whole)));
  };

  const dispatchUiLocalPatch = async (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }): Promise<boolean> => {
    const safePatches = input.patches.filter(
      (op) =>
        (op.path === '/state' || op.path.startsWith('/state/')) &&
        ((op.op !== 'move' && op.op !== 'copy') ||
          op.from === '/state' ||
          op.from.startsWith('/state/')),
    );
    if (safePatches.length === 0) return true;
    const threadId = input.threadId ?? activeThreadId();
    // History loaded later may already hold a closed thread's ops, so they are kept for it only
    // when applying them again gives the same result: a list of whole values, or a list whose every
    // path lies under a whole value kept before it. Others (a guarded list, an append, an insert,
    // `move`, `copy`) wait for history, or are shown once the engine refuses them, since history
    // then cannot hold them.
    const repeatable =
      safePatches.every(setsWholeValue) ||
      (threadId != null && coveredByDeferred(threadId, input.turnId, input.blockId, safePatches));
    // A list whose tests fail on the block it is shown on changes nothing there.
    const shownOn = threadId ? currentLocalBlock(threadId, input.turnId, input.blockId) : undefined;
    const applied =
      !shownOn ||
      !safePatches.some((op) => op.op === 'test') ||
      applyLocalPatchesToBlock(shownOn, safePatches).state !== shownOn.state;
    if (shownOn && safePatches.some((op) => op.op === 'test')) {
      const checkpoint = new Map<string, { readonly found: boolean; readonly value: unknown }>();
      for (const path of safePatches.flatMap(changedPaths)) {
        if (!checkpoint.has(path)) checkpoint.set(path, readBlockStateAt(shownOn, path));
      }
      for (const op of safePatches) guardCheckpoints.set(op, checkpoint);
    }
    const onNotSaved = showLocalOps(threadId, input.turnId, input.blockId, safePatches, repeatable)
      ? undefined
      : (batch: readonly JsonPatchOp[], newer: readonly LocalOpEntry[]): void => {
          const shown = threadId
            ? currentLocalBlock(threadId, input.turnId, input.blockId)
            : undefined;
          if (shown) {
            // Each later edit's value as it shows now, set again over the refused list.
            const keep = newer.map(({ op }): JsonPatchOp => {
              const found = readBlockStateAt(shown, op.path);
              return found.found
                ? { op: 'add', path: op.path, value: found.value }
                : { op: 'remove', path: op.path };
            });
            showLocalOps(threadId, input.turnId, input.blockId, batch, true);
            if (keep.length > 0) showLocalOps(threadId, input.turnId, input.blockId, keep, true);
            return;
          }
          showLocalOps(threadId, input.turnId, input.blockId, batch, true);
          // Each with its own tests, so a later edit that history skips is skipped here too.
          for (const { op, tests } of newer) {
            showLocalOps(threadId, input.turnId, input.blockId, [...tests, op], true);
          }
        };
    if (!threadId || !ipc.submitUiInteraction) return true;
    const key = localBlockKey(threadId, input.turnId, input.blockId);
    const reserved = reserveLocalOps(key, slotsFor(safePatches), applied);
    return sendLocalOps(
      threadId,
      input.turnId,
      input.blockId,
      safePatches,
      reserved,
      undefined,
      onNotSaved,
    );
  };

  const retryUiLocalSave = async (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
  }): Promise<boolean> => {
    const threadId = input.threadId ?? activeThreadId();
    if (!threadId) return true;
    const key = localBlockKey(threadId, input.turnId, input.blockId);
    const failed = failedLocalOps.get(key);
    if (!failed || failed.size === 0) return true;
    // The failed paths stay (and so does the warning) until each one saves; a second Retry while
    // this one is in flight does nothing.
    if (retryingLocal.has(key)) return false;
    const block = currentLocalBlock(threadId, input.turnId, input.blockId);
    if (!block) return false;
    retryingLocal.add(key);
    try {
      // Values at, above or below the read path that it leaves out (a later guarded list's, sent
      // behind that list's own tests), nearest list last. Each is set back to what it held just
      // before that list, so the parent's save keeps what that list's tests check; one whose
      // earlier value is not known is removed below the path, and leaves the path itself unsent.
      // `seq` is the list's failure there: a save newer than it (at, above or below that value)
      // has replaced that list's write, so the saved value is kept. This is checked again each
      // time the value is read, so a save that lands while Retry waits is kept too.
      type Checkpoint = { readonly found: boolean; readonly value: unknown };
      type LeftOut = {
        readonly path: string;
        readonly before: Checkpoint | undefined;
        readonly seq: number | undefined;
      };
      const leftOut = new WeakMap<JsonPatchOp, readonly LeftOut[]>();
      const keysBelow = (path: string, below: string): string[] =>
        below === path
          ? []
          : below
              .slice(path.length + 1)
              .split('/')
              .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
      // Only a value's own keys are followed, never one it inherits.
      const ownChild = (parent: unknown, k: string): Checkpoint =>
        parent !== null && typeof parent === 'object' && Object.hasOwn(parent, k)
          ? { found: true, value: (parent as Record<string, unknown>)[k] }
          : { found: false, value: undefined };
      const descend = (from: Checkpoint | undefined, keys: readonly string[]) => {
        let found = from;
        for (const k of keys) if (found?.found) found = ownChild(found.value, k);
        return found;
      };
      // Sets (or removes, where `to` is missing or not known) the value at `keys` inside `root`.
      const place = (root: unknown, keys: readonly string[], to: Checkpoint | undefined): void => {
        const parentKeys = keys.slice(0, -1);
        const last = keys.at(-1);
        let parent: unknown = root;
        for (const k of parentKeys) parent = ownChild(parent, k).value;
        if (last === undefined || parent === null || typeof parent !== 'object') return;
        const own = Object.hasOwn(parent, last);
        if (Array.isArray(parent)) {
          // An index only, and only one the array holds.
          if (!own || !/^(0|[1-9]\d*)$/.test(last)) return;
          if (to?.found) parent[Number(last)] = structuredClone(to.value);
          else parent.splice(Number(last), 1);
        } else if (to?.found) {
          // Set as an own key (even where the later list removed it), never through a setter.
          Object.defineProperty(parent, last, {
            value: structuredClone(to.value),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else if (own) {
          delete (parent as Record<string, unknown>)[last];
        }
      };
      // Saves (with their seq) of values strictly below `path`.
      const savedBelow = (path: string): [string, number][] => {
        const prefix = `${key} ${path}/`;
        return [...savedLocalSeq]
          .filter(([saved]) => saved.startsWith(prefix))
          .map(([saved, seq]) => [saved.slice(key.length + 1), seq]);
      };
      const replaced = (o: LeftOut): boolean =>
        o.seq === undefined || savedAtOrAbove(key, o.path) > o.seq;
      // The value at `path` as the parent's save should leave it (undefined: not known).
      const resolve = (path: string, omit: readonly LeftOut[]): Checkpoint | undefined => {
        const latest = currentLocalBlock(threadId, input.turnId, input.blockId) ?? block;
        const read = readBlockStateAt(latest, path);
        let found: Checkpoint | undefined = read.found
          ? { found: true, value: omit.length > 0 ? structuredClone(read.value) : read.value }
          : read;
        for (const o of omit) {
          if (replaced(o)) continue;
          if (isSameOrBelow(path, o.path)) {
            // Left out at or above the path: the path holds what it held before that list.
            const before = descend(o.before, keysBelow(o.path, path));
            found = before?.found ? { found: true, value: structuredClone(before.value) } : before;
          } else if (found?.found) {
            place(found.value, keysBelow(path, o.path), o.before);
          } else {
            continue;
          }
          // A value below it saved after that list keeps what it was saved as (with what lists
          // newer than that save changed there left out in turn).
          const seq = o.seq ?? 0;
          for (const [saved, savedSeq] of savedBelow(o.path)) {
            if (savedSeq <= seq) continue;
            const newer = omit.filter((n) => n.seq !== undefined && n.seq > savedSeq);
            if (isSameOrBelow(path, saved)) {
              found = resolve(path, newer);
            } else if (isSameOrBelow(saved, path) && found?.found) {
              place(found.value, keysBelow(path, saved), resolve(saved, newer));
            }
          }
        }
        return found;
      };
      const valueAt = (path: string, omit: readonly LeftOut[] = []): JsonPatchOp | undefined => {
        const found = resolve(path, omit);
        // A later list's value with no known checkpoint is left to that list alone.
        if (!found) return undefined;
        const op: JsonPatchOp = found.found
          ? { op: 'add', path, value: found.value }
          : { op: 'remove', path };
        retryValueOps.add(op);
        if (omit.length > 0) leftOut.set(op, omit);
        return op;
      };
      // Only the current values are read again before each batch; a guarded list's own ops go as
      // they were.
      const refresh = (op: JsonPatchOp): JsonPatchOp =>
        retryValueOps.has(op) ? (valueAt(op.path, leftOut.get(op)) ?? op) : op;
      const outermost = (all: readonly string[]): string[] => {
        const unique = [...new Set(all)];
        return unique.filter(
          (path) => !unique.some((other) => other !== path && isSameOrBelow(path, other)),
        );
      };
      // Each guarded list that still owns a failed path goes as one save: its own ops in their
      // order, then the current value of each value they changed.
      const guards = failedLocalGuards.get(key) ?? [];
      failedLocalGuards.delete(key);
      const guardedPaths = new Set<string>();
      const replays: JsonPatchOp[][] = [];
      const ownedBy: string[][] = [];
      const carriedBy: string[][] = [];
      // Each list's own checkpoints: what each value it changes held just before it.
      const checkpointsBy: Map<string, Checkpoint>[] = [];
      // Each list's failure at each value it changed.
      const seqsBy: ReadonlyMap<string, number>[] = [];
      for (const guard of guards) {
        const own = [...guard.owned.keys()].filter(
          (path) => guardOwns(key, guard, path) && !guardedPaths.has(path),
        );
        if (own.length === 0) continue;
        for (const path of own) guardedPaths.add(path);
        const replay = guard.ops.filter((op) => !retryValueOps.has(op));
        replays.push(replay);
        // Values an earlier Retry carried in this list are carried again, read afresh.
        carriedBy.push(guard.ops.filter((op) => retryValueOps.has(op)).map((op) => op.path));
        ownedBy.push(own);
        const checkpoints = new Map<string, Checkpoint>();
        for (const op of replay) {
          for (const [path, before] of guardCheckpoints.get(op) ?? []) {
            if (!checkpoints.has(path)) checkpoints.set(path, before);
          }
        }
        checkpointsBy.push(checkpoints);
        seqsBy.push(guard.owned);
      }
      // The other failed paths, outermost only: each carries the current value of everything below.
      // One at or above a value a guarded list changed would carry that list's value past its test,
      // so it goes in that list's save instead, after the test.
      let rest = outermost([...failed.keys()].filter((path) => !guardedPaths.has(path)));
      const changedBy = replays.map((replay) => replay.flatMap(changedPaths));
      // Each list goes with the failures (path and seq) its save stands for, cleared once it saves.
      const lists: { ops: JsonPatchOp[]; clears?: Map<string, number> }[] = replays.map(
        (replay, i) => {
          const changed = changedBy[i] ?? [];
          const above = rest.filter((path) => changed.some((c) => isSameOrBelow(c, path)));
          rest = rest.filter((path) => !above.includes(path));
          // A value this list carries leaves out what later guarded lists changed at, above or
          // below it, each set back to that list's own checkpoint (the nearest later list's wins,
          // so it is applied last), so each of those values is saved only where its own list's
          // tests hold. Lists sent before this one have already saved theirs, so only later lists'
          // values are left out.
          const tail = outermost([...changed, ...(carriedBy[i] ?? []), ...above]).flatMap(
            (path) => {
              const omit: LeftOut[] = [];
              for (let j = changedBy.length - 1; j > i; j--) {
                for (const at of new Set(changedBy[j] ?? [])) {
                  if (!isSameOrBelow(at, path) && !isSameOrBelow(path, at)) continue;
                  omit.push({
                    path: at,
                    before: checkpointsBy[j]?.get(at),
                    seq: seqsBy[j]?.get(at),
                  });
                }
              }
              const op = valueAt(path, omit);
              return op ? [op] : [];
            },
          );
          const clears = new Map<string, number>();
          for (const [path, seq] of failed) {
            if (above.includes(path) || ownedBy[i]?.includes(path)) clears.set(path, seq);
          }
          // Read again just before the save, so it carries any edit saved while this list waited;
          // dropped there if the list's own last write sets that same value.
          return { ops: [...replay, ...tail], clears };
        },
      );
      if (rest.length > 0) lists.push({ ops: rest.flatMap((path) => valueAt(path) ?? []) });
      let allSaved = true;
      for (const { ops, clears } of lists) {
        const reserved = reserveLocalOps(key, slotsFor(ops));
        if (
          !(await sendLocalOps(
            threadId,
            input.turnId,
            input.blockId,
            ops,
            reserved,
            refresh,
            undefined,
            clears,
          ))
        ) {
          allSaved = false;
        }
      }
      return allSaved;
    } finally {
      retryingLocal.delete(key);
    }
  };

  const unsubscribeGenUi = ipc.subscribeGenUi?.((payload, frameId) => {
    if (disposed) return;
    setLiveGenUiByTurn((prev) => {
      // If this patch targets an existing blockId from an earlier turn (editMode), update it in-place
      // on its owning turn so the mounted OpenUiRenderer preserves live $variables and local state.
      let targetTurnId = payload.turnId;
      let existingBlock: GenUiBlockState | undefined;
      const isPayloadBlock = (b: GenUiBlockState): boolean =>
        b.blockId === payload.blockId && b.threadId === payload.threadId;
      // The owner in loaded history wins: that is the turn the block is displayed under.
      const currentThread = activeThread();
      let hydratedOwner: { turnId: string; block: GenUiBlockState } | undefined;
      if (currentThread && currentThread.threadId === payload.threadId) {
        for (const t of currentThread.turns) {
          const match = t.genUiBlocks?.find((b) => b.blockId === payload.blockId);
          if (match) {
            hydratedOwner = { turnId: t.turnId, block: match };
            break;
          }
        }
      }
      if (hydratedOwner) {
        targetTurnId = hydratedOwner.turnId;
        // Keep the live copy (and its $variables) if there is one, wherever it was stored.
        existingBlock =
          prev[targetTurnId]?.find(isPayloadBlock) ??
          Object.values(prev).flat().find(isPayloadBlock) ??
          hydratedOwner.block;
      } else {
        for (const [turnKey, list] of Object.entries(prev)) {
          const match = list.find(isPayloadBlock);
          if (match) {
            targetTurnId = turnKey;
            existingBlock = match;
            break;
          }
        }
      }
      const base = withoutLiveAliases(prev, targetTurnId, payload.threadId, payload.blockId);
      const existingList = base[targetTurnId] ?? [];
      const idx = existingList.findIndex(
        (b) => b.blockId === payload.blockId && b.threadId === payload.threadId,
      );
      const patchedBlock = applyUiSpecPatchToBlock(
        idx >= 0 ? existingList[idx] : existingBlock,
        { ...payload, turnId: targetTurnId },
        frameId,
      );
      // An edit from a later turn: hold the block's actions until that revision completes.
      const nextBlock: GenUiBlockState =
        targetTurnId === payload.turnId
          ? patchedBlock
          : payload.isComplete
            ? withoutRevision(patchedBlock)
            : { ...patchedBlock, revisingTurnId: payload.turnId };
      const nextList =
        idx >= 0
          ? existingList.map((b, i) => (i === idx ? nextBlock : b))
          : [...existingList, nextBlock];
      return { ...base, [targetTurnId]: nextList };
    });
  });

  const unsubscribeQueue = ipc.subscribeQueue?.((payload) => {
    if (disposed) return;
    applyQueuePush(payload.threadId, payload.items);
  });

  const unsubscribeCompaction = ipc.subscribeCompaction?.((payload) => {
    if (disposed) return;
    applyCompactionPush(payload);
  });

  const unsubscribeThreadTitles = ipc.subscribeThreadTitles?.((payload) => {
    if (disposed) return;
    applyThreadTitle(payload.threadId, payload.title);
  });

  const dispose = (): void => {
    disposed = true;
    void draftSaver?.flush();
    stopPolling();
    hotThreads.clear();
    unsubscribeAhp?.();
    unsubscribeGenUi?.();
    unsubscribeQueue?.();
    unsubscribeCompaction?.();
    unsubscribeThreadTitles?.();
    for (const timer of compactionTimers.values()) clearTimeout(timer);
    compactionTimers.clear();
  };

  return {
    threads,
    filter,
    activeThreadId,
    activeThread,
    streamingTextByTurn,
    streamingReasoningByTurn,
    searchQuery,
    searchHits,
    preset,
    setPreset,
    agents: chatAgents,
    route,
    setRoute,
    harnesses: () => harnesses(),
    harnessPicker: () => composer().harnessPicker,
    setHarnessPicker: (harnessPicker) => saveComposer({ ...composer(), harnessPicker }),
    selectedHarnessId,
    setSelectedHarnessId: (id) => {
      beforeProject = null;
      setSelectedHarnessId(id);
    },
    modelId,
    setModelId: (id, target) => {
      beforeProject = null;
      setModelId(id, target);
    },
    providerId,
    setModelSelection: (selection, target) => {
      beforeProject = null;
      setModelSelection(selection, target);
    },
    defaultNewSession,
    setDefaultNewSession,
    effort,
    setEffort: (value) => saveComposer({ ...composer(), effort: value }),
    permission,
    setPermission,
    appPermission: () => composer().defaultPermission,
    setAppPermission: (defaultPermission) => saveComposer({ ...composer(), defaultPermission }),
    appModel: () => {
      const pinned = defaultNewSession();
      const before = beforeProject;
      const target = pinned ?? before?.target ?? currentTarget();
      if (target.route !== 'acp' || !target.harnessId) return null;
      const key = composerTargetKey(target);
      return {
        harnessId: target.harnessId,
        modelId: pinned?.modelId ?? before?.modelId ?? composer().models[key] ?? null,
        providerId: pinned?.providerId ?? before?.providerId ?? composer().providers?.[key] ?? null,
        effort: before?.effort ?? composer().effort ?? 'default',
      };
    },
    isLocalFavorite,
    setLocalFavorite,
    pendingApprovals,
    refreshApprovals: async (threadId) => {
      const target = threadId ?? activeThreadId();
      if (!target || disposed) return;
      const pending = await ipc.listApprovals(target).catch(() => null);
      if (pending && !disposed && activeThreadId() === target) setPendingApprovals(pending);
    },
    lastHandoff,
    switchReplayOverride,
    setSwitchReplayOverride,
    currentDraft,
    checklistTurnId,
    checklistItems,
    checklistStale,
    attachments,
    notes,
    highlightedAnchor,
    thumbsUp,
    sideChat,
    errorCode,
    load,
    refreshThreads,
    refreshHarnesses,
    switchThreadHarness,
    respondToApproval,
    setThreadWorktree,
    setFilter,
    createAndOpenThread,
    startNewSession,
    newSessionDrafts,
    openNewSessionDraft,
    openDraftId,
    syncDrafts,
    retargetNewSession,
    newSessionProjectId,
    releaseProjectDraft,
    lastNewSessionThread,
    selectThread,
    evictColdThreads,
    hotThreadIds: () => [...hotThreads.keys()],
    renameThread,
    archiveThread,
    deleteThread,
    pinThread,
    search,
    jumpToSearchHit,
    updateCurrentDraft,
    draftCaret,
    setDraftCaret,
    updateDraftForThread,
    currentDraftKey: draftKey,
    updateDraftForKey: updateLiveDraftForKey,
    attachImageAsync,
    sendCurrentDraft,
    sendMidStream,
    queuedItems,
    compactionInProgress,
    rewindTurn,
    listQueue,
    cancelQueued,
    promoteQueued,
    stopActiveTurn,
    retryTurn,
    splitFromTurn,
    toggleChecklistItem,
    refreshChecklist,
    refreshAttachments,
    grantAttachment,
    revokeAttachment,
    fetchToolOutput: async (ref: ToolOutputRef): Promise<string | undefined> => {
      try {
        const loaded = await ipc.getTextBlob?.(ref.digest);
        return loaded?.contentText;
      } catch {
        return undefined;
      }
    },
    readImage: async (digest) => {
      try {
        const image = await ipc.getBlob(digest);
        return `data:${image.mediaType};base64,${image.contentBase64}`;
      } catch {
        return undefined;
      }
    },
    commentOnPassage,
    addPassageToNotes,
    togglePassageThumbsUp,
    jumpToNote,
    openSideChat,
    hideSideChat,
    discardSideChat,
    askSideChat,
    promoteSideChat,
    genUiBlocksForTurn,
    submitUiInteraction,
    dispatchUiLocalPatch,
    retryUiLocalSave,
    dispose,
  };
}
