import {
  type CachePolicy,
  type ChecklistItem,
  type ContextPin,
  type ContextTokenBreakdown,
  type EnvelopePillInput,
  type InlineShellRun,
  type McpServerRecord,
  parseUserTurnEnvelope,
  resolveProviderCachePolicy,
  type SemanticSnapshot,
  type SwitchPreflight,
  type SwitchReplayMode,
  type TaskProgressRunSnapshot,
  type TransitionKind,
  type UiCapabilityTier,
  type UiRenderMode,
} from '@usagii/shared';
import {
  buildReplayItemsFromRows,
  type CompiledHandoffPacket,
  compileHandoffPacket,
  type HandoffReplayItem,
  type HandoffSourceRow,
} from '../acp/handoff';
import type { ContextMessage } from '../adapters/contract';
import type { LocalCache } from '../cache/local-cache';
import { captureSwitchBase, diffSinceSwitch, type SwitchGitInput } from '../checkpoints/switch-git';
import type { CompactionCheckpointRecord } from '../db/context-store';
import {
  assembleStaticSystemPrefix,
  compileGenUiCatalogBundle,
  type GenUiCatalogBundle,
} from '../genui/catalog-compiler';
import { defaultGitExec, type GitExecFn } from '../git/service';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';
import type { InlineShellRunner } from '../shell/inline-shell-runner';
import type { AstWorkingSetLedger } from './ast-ledger';
import { groupTurnIds } from './compaction-text';
import { EARLIER_MESSAGES_MAX_TOKENS, earlierMessages } from './earlier-messages';
import {
  extractWarmDeltaSummary,
  filterUnduplicatedPins,
  formatDeltaDiff,
  pruneStaleToolSummary,
  renderReplayItems,
  verbatimReplayItem,
} from './handoff-helpers';
import { buildHarnessKey, type HarnessPool, type WarmHarnessSession } from './harness-pool';
import { type GateMcpServersResult, gateMcpServersForTurn } from './mcp-gate';
import {
  type FailedCommandRecord,
  type RevertedHunkRecord,
  SemanticSnapshotBuilder,
  SNAPSHOT_TOKEN_LIMIT,
} from './snapshot-builder';
import { normalizeSha } from './switch-helpers';
import { inferProviderFamily, type TokenCounter } from './tokenizer';

export interface RouteEndpointIdentity {
  readonly route: 'fake' | 'openrouter' | 'acp';
  readonly harnessId: string | null;
  readonly modelId?: string | null;
  readonly providerId?: string | null;
  readonly profileId?: string | null;
  readonly worktreePath?: string | null;
  readonly distro?: string | null;
}

export function classifyTransition(
  source: RouteEndpointIdentity,
  target: RouteEndpointIdentity,
): TransitionKind {
  // Cross-profile, cross-worktree, or Win<->WSL switches ALWAYS trigger a cold handoff.
  if (
    (source.profileId && target.profileId && source.profileId !== target.profileId) ||
    (source.worktreePath && target.worktreePath && source.worktreePath !== target.worktreePath) ||
    (source.distro !== undefined &&
      target.distro !== undefined &&
      (source.distro ?? null) !== (target.distro ?? null))
  ) {
    return 'cross_provider';
  }
  const srcModel = source.modelId ?? null;
  const tgtModel = target.modelId ?? null;
  const provider = (endpoint: RouteEndpointIdentity) =>
    endpoint.providerId ?? (endpoint.route === 'openrouter' ? 'openrouter' : null);
  const srcProvider = provider(source);
  const tgtProvider = provider(target);
  if (source.harnessId !== target.harnessId || srcProvider !== tgtProvider) {
    return 'cross_provider';
  }

  if (
    source.route === target.route &&
    (source.harnessId ?? null) === (target.harnessId ?? null) &&
    srcProvider === tgtProvider &&
    srcModel === tgtModel
  ) {
    return 'same_model';
  }

  const srcFamily = inferProviderFamily(source);
  const tgtFamily = inferProviderFamily(target);
  if (source.route === target.route && srcFamily === tgtFamily) {
    return 'same_provider';
  }

  return 'cross_provider';
}

export interface PromptCacheState {
  readonly threadId: string;
  readonly harnessKey: string;
  readonly prefixHash: string | null;
  readonly lastWarmedAt: number;
  readonly policy: CachePolicy;
  readonly cacheWarm: boolean;
  readonly lastCacheReadTokens: number;
  readonly lastCacheWriteTokens: number;
  readonly turnsTracked: number;
}

export interface UsageEventReconciliationInput {
  readonly threadId: string;
  readonly endpoint: RouteEndpointIdentity;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens?: number;
  readonly inputTokens?: number;
  readonly prefixHash?: string | null;
  readonly extendedCache?: boolean;
  readonly now?: number;
}

export interface CompileSwitchInput {
  readonly packetId: string;
  readonly threadId: string;
  readonly rows: readonly HandoffSourceRow[];
  readonly pins?: readonly ContextPin[];
  readonly checklistItems?: readonly ChecklistItem[];
  readonly taskProgressRuns?: readonly TaskProgressRunSnapshot[];
  readonly attachmentRefs?: readonly string[];
  readonly failedCommands?: readonly FailedCommandRecord[];
  readonly revertedHunks?: readonly RevertedHunkRecord[];
  readonly source: RouteEndpointIdentity;
  readonly target: RouteEndpointIdentity;
  readonly mode?: SwitchReplayMode;
  /** Forces cold `lean-snapshot-replay` with zero warm session reuse across profiles. */
  readonly forceColdCrossProfile?: boolean;
  readonly budgetTokens?: number;
  readonly worktreeRoot?: string;
  readonly distro?: string;
  readonly gitExec?: GitExecFn;
  readonly latestCheckpoint?: CompactionCheckpointRecord | null;
  readonly presetInstructions?: string;
  readonly genUiTier?: UiCapabilityTier;
  readonly genUiRenderMode?: UiRenderMode;
  readonly routeSupportsSemanticTools?: boolean;
  readonly staticPrefix?: ReturnType<HandoffCompiler['compileStaticPrefix']>;
  readonly mcpServers?: readonly McpServerRecord[];
  readonly pinnedServerIds?: ReadonlySet<string>;
  readonly mcpDiscoveryNote?: string;
  readonly preSwitchSha?: string | null;
  readonly sourceSessionId?: string;
  readonly sourceSummary?: string;
  readonly deltaDiffText?: string;
  readonly warmTargetSession?: WarmHarnessSession | null;
  readonly extendedCache?: boolean;
  readonly recordCacheSavings?: boolean;
  readonly skipPoolUpdate?: boolean;
}

export type HandoffStrategy = 'cache-prefix-reuse' | 'lean-snapshot-replay' | 'warm-session-delta';

export interface CompiledSwitchResult {
  readonly transitionKind: TransitionKind;
  readonly strategy: HandoffStrategy;
  readonly warmSessionReused: boolean;
  readonly cacheWarm?: boolean;
  readonly cachePolicy?: CachePolicy;
  readonly preSwitchSha?: string | null;
  readonly mode: SwitchReplayMode;
  readonly shouldInjectReplay: boolean;
  readonly estimatedTokens: number;
  readonly rawHistoryTokens: number;
  readonly tokensSaved: number;
  readonly astFileCount: number;
  readonly packet: CompiledHandoffPacket | null;
  readonly snapshot?: SemanticSnapshot;
  readonly doNotRetry?: readonly string[];
  readonly mcpGate?: GateMcpServersResult;
  readonly tokens?: ContextTokenBreakdown;
  readonly overflowTokens?: number;
}

const DEFAULT_LEAN_BUDGET_TOKENS = 12_000;
const VERBATIM_RECENT_TURNS = 4;
export const WARM_DELTA_SUMMARY_MAX_TOKENS = 300;

/** Hard cap for a `#thread-name` composer teleport slice: strictly below 400 tokens. */
export const THREAD_SLICE_MAX_TOKENS = 399;
/** Per-line cap inside a thread slice so one long reply cannot crowd out the rest. */
const THREAD_SLICE_LINE_MAX_TOKENS = 120;
/** Untracked paths listed in a warm delta (names only); more are summarised as a count. */
const WARM_DELTA_MAX_UNTRACKED = 50;
/** Byte cap for the round-trip diff; larger diffs are cut at a line boundary and marked. */
const WARM_DELTA_DIFF_MAX_BYTES = 48 * 1024;

async function sha256Hex(canonical: string): Promise<string> {
  return new Bun.CryptoHasher('sha256').update(canonical).digest('hex');
}

function truncateToTokenLimit(
  text: string,
  maxTokens: number,
  tokenCounter: TokenCounter,
  targetFamily?: string,
): string {
  const cleaned = redactSensitiveText(text).trim();
  if (!cleaned) return '';
  if (tokenCounter.countTokens(cleaned, targetFamily) <= maxTokens) return cleaned;
  let lo = 0;
  let hi = cleaned.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${cleaned.slice(0, mid).trimEnd()}...`;
    if (tokenCounter.countTokens(candidate, targetFamily) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${cleaned.slice(0, lo).trimEnd()}...` : '';
}

function isPreflightInput(input: CompileSwitchInput): boolean {
  return input.packetId === 'preflight' && input.recordCacheSavings === false;
}

/**
 * Changes since the switch base (committed + uncommitted tracked edits), plus the names of
 * untracked files. Returns `null` when git cannot produce it, so the caller falls back to a full
 * snapshot instead of an empty delta.
 */
async function renderSwitchDelta(
  input: SwitchGitInput & { readonly preSwitchSha: string },
): Promise<string | null> {
  const base = normalizeSha(input.preSwitchSha);
  if (!base) return null;
  const delta = await diffSinceSwitch({ ...input, base, maxBytes: WARM_DELTA_DIFF_MAX_BYTES });
  if (!delta) return null;
  const parts: string[] = [];
  const diff = delta.text.trim();
  if (diff) parts.push(diff);
  if (delta.truncated) {
    parts.push(
      `[diff truncated at ${WARM_DELTA_DIFF_MAX_BYTES / 1024} KB; run \`git diff ${base}\` for the rest]`,
    );
  }
  if (delta.untracked.length > 0) {
    const shown = delta.untracked.slice(0, WARM_DELTA_MAX_UNTRACKED);
    const more = delta.untracked.length - shown.length;
    parts.push(
      `Untracked files (may predate the switch):\n${shown.map((n) => `- ${n}`).join('\n')}${more > 0 ? `\n- ... and ${more} more` : ''}`,
    );
  }
  return redactSensitiveText(parts.join('\n\n'));
}

/** @primitive HandoffCompiler
 * @invariants
 * - Same-provider switches preserve the frozen static system prefix (`AGENTS.md` -> active `SKILL.md` -> frozen GenUI macro catalog) byte-for-byte with zero replay overhead.
 * - Cross-harness switches (`A -> B`) compile `<2k`-token zero-LLM `SemanticSnapshot` packets (with `Do Not Retry` negative constraints), strip unpinned MCP schemas (keeping only pinned servers; see `gateMcpServersForTurn`), and record `A` warm in `HarnessPool` with a switch base from `captureSwitchBase` (`HEAD` when nothing is uncommitted), so `A`'s own uncommitted edits are part of the base.
 * - Round-trip switches (`A -> B -> A`) targeting a still-warm session in `HarnessPool` (`maxWarm = 2`) inject only `diffSinceSwitch` (tracked files vs base, truncated at 48 KB with a visible marker, plus untracked file names) + `B`'s `<=300`-token summary so `A`'s server-side prompt cache stays intact. If git cannot produce the delta, the switch falls back to the lean snapshot replay instead of an empty delta.
 * - Switch bases are validated git object names (7-64 hex chars, so SHA-256 repos work) before they are stored.
 * - Compiles on the same thread are serialised, so two concurrent switches cannot both claim one warm session; `preflight` is read-only and never touches pool LRU order or records switches.
 * - `compileThreadSlice` (`#thread` teleport) masks the title and every visible message with `maskSecretsWithPlaceholders` and then `redactSensitiveText` before truncating, so quoted passphrases, cookie lists and key blocks never reach the destination thread.
 * - Static prefix hashing excludes dynamic replay; lean budgeting drops complete turns, never pins. Pins are never trimmed, so when pins alone exceed the budget the packet exceeds it too and `overflowTokens` reports by how much.
 * @consumers DurableChatService, ContextService, BackgroundCompactor, HarnessPool
 */
export class HandoffCompiler {
  private readonly snapshotBuilder = new SemanticSnapshotBuilder();
  /** Tail of the compile chain per thread: switches on one thread run one at a time. */
  private readonly threadQueues = new Map<string, Promise<unknown>>();
  /** Per-`(threadId, harnessKey)` server-side prompt cache warmth state. */
  private readonly promptCacheStates = new Map<string, PromptCacheState>();
  private readonly now: () => number;

  constructor(
    private readonly options: {
      readonly astLedger: AstWorkingSetLedger;
      readonly localCache?: LocalCache;
      readonly tokenCounter: TokenCounter;
      readonly harnessPool?: HarnessPool;
      readonly now?: () => number;
      readonly onCrossHarnessSwitch?: (threadId: string) => void;
    },
  ) {
    this.now = options.now ?? Date.now;
  }

  private cacheStateKey(threadId: string, endpoint: RouteEndpointIdentity): string {
    return `${threadId}::${buildHarnessKey(endpoint)}`;
  }

  /**
   * Compiles the next user turn envelope with any pending `includeInNextPrompt === true` inline
   * shell runs serialized as `<user_terminal_run>` blocks. Strictly injects into the USER turn
   * envelope (never mutates the frozen static system prompt prefix) and marks those runs consumed
   * by `turnId` so subsequent turns never re-inject them.
   */
  compileUserTurnWithTerminalRuns(input: {
    readonly inlineShellRunner: InlineShellRunner;
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly pills?: readonly EnvelopePillInput[];
  }): {
    readonly text: string;
    readonly attachedRuns: readonly InlineShellRun[];
  } {
    return input.inlineShellRunner.compileUserTurnEnvelope({
      threadId: input.threadId,
      turnId: input.turnId,
      prompt: input.prompt,
      pills: input.pills,
    });
  }

  /**
   * Compiles a `#thread-name` cross-thread teleport slice for the composer: zero LLM calls, secrets
   * redacted, strictly under {@link THREAD_SLICE_MAX_TOKENS} (`< 400`) tokens. Keeps the thread's
   * first user prompt (the goal) and then as many of the newest user/assistant turns as fit,
   * rendered oldest-first. Injected into the *user turn* envelope only, never the static prefix.
   */
  compileThreadSlice(input: {
    readonly threadId: string;
    readonly title?: string;
    readonly rows: readonly HandoffSourceRow[];
    readonly maxTokens?: number;
    readonly targetFamily?: string;
  }): { readonly text: string; readonly tokenCount: number } {
    const max = Math.max(
      1,
      Math.min(input.maxTokens ?? THREAD_SLICE_MAX_TOKENS, THREAD_SLICE_MAX_TOKENS),
    );
    const counter = this.options.tokenCounter;
    const family = input.targetFamily;
    // The slice goes to another conversation's agent, so text is put through the quote-aware
    // placeholder masker (quoted passphrases, cookie lists, token formats, key blocks) before the
    // `[REDACTED]` pass that `truncateToTokenLimit` applies, and before any whitespace folding.
    const mask = (text: string): string => maskSecretsWithPlaceholders(text).text;
    const title = redactSensitiveText(mask(input.title ?? input.threadId)).replace(/\s+/g, ' ');
    const header = `Thread "${title.slice(0, 120)}" (handoff slice)`;
    const items = buildReplayItemsFromRows(input.rows).filter(
      (item) => item.kind === 'turn' && item.text.trim().length > 0,
    );
    // A stored user prompt may lead with an expanded `<attached_context>` envelope; keep only the
    // visible request so attachment data cannot crowd the goal out of the per-line cap.
    const visibleText = (item: HandoffReplayItem): string =>
      mask(item.role === 'user' ? parseUserTurnEnvelope(item.text).prompt : item.text);
    const lineOf = (item: HandoffReplayItem, label: string): string =>
      truncateToTokenLimit(
        `${label}: ${visibleText(item).replace(/\s+/g, ' ')}`,
        THREAD_SLICE_LINE_MAX_TOKENS,
        counter,
        family,
      );
    const render = (lines: readonly string[]): string => [header, ...lines].join('\n');
    const fits = (lines: readonly string[]): boolean =>
      counter.countTokens(render(lines), family) <= max;
    const goal = items.find((item) => item.role === 'user');
    const head: string[] = [];
    if (goal) {
      const goalLine = lineOf(goal, 'Goal');
      if (goalLine && fits([goalLine])) head.push(goalLine);
    }
    const tail: string[] = [];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (!item || item === goal) continue;
      const line = lineOf(item, item.role === 'user' ? 'User' : 'Assistant');
      if (!line) continue;
      if (!fits([...head, line, ...tail])) break;
      tail.unshift(line);
    }
    let text = render([...head, ...tail]);
    if (counter.countTokens(text, family) > max) {
      text = truncateToTokenLimit(text, max, counter, family);
    }
    return { text, tokenCount: counter.countTokens(text, family) };
  }

  /** Resolves the per-provider prompt-cache TTL and cache-control policy for `endpoint`. */
  resolveCachePolicy(endpoint: RouteEndpointIdentity, extendedCache?: boolean): CachePolicy {
    return resolveProviderCachePolicy({
      providerId: endpoint.providerId,
      harnessId: endpoint.harnessId,
      modelId: endpoint.modelId,
      route: endpoint.route,
      extendedCache,
    });
  }

  /** Records a static prefix transmission so subsequent same-provider turns can verify TTL warmth. */
  recordPromptPrefixSent(input: {
    readonly threadId: string;
    readonly endpoint: RouteEndpointIdentity;
    readonly prefixHash: string;
    readonly extendedCache?: boolean;
    readonly now?: number;
  }): PromptCacheState {
    const ts = input.now ?? this.now();
    const policy = this.resolveCachePolicy(input.endpoint, input.extendedCache);
    const harnessKey = buildHarnessKey(input.endpoint);
    const key = this.cacheStateKey(input.threadId, input.endpoint);
    const prev = this.promptCacheStates.get(key);
    const samePrefix = prev?.prefixHash === input.prefixHash;
    const withinTtl = prev ? policy.ttlMs > 0 && ts - prev.lastWarmedAt <= policy.ttlMs : false;
    const next: PromptCacheState = {
      threadId: input.threadId,
      harnessKey,
      prefixHash: input.prefixHash,
      lastWarmedAt: ts,
      policy,
      cacheWarm: policy.ttlMs > 0 && (prev ? samePrefix && withinTtl : true),
      lastCacheReadTokens: prev?.lastCacheReadTokens ?? 0,
      lastCacheWriteTokens: prev?.lastCacheWriteTokens ?? 0,
      turnsTracked: (prev?.turnsTracked ?? 0) + 1,
    };
    this.promptCacheStates.set(key, next);
    return next;
  }

  /** Returns the current tracked prompt-cache state for `(threadId, endpoint)`, evaluating TTL expiry. */
  getPromptCacheState(
    threadId: string,
    endpoint: RouteEndpointIdentity,
    now = this.now(),
  ): PromptCacheState | null {
    const state = this.promptCacheStates.get(this.cacheStateKey(threadId, endpoint));
    if (!state) return null;
    if (state.policy.ttlMs <= 0 || now - state.lastWarmedAt > state.policy.ttlMs) {
      return { ...state, cacheWarm: false };
    }
    return state;
  }

  /** Returns true only when prefix bytes match, cache was not invalidated, and provider TTL has not expired. */
  isPromptCacheWarm(input: {
    readonly threadId: string;
    readonly endpoint: RouteEndpointIdentity;
    readonly prefixHash?: string | null;
    readonly now?: number;
  }): boolean {
    const state = this.getPromptCacheState(input.threadId, input.endpoint, input.now);
    if (!state?.cacheWarm) return false;
    if (input.prefixHash && state.prefixHash && state.prefixHash !== input.prefixHash) {
      return false;
    }
    return true;
  }

  /**
   * Post-turn `UsageEvent` self-correction:
   * - `cacheReadTokens === 0` flips `cacheWarm = false` (provider cache miss / eviction / routing miss).
   * - `cacheReadTokens > 0` confirms `cacheWarm = true` and refreshes `lastWarmedAt`.
   */
  reconcileUsageEvent(input: UsageEventReconciliationInput): PromptCacheState {
    const ts = input.now ?? this.now();
    const key = this.cacheStateKey(input.threadId, input.endpoint);
    const prev = this.promptCacheStates.get(key);
    const policy = prev?.policy ?? this.resolveCachePolicy(input.endpoint, input.extendedCache);
    const harnessKey = buildHarnessKey(input.endpoint);
    const cacheRead = Math.max(0, Math.floor(input.cacheReadTokens));
    const cacheWrite = Math.max(0, Math.floor(input.cacheWriteTokens ?? 0));
    const cacheWarm = policy.ttlMs > 0 && cacheRead > 0;
    const next: PromptCacheState = {
      threadId: input.threadId,
      harnessKey,
      prefixHash: input.prefixHash ?? prev?.prefixHash ?? null,
      lastWarmedAt: cacheRead > 0 || cacheWrite > 0 ? ts : (prev?.lastWarmedAt ?? ts),
      policy,
      cacheWarm,
      lastCacheReadTokens: cacheRead,
      lastCacheWriteTokens: cacheWrite,
      turnsTracked: prev?.turnsTracked ?? 1,
    };
    this.promptCacheStates.set(key, next);
    return next;
  }

  compileStaticPrefix(
    rules: readonly string[],
    activeSkills: readonly string[],
    bundle: GenUiCatalogBundle,
  ) {
    const tools = Object.freeze(
      [...bundle.tools].sort((left, right) =>
        left.function.name < right.function.name
          ? -1
          : left.function.name === right.function.name
            ? 0
            : 1,
      ),
    );
    const instructions = assembleStaticSystemPrefix([...rules, ...activeSkills], bundle);
    const serialized = JSON.stringify([instructions, tools]);
    return Object.freeze({ instructions, tools, serialized });
  }

  async preflight(
    input: Omit<CompileSwitchInput, 'packetId' | 'recordCacheSavings'> & {
      readonly compactionThresholdTokens?: number;
    },
  ): Promise<SwitchPreflight> {
    const result = await this.compile({
      ...input,
      packetId: 'preflight',
      recordCacheSavings: false,
    });
    const configuredBudget = input.budgetTokens ?? DEFAULT_LEAN_BUDGET_TOKENS;
    const budgetTokens =
      result.mode === 'lean' ? Math.min(configuredBudget, SNAPSHOT_TOKEN_LIMIT) : configuredBudget;
    const uncompactedTokens = this.computeUncompactedTokens(
      input.rows,
      input.latestCheckpoint ?? null,
      inferProviderFamily(input.target),
    );
    const turnCount = groupTurnIds(input.rows).length;

    return {
      threadId: input.threadId,
      transitionKind: result.transitionKind,
      mode: result.mode,
      budgetTokens,
      estimatedReplayTokens: result.estimatedTokens,
      ...(result.overflowTokens ? { overflowTokens: result.overflowTokens } : {}),
      rawHistoryTokens: result.rawHistoryTokens,
      tokensSavedEstimate: result.tokensSaved,
      hasCompactionCheckpoint: Boolean(input.latestCheckpoint),
      uncompactedTokens,
      canCompactNow: turnCount > VERBATIM_RECENT_TURNS,
      astFileCount: result.astFileCount,
    };
  }

  computeUncompactedTokens(
    rows: readonly HandoffSourceRow[],
    checkpoint: CompactionCheckpointRecord | null,
    targetFamily = 'openai',
  ): number {
    const turnIds = groupTurnIds(rows);
    const checkpointIdx = checkpoint?.upToTurnId ? turnIds.indexOf(checkpoint.upToTurnId) : -1;
    const cutoffEnd = Math.max(0, turnIds.length - VERBATIM_RECENT_TURNS);
    if (cutoffEnd <= checkpointIdx + 1) return 0;

    const eligibleTurnIds = new Set(turnIds.slice(checkpointIdx + 1, cutoffEnd));
    const eligibleRows = rows.filter(
      (r) => r.turnId && eligibleTurnIds.has(r.turnId) && r.isPinned !== true,
    );
    const items = buildReplayItemsFromRows(eligibleRows).filter((item) => item.isPinned !== true);
    let total = 0;
    for (const item of items) {
      total += this.options.tokenCounter.countTokens(item.text, targetFamily) + 4;
    }
    return total;
  }

  async compile(input: CompileSwitchInput): Promise<CompiledSwitchResult> {
    if (isPreflightInput(input)) return this.compileUnlocked(input);
    const previous = this.threadQueues.get(input.threadId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.compileUnlocked(input));
    this.threadQueues.set(input.threadId, run);
    try {
      return await run;
    } finally {
      if (this.threadQueues.get(input.threadId) === run) this.threadQueues.delete(input.threadId);
    }
  }

  private async compileUnlocked(input: CompileSwitchInput): Promise<CompiledSwitchResult> {
    const mode: SwitchReplayMode = input.mode ?? 'lean';
    const budgetTokens = input.budgetTokens ?? DEFAULT_LEAN_BUDGET_TOKENS;
    const transitionKind = classifyTransition(input.source, input.target);
    const targetFamily = inferProviderFamily(input.target);
    const isPreflight = isPreflightInput(input);
    const gitExec = input.gitExec ?? defaultGitExec;
    const cachePolicy = this.resolveCachePolicy(input.target, input.extendedCache);

    const rawItems = buildReplayItemsFromRows(input.rows, input.attachmentRefs ?? []);
    const rawHistoryTokens = this.options.tokenCounter.countTokens(
      renderReplayItems(rawItems),
      targetFamily,
    );

    const mcpGate = input.mcpServers
      ? gateMcpServersForTurn({
          servers: input.mcpServers,
          transitionKind,
          pinnedServerIds: input.pinnedServerIds,
        })
      : undefined;

    if (
      !input.forceColdCrossProfile &&
      (transitionKind !== 'cross_provider' ||
        (rawItems.length === 0 && !input.sourceSummary && input.deltaDiffText === undefined))
    ) {
      const targetPrefixHash = input.staticPrefix
        ? await sha256Hex(input.staticPrefix.serialized)
        : null;
      const cacheWarm = this.isPromptCacheWarm({
        threadId: input.threadId,
        endpoint: input.target,
        prefixHash: targetPrefixHash,
      });
      return {
        transitionKind,
        strategy: 'cache-prefix-reuse',
        warmSessionReused: false,
        cacheWarm,
        cachePolicy,
        mode,
        shouldInjectReplay: false,
        estimatedTokens: 0,
        rawHistoryTokens,
        tokensSaved: 0,
        astFileCount: this.options.astLedger.getFileCount(input.threadId, input.worktreeRoot),
        packet: null,
        ...(mcpGate ? { mcpGate } : {}),
      };
    }

    const staticPrefix =
      input.staticPrefix ??
      (input.genUiTier
        ? this.compileStaticPrefix(
            [input.presetInstructions ?? ''],
            [],
            compileGenUiCatalogBundle(input.genUiTier, input.genUiRenderMode ?? 'auto', {
              routeSupportsSemanticTools:
                input.routeSupportsSemanticTools ?? input.target.route !== 'acp',
            }),
          )
        : null);
    const prefixHash = await sha256Hex(staticPrefix?.serialized ?? input.presetInstructions ?? '');

    const sourceKey = buildHarnessKey(input.source);
    const targetKey = buildHarnessKey(input.target);

    const listEarlier = (shown: ReadonlySet<string>, maxTokens: number): string =>
      earlierMessages({
        rows: input.rows,
        items: rawItems,
        shown,
        maxTokens,
        counter: this.options.tokenCounter,
        targetFamily,
      });
    const recordPoolSwitch = async (
      targetSessionId: string,
      targetPrefixHash: string,
    ): Promise<string | null> => {
      if (isPreflight || input.skipPoolUpdate) return null;
      this.options.onCrossHarnessSwitch?.(input.threadId);
      if (!this.options.harnessPool) return null;
      const lastUsed = input.rows.at(-1)?.createdAt;
      const cacheAge = lastUsed === undefined ? 0 : Math.max(0, this.now() - lastUsed);
      const sha =
        input.preSwitchSha !== undefined
          ? normalizeSha(input.preSwitchSha)
          : await captureSwitchBase({
              worktreeRoot: input.worktreeRoot,
              distro: input.distro,
              gitExec,
            });
      this.options.harnessPool.recordSwitchAway({
        threadId: input.threadId,
        harnessKey: sourceKey,
        sessionId: input.sourceSessionId,
        prefixHash,
        preSwitchSha: sha,
        cacheMsLeft: this.resolveCachePolicy(input.source).ttlMs - cacheAge,
      });
      this.options.harnessPool.markWarm({
        threadId: input.threadId,
        harnessKey: targetKey,
        sessionId: targetSessionId,
        prefixHash: targetPrefixHash,
        preSwitchSha: null,
      });
      return sha;
    };

    if (mode === 'full') {
      const fullPacket = await compileHandoffPacket({
        packetId: input.packetId,
        threadId: input.threadId,
        rows: input.rows,
        attachmentRefs: input.attachmentRefs,
        sourceRoute: input.source.route,
        sourceHarnessId: input.source.harnessId,
        targetRoute: input.target.route,
        targetHarnessId: input.target.harnessId,
        budgetBytes: Math.min(64_000, budgetTokens * 4),
        presetInstructions: input.presetInstructions,
      });

      const shown = new Set(fullPacket.items.map((item) => item.itemId));
      const earlier = listEarlier(shown, EARLIER_MESSAGES_MAX_TOKENS);
      const wrappedReplay = `<session_context_replay mode="full" source="${input.source.harnessId ?? input.source.route}" target="${input.target.harnessId ?? input.target.route}">\n${[fullPacket.renderedReplay, earlier].filter(Boolean).join('\n\n')}\n</session_context_replay>`;
      const estimatedTokens = this.options.tokenCounter.countTokens(wrappedReplay, targetFamily);
      const packetJsonObj = JSON.parse(fullPacket.packetJson) as Record<string, unknown>;
      packetJsonObj.renderedReplay = wrappedReplay;
      packetJsonObj.sourceProviderId = input.source.providerId ?? null;
      packetJsonObj.targetProviderId = input.target.providerId ?? null;
      const packet: CompiledHandoffPacket = {
        ...fullPacket,
        renderedReplay: wrappedReplay,
        packetJson: JSON.stringify(packetJsonObj),
      };
      const fullPreSwitchSha = await recordPoolSwitch(
        `warm-${targetKey}-${input.packetId}`,
        prefixHash,
      );

      return {
        transitionKind,
        strategy: 'lean-snapshot-replay',
        warmSessionReused: false,
        ...(fullPreSwitchSha !== null ? { preSwitchSha: fullPreSwitchSha } : {}),
        mode: 'full',
        shouldInjectReplay: true,
        estimatedTokens,
        rawHistoryTokens,
        tokensSaved: Math.max(0, rawHistoryTokens - estimatedTokens),
        astFileCount: this.options.astLedger.getFileCount(input.threadId, input.worktreeRoot),
        packet,
        ...(mcpGate ? { mcpGate } : {}),
      };
    }

    const isCrossProfile =
      Boolean(input.forceColdCrossProfile) ||
      (Boolean(input.source.profileId) &&
        Boolean(input.target.profileId) &&
        input.source.profileId !== input.target.profileId);

    const leanBudget = Math.min(budgetTokens, SNAPSHOT_TOKEN_LIMIT);

    // Round-trip switch (`A -> B -> A`): if target `A` is still warm in `HarnessPool`, inject
    // only `git diff <pre_switch_sha>..HEAD` + `B`'s <=300-token summary so `A`'s prompt cache stays intact.
    // Cross-profile handoffs NEVER reuse warm sessions from another profile.
    const warmTarget = isCrossProfile
      ? null
      : input.warmTargetSession !== undefined
        ? input.warmTargetSession
        : ((isPreflight
            ? this.options.harnessPool?.peekWarmSession(input.threadId, targetKey)
            : this.options.harnessPool?.getWarmSession(input.threadId, targetKey)) ?? null);

    const { worktreeRoot, distro } = input;
    const base = warmTarget?.preSwitchSha;
    const warmRawDiff =
      warmTarget && input.deltaDiffText !== undefined
        ? redactSensitiveText(input.deltaDiffText).trim()
        : base
          ? await renderSwitchDelta({ worktreeRoot, distro, preSwitchSha: base, gitExec })
          : null;

    if (warmTarget && warmRawDiff !== null) {
      const preSwitchSha = warmTarget.preSwitchSha;
      const rawDiff = warmRawDiff;

      const boundedSummary =
        input.sourceSummary !== undefined
          ? truncateToTokenLimit(
              input.sourceSummary,
              WARM_DELTA_SUMMARY_MAX_TOKENS,
              this.options.tokenCounter,
              targetFamily,
            )
          : extractWarmDeltaSummary(rawItems, {
              maxTokens: WARM_DELTA_SUMMARY_MAX_TOKENS,
              tokenCounter: this.options.tokenCounter,
              targetFamily,
            });

      let diffBody = rawDiff;
      let diffTruncated = false;
      const renderDelta = (diff: string): string => {
        const parts: string[] = [];
        if (diff) {
          parts.push(
            `### Changes Since Switch (working tree vs ${preSwitchSha ?? 'base'})\n${diff}`,
          );
        }
        if (boundedSummary) {
          parts.push(
            `### Summary From ${input.source.harnessId ?? input.source.route}\n${boundedSummary}`,
          );
        }
        return `<warm_session_delta source="${input.source.harnessId ?? input.source.route}" target="${input.target.harnessId ?? input.target.route}" pre_switch_sha="${preSwitchSha ?? 'none'}">\n${parts.join('\n\n')}\n</warm_session_delta>`;
      };

      while (
        this.options.tokenCounter.countTokens(
          renderDelta(formatDeltaDiff(diffBody, diffTruncated)),
          targetFamily,
        ) > leanBudget &&
        diffBody
      ) {
        diffTruncated = true;
        diffBody = diffBody.slice(0, Math.floor(diffBody.length / 2)).replace(/\n[^\n]*$/, '');
      }

      const renderedReplay = renderDelta(formatDeltaDiff(diffBody, diffTruncated));
      const estimatedTokens = this.options.tokenCounter.countTokens(renderedReplay, targetFamily);
      const tokensSaved = Math.max(0, rawHistoryTokens - estimatedTokens);
      const preservedPrefixHash = warmTarget.prefixHash ?? prefixHash;
      const contextMessages: ContextMessage[] = [
        { role: 'user', content: renderedReplay, pinned: true },
      ];
      const digest = await sha256Hex(
        JSON.stringify({
          mode: 'warm-delta',
          threadId: input.threadId,
          target: input.target,
          preSwitchSha,
          renderedReplay,
        }),
      );

      await recordPoolSwitch(warmTarget.sessionId, preservedPrefixHash);

      const packetJson = JSON.stringify({
        packetId: input.packetId,
        threadId: input.threadId,
        strategy: 'warm-session-delta',
        warmSessionReused: true,
        warmSessionId: warmTarget.sessionId,
        preSwitchSha,
        sourceRoute: input.source.route,
        sourceHarnessId: input.source.harnessId,
        sourceProviderId: input.source.providerId ?? null,
        targetRoute: input.target.route,
        targetHarnessId: input.target.harnessId,
        targetProviderId: input.target.providerId ?? null,
        digest,
        prefixHash: preservedPrefixHash,
        selectedCount: 1,
        omittedCount: Math.max(0, rawItems.length - 1),
        omittedItemIds: [],
        items: [],
        renderedReplay,
        contextMessages,
      });

      const packet: CompiledHandoffPacket = {
        packetId: input.packetId,
        threadId: input.threadId,
        sourceRoute: input.source.route,
        sourceHarnessId: input.source.harnessId,
        targetRoute: input.target.route,
        targetHarnessId: input.target.harnessId,
        digest,
        prefixHash: preservedPrefixHash,
        selectedCount: 1,
        omittedCount: Math.max(0, rawItems.length - 1),
        omittedItemIds: [],
        items: [],
        renderedReplay,
        contextMessages,
        packetJson,
      };

      return {
        transitionKind,
        strategy: 'warm-session-delta',
        warmSessionReused: true,
        cachePolicy,
        preSwitchSha,
        mode: 'lean',
        shouldInjectReplay: true,
        estimatedTokens,
        rawHistoryTokens,
        tokensSaved,
        astFileCount: this.options.astLedger.getFileCount(input.threadId, input.worktreeRoot),
        packet,
        ...(mcpGate ? { mcpGate } : {}),
        tokens: {
          system: this.options.tokenCounter.countTokens(
            staticPrefix?.instructions ?? input.presetInstructions ?? '',
            targetFamily,
          ),
          pinned: 0,
          tools: 0,
          history: estimatedTokens,
        },
        overflowTokens: Math.max(0, estimatedTokens - leanBudget),
      };
    }

    // Cold cross-harness switch (`A -> B`): Semantic Snapshot + Do Not Retry + stripped MCP stub + recent turns.
    const snapshot = await this.snapshotBuilder.build({
      threadId: input.threadId,
      pins: input.pins,
      rows: input.rows,
      checklistItems: input.checklistItems,
      taskProgressRuns: input.taskProgressRuns,
      failedCommands: input.failedCommands,
      revertedHunks: input.revertedHunks,
      worktreeRoot: input.worktreeRoot,
      distro: input.distro,
      gitExec,
      astLedger: this.options.astLedger,
      latestCheckpoint: input.latestCheckpoint,
      localCache: this.options.localCache,
      tokenCounter: this.options.tokenCounter,
      targetFamily,
      maxTokens: Math.min(Math.floor(leanBudget * 0.55), SNAPSHOT_TOKEN_LIMIT),
    });

    const turnIds = groupTurnIds(input.rows);
    const pins = input.pins ?? [];
    const pinnedIds = new Set(
      pins.filter((pin) => pin.kind === 'message').map((pin) => pin.target),
    );
    const pinnedItems = rawItems
      .filter((item) => pinnedIds.has(item.itemId))
      .map(verbatimReplayItem);
    const pinnedTextFor = (snap: string): string => {
      const kept = filterUnduplicatedPins(pins, pinnedItems, snap);
      return kept.length
        ? `### Pinned Context\n${kept
            .map((pin) => {
              const item = pinnedItems.find((entry) => entry.itemId === pin.target);
              return `- ${pin.kind}: ${item?.text ?? pin.target}`;
            })
            .join('\n')}`
        : '';
    };
    let snapshotText = snapshot.markdown;
    let discoveryNote = input.mcpDiscoveryNote ?? (mcpGate?.discoveryNote || undefined);
    let earlier = '';
    const render = (items: readonly HandoffReplayItem[]): string => {
      const sections = [
        snapshotText,
        pinnedTextFor(snapshotText),
        discoveryNote ? `### Deferred MCP Tools\n${discoveryNote}` : '',
        earlier,
        items.length ? `### Recent Verbatim Turns\n${renderReplayItems(items)}` : '',
      ].filter(Boolean);
      return `<session_context_replay mode="lean" source="${input.source.harnessId ?? input.source.route}" target="${input.target.harnessId ?? input.target.route}">\n${sections.join('\n\n')}\n</session_context_replay>`;
    };
    while (
      this.options.tokenCounter.countTokens(render([]), targetFamily) > leanBudget &&
      snapshotText
    ) {
      snapshotText = snapshotText
        .slice(0, Math.floor(snapshotText.length / 2))
        .replace(/\n[^\n]*$/, '');
    }
    if (this.options.tokenCounter.countTokens(render([]), targetFamily) > leanBudget) {
      discoveryNote = undefined;
    }
    const pinnedText = pinnedTextFor(snapshotText);
    let recentItems: HandoffReplayItem[] = [];
    const earlierMax = Math.min(EARLIER_MESSAGES_MAX_TOKENS, Math.floor(leanBudget / 8));
    const latestTurnId = turnIds.at(-1);
    for (const turnId of turnIds.slice(-VERBATIM_RECENT_TURNS).reverse()) {
      const turnItems = rawItems
        .filter(
          (item) =>
            item.itemId.startsWith(`turn:${turnId}:`) &&
            item.kind !== 'thought' &&
            !pinnedIds.has(item.itemId),
        )
        .map((item) => {
          const verbatim = verbatimReplayItem(item);
          return turnId === latestTurnId ? verbatim : pruneStaleToolSummary(verbatim);
        });
      const candidate = [...turnItems, ...recentItems];
      // Older turns leave room for the list of what was left out.
      const room = turnId === latestTurnId ? leanBudget : leanBudget - earlierMax;
      if (this.options.tokenCounter.countTokens(render(candidate), targetFamily) > room) {
        continue;
      }
      recentItems = candidate;
    }
    const selectedItems = [...pinnedItems, ...recentItems];
    const selectedIds = new Set(selectedItems.map((item) => item.itemId));
    const omittedCount = Math.max(0, rawItems.length - selectedItems.length);
    const omittedItemIds = rawItems
      .filter((item) => !selectedIds.has(item.itemId))
      .map((item) => item.itemId);

    const used = this.options.tokenCounter.countTokens(render(recentItems), targetFamily);
    earlier = listEarlier(selectedIds, Math.min(earlierMax, leanBudget - used - 4));
    const renderedReplay = render(recentItems);
    const estimatedTokens = this.options.tokenCounter.countTokens(renderedReplay, targetFamily);
    const tokensSaved = Math.max(0, rawHistoryTokens - estimatedTokens);
    const overflowTokens = Math.max(0, estimatedTokens - leanBudget);

    const contextMessages: ContextMessage[] = [
      { role: 'user', content: renderedReplay, pinned: true },
    ];

    const digest = await sha256Hex(
      JSON.stringify({
        mode: 'lean',
        threadId: input.threadId,
        target: input.target,
        diffHash: snapshot.diffHash,
        renderedReplay,
        items: selectedItems,
        omittedItemIds,
      }),
    );

    const recordedPreSwitchSha = await recordPoolSwitch(
      `warm-${targetKey}-${input.packetId}`,
      prefixHash,
    );

    const tokens: ContextTokenBreakdown = {
      system: this.options.tokenCounter.countTokens(
        staticPrefix?.instructions ?? input.presetInstructions ?? '',
        targetFamily,
      ),
      pinned: this.options.tokenCounter.countTokens(pinnedText, targetFamily),
      tools:
        this.options.tokenCounter.countTokens(discoveryNote ?? '', targetFamily) +
        this.options.tokenCounter.countTokens(
          staticPrefix?.tools.length ? JSON.stringify(staticPrefix.tools) : '',
          targetFamily,
        ),
      history: this.options.tokenCounter.countTokens(renderReplayItems(recentItems), targetFamily),
    };

    const packetJson = JSON.stringify({
      packetId: input.packetId,
      threadId: input.threadId,
      strategy: 'lean-snapshot-replay',
      warmSessionReused: false,
      preSwitchSha: recordedPreSwitchSha,
      sourceRoute: input.source.route,
      sourceHarnessId: input.source.harnessId,
      sourceProviderId: input.source.providerId ?? null,
      targetRoute: input.target.route,
      targetHarnessId: input.target.harnessId,
      targetProviderId: input.target.providerId ?? null,
      digest,
      prefixHash,
      selectedCount: selectedItems.length,
      omittedCount,
      omittedItemIds,
      items: selectedItems,
      renderedReplay,
      contextMessages,
      overflowTokens,
    });

    if (input.recordCacheSavings !== false && this.options.localCache && tokensSaved > 0) {
      await this.options.localCache.recordSavings({
        key: `handoff:${input.threadId}:${input.packetId}`,
        namespace: 'handoff_pruning',
        tokensSaved,
        metadata: {
          mode: 'lean',
          estimatedTokens,
          rawHistoryTokens,
        },
        ttlMs: 30 * 24 * 60 * 60 * 1000,
      });
    }

    const packet: CompiledHandoffPacket = {
      packetId: input.packetId,
      threadId: input.threadId,
      sourceRoute: input.source.route,
      sourceHarnessId: input.source.harnessId,
      targetRoute: input.target.route,
      targetHarnessId: input.target.harnessId,
      digest,
      prefixHash,
      selectedCount: selectedItems.length,
      omittedCount,
      omittedItemIds,
      items: selectedItems,
      renderedReplay,
      contextMessages,
      packetJson,
    };

    return {
      transitionKind,
      strategy: 'lean-snapshot-replay',
      warmSessionReused: false,
      cachePolicy,
      preSwitchSha: recordedPreSwitchSha,
      mode: 'lean',
      shouldInjectReplay: true,
      estimatedTokens,
      rawHistoryTokens,
      tokensSaved,
      astFileCount: snapshot.astFileCount,
      packet,
      snapshot: snapshot.snapshot,
      doNotRetry: snapshot.doNotRetry,
      ...(mcpGate ? { mcpGate } : {}),
      tokens,
      overflowTokens,
    };
  }
}
