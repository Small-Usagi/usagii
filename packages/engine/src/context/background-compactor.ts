import { randomUUID } from 'node:crypto';
import {
  type ChecklistItem,
  COMPACTION_LIVE_SUMMARY_MAX_CHARS,
  type CompactionModelSetting,
  type ContextPin,
  type ContextSettings,
  type ContextTokenBreakdown,
  isCacheSensitiveModel,
  type ProviderRecord,
  type ResolveCachePolicyInput,
  type TaskProgressRunSnapshot,
} from '@usagii/shared';
import { buildReplayItemsFromRows, type HandoffSourceRow } from '../acp/handoff';
import {
  createOpenRouterAdapter,
  type OpenRouterFetchResponse,
} from '../adapters/openrouter/adapter';
import type { LocalCache } from '../cache/local-cache';
import type { CompactionCheckpointRecord } from '../db/context-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { chatCompletionsUrl, isLocalEndpoint } from '../providers/endpoint';
import type { ProviderKeyStore } from '../providers/key-store';
import type { AstWorkingSetLedger } from './ast-ledger';
import {
  DEFAULT_KEEP_RECENT_TURNS,
  formatPinnedVerbatimSection,
  formatUnpinnedTranscript,
  groupTurnIds,
  pruneHistoryDeterministic,
  splitTranscript,
  stripTrailingPinnedSection,
  turnsBeganAt,
} from './compaction-text';
import type { HandoffCompiler } from './handoff-compiler';
import { findRootGoalPrompt } from './handoff-helpers';
import { SemanticSnapshotBuilder } from './snapshot-builder';
import { inferProviderFamily, type TokenCounter } from './tokenizer';

export { DEFAULT_KEEP_RECENT_TURNS, pruneHistoryDeterministic };

const COMPACTION_PROMPT =
  'Summarize the earlier unpinned conversation turns into a concise, high-signal technical checkpoint. Preserve exact file paths, symbol names, architectural decisions, rejected approaches, and remaining blockers. Omit verbose tool logs.';

const AUTO_PREFERRED_MODELS = [
  'anthropic/claude-haiku-4.5',
  'google/gemini-2.5-flash',
  'openai/gpt-4.1-mini',
] as const;

export const DEFAULT_STAGE2_THRESHOLD_TOKENS = 45_000;

/** Shortest gap between two live summary pushes while a utility model writes the summary. */
export const LIVE_SUMMARY_INTERVAL_MS = 250;

const ALREADY_COMPACTING: CompactionOutcome = {
  compacted: false,
  stage: 'none',
  checkpointId: null,
  summaryTokens: 0,
  sourceTokens: 0,
  reason: 'already_compacting',
};

export interface CompactionOutcome {
  readonly compacted: boolean;
  readonly stage: 'none' | 'stage1' | 'stage2';
  readonly checkpointId: string | null;
  readonly summaryTokens: number;
  readonly sourceTokens: number;
  readonly prunedTokens?: number;
  readonly prunedToolCount?: number;
  readonly deferredForCache?: boolean;
  readonly reason?: string;
}

/** A summary model picked in the composer's own picker: a harness, and what it runs on. */
export type CompactionHarnessChoice = Extract<CompactionModelSetting, object> & {
  readonly harnessId: string;
};

/** Characters of chat a summary model reads at once; a longer range is summarised part by part. */
const API_PART_CHARS = 48_000;
const HARNESS_PART_CHARS = 200_000;

/** `provider:model`, or the harness when it uses its own default model. */
const pickedLabel = (choice: Extract<CompactionModelSetting, object>): string =>
  `${choice.harnessId ?? choice.providerId}:${choice.modelId === 'default' ? (choice.harnessId ?? choice.providerId) : choice.modelId}`;

/** What a finished compaction wrote, for the `context_compacted` row the UI reads. */
export interface CompactionDetails {
  readonly summaryMd: string;
  readonly checkpointId: string;
  readonly stage: 'stage1' | 'stage2';
  readonly modelUsed: string | null;
  /** The picked model that should have written it, when it couldn't. */
  readonly failedModel: string | null;
  readonly manual: boolean;
}

export interface CompactionMeasurement extends ResolveCachePolicyInput {
  readonly contextTokens: number;
  readonly contextWindow?: number;
  /** Optional explicit ceiling override for cache-sensitive deferral checks. */
  readonly contextCeilingTokens?: number;
}

export interface BackgroundCompactorOptions {
  readonly worker: SqliteWorkerClient;
  readonly keyStore: ProviderKeyStore;
  readonly localCache: LocalCache;
  readonly tokenCounter: TokenCounter;
  readonly astLedger: AstWorkingSetLedger;
  readonly handoffCompiler: HandoffCompiler;
  readonly readThreadRows: (threadId: string) => Promise<readonly HandoffSourceRow[]>;
  readonly getWorktreeRoot: (threadId: string) => Promise<string | undefined>;
  /**
   * Has the harness the user picked write a text, without tools and outside every chat. Rejects when it can't run,
   * is refused or takes too long. Omitted: a picked harness counts as unavailable.
   */
  readonly writeWithHarness?: (
    choice: CompactionHarnessChoice,
    input: { readonly instructions: string; readonly prompt: string },
    onPartial?: (textSoFar: string) => void,
  ) => Promise<string>;
  /** The settings of the chat's project on top of the app's. */
  readonly projectSettings?: (app: ContextSettings, threadId: string) => Promise<ContextSettings>;
  readonly readChecklist?: (
    threadId: string,
    rows: readonly HandoffSourceRow[],
  ) => Promise<readonly ChecklistItem[]>;
  readonly readTaskProgressRuns?: (
    threadId: string,
    rows: readonly HandoffSourceRow[],
  ) => Promise<readonly TaskProgressRunSnapshot[]>;
  /** Makes items staged for pruning active; returns how many. Called right before a compaction. */
  readonly activateStagedExclusions?: (threadId: string) => Promise<number>;
  /** True while a turn is running on the thread; prevents auto-compaction from committing mid-turn. */
  readonly isTurnActive?: (threadId: string) => boolean;
  readonly onCompactionCut?: (threadId: string) => void;
  readonly onCompacted?: (
    threadId: string,
    turnId: string,
    sourceTokens: number,
    tokens: ContextTokenBreakdown,
    details?: CompactionDetails,
  ) => Promise<void>;
  /**
   * Called with `running` once a compaction has real work to do (past the too-few-turns and
   * up-to-date checks), then once with `done` or `failed` when it settles. While a utility model
   * writes the summary, it is called again with `running` and `summaryMd`, the summary so far, at
   * most every {@link LIVE_SUMMARY_INTERVAL_MS}. Never throws back.
   */
  readonly onCompactionState?: (
    threadId: string,
    state: 'running' | 'done' | 'failed',
    manual: boolean,
    summaryMd?: string,
  ) => void;
  /** Clock for throttling live summary pushes; tests pass a fixed one. */
  readonly now?: () => number;
  readonly fetchImpl?: (
    url: string,
    init?: Record<string, unknown>,
  ) => Promise<OpenRouterFetchResponse>;
}

/**
 * @primitive BackgroundCompactor
 * @invariants
 * - Hard compaction exclusions (non-negotiable):
 *   1. Live `checklist_items` rows are never pruned or summarized; always queried fresh into `SemanticSnapshot`.
 *   2. Both Stage 1 and Stage 2 strictly filter `WHERE is_pinned = 0` so `Plan`-mode turns, `PLAN.md`/`SPEC.md`/`docs/*.md`
 *      writes, checklist/roadmap mutations, and user Context Pins stay 100% verbatim.
 *   3. Incomplete `task_progress_runs` (`status !== 'completed'`) stay verbatim in `SemanticSnapshot` until completed.
 * - Stage 1 (zero-LLM) collapses older unpinned `fs_read`/`rg_search`/`terminal_exec` outputs into 1-line `event_id` stubs,
 *   deferring until the context ceiling on `cacheSensitive` models.
 * - Stage 2 (async utility model) runs only when uncompacted pruned tokens still exceed threshold (`45,000` default) and
 *   `compactionModel !== 'off'`, falling back gracefully to Stage 1 deterministic checkpointing if offline.
 * - The whole range reaches the model: a long one goes in parts, each continuing the summary so far. A picked harness
 *   that can't write it leaves the deterministic checkpoint, with `failedModel` naming it.
 * - Stage 2 is an internal utility call, not a chat route: it is unaffected by the removal of the `direct` /
 *   `openrouter` chat route. Keys come only from the shared in-memory `ProviderKeyStore` (the same store
 *   `provider.key` frames and the legacy v1 key frame write); with no usable local endpoint or key it uses the
 *   deterministic Stage 1 checkpoint. `createOpenRouterAdapter` is kept solely for this call.
 * - Never mutates or deletes rows in the append-only `event_log`.
 * @consumers `DurableChatService`, `ContextService`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export class BackgroundCompactor {
  private readonly inFlight = new Set<string>();
  private readonly snapshotBuilder = new SemanticSnapshotBuilder();

  constructor(private readonly options: BackgroundCompactorOptions) {}

  private async settingsFor(threadId: string): Promise<ContextSettings> {
    const app = await this.options.worker.contextOp<ContextSettings>('getContextSettings');
    return (await this.options.projectSettings?.(app, threadId)) ?? app;
  }

  private async withLock(
    threadId: string,
    fn: () => Promise<CompactionOutcome>,
  ): Promise<CompactionOutcome> {
    if (this.inFlight.has(threadId)) return ALREADY_COMPACTING;
    this.inFlight.add(threadId);
    try {
      return await fn();
    } finally {
      this.inFlight.delete(threadId);
    }
  }

  async maybeCompact(
    threadId: string,
    measurement?: CompactionMeasurement,
  ): Promise<CompactionOutcome> {
    return this.withLock(threadId, async () => {
      const settings = await this.settingsFor(threadId);
      if (settings.backgroundCompactionEnabled === false) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: 0,
          reason: 'disabled',
        };
      }
      const threshold =
        measurement?.contextWindow && settings.autoCompactThreshold !== undefined
          ? Math.floor(measurement.contextWindow * settings.autoCompactThreshold)
          : settings.compactionThresholdTokens !== DEFAULT_STAGE2_THRESHOLD_TOKENS
            ? settings.compactionThresholdTokens
            : measurement?.contextWindow
              ? Math.floor(measurement.contextWindow * 0.8)
              : settings.compactionThresholdTokens;

      const cacheSensitive = measurement ? isCacheSensitiveModel(measurement) : false;
      const ceiling =
        measurement?.contextCeilingTokens ??
        (measurement?.contextWindow
          ? Math.floor(measurement.contextWindow * (settings.autoCompactThreshold ?? 0.8))
          : threshold);

      if (cacheSensitive && measurement && measurement.contextTokens < ceiling) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: measurement.contextTokens,
          deferredForCache: true,
          reason: 'deferred_cache_sensitive',
        };
      }

      if (measurement && measurement.contextTokens < threshold) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: measurement.contextTokens,
          reason: 'below_threshold',
        };
      }
      const targetFamily = measurement ? inferProviderFamily(measurement) : 'openai';
      const [rows, latest] = await Promise.all([
        this.options.readThreadRows(threadId),
        this.options.worker.contextOp<CompactionCheckpointRecord | null>(
          'getLatestCompactionCheckpoint',
          { threadId },
        ),
      ]);
      const uncompactedTokens = this.options.handoffCompiler.computeUncompactedTokens(
        rows,
        latest,
        targetFamily,
      );
      const contextTokens = measurement?.contextTokens ?? uncompactedTokens;
      // Prevent every-turn compaction loops when static prefix + recent turns exceed threshold
      // while uncompacted history itself is tiny, unless the context window ceiling is reached.
      const minUncompacted = Math.min(threshold, 4_000);
      const atCeiling = measurement?.contextWindow !== undefined && contextTokens >= ceiling;
      if (
        contextTokens < threshold ||
        (latest !== null && !atCeiling && uncompactedTokens < minUncompacted)
      ) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: contextTokens,
          reason: 'below_threshold',
        };
      }

      return this.runCompaction(
        threadId,
        settings,
        rows,
        latest,
        settings.compactionModel !== 'off',
        false,
        contextTokens,
        targetFamily,
      );
    });
  }

  async compactNow(threadId: string): Promise<CompactionOutcome> {
    return this.withLock(threadId, async () => {
      const settings = await this.settingsFor(threadId);
      const rows = await this.options.readThreadRows(threadId);
      const latest = await this.options.worker.contextOp<CompactionCheckpointRecord | null>(
        'getLatestCompactionCheckpoint',
        { threadId },
      );
      return this.runCompaction(
        threadId,
        settings,
        rows,
        latest,
        settings.compactionModel !== 'off',
        true,
      );
    });
  }

  private async runCompaction(
    threadId: string,
    settings: ContextSettings,
    readRows: readonly HandoffSourceRow[],
    latest: CompactionCheckpointRecord | null,
    useUtilityModel: boolean,
    forceUtilityIfConfigured = false,
    threadContextTokens?: number,
    targetFamily = 'openai',
  ): Promise<CompactionOutcome> {
    // Manual compaction is the only caller that forces the utility model (`compactNow`).
    const manual = forceUtilityIfConfigured;
    let announced = false;
    let settled: 'done' | 'failed' = 'failed';
    try {
      let rows = readRows;
      const turnIds = groupTurnIds(rows);
      const keepRecent = DEFAULT_KEEP_RECENT_TURNS;
      if (turnIds.length <= keepRecent) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: 0,
          reason: 'too_few_turns',
        };
      }
      const cutoffTurnId = turnIds[turnIds.length - keepRecent - 1] ?? '';
      if (!cutoffTurnId || latest?.upToTurnId === cutoffTurnId) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: 0,
          reason: 'already_up_to_date',
        };
      }

      announced = true;
      this.notifyState(threadId, 'running', manual);
      // The summary starts a new cache anyway, and must not hold what waits to be pruned.
      if (await this.options.activateStagedExclusions?.(threadId)) {
        rows = await this.options.readThreadRows(threadId);
      }

      const checkpointIdx = latest?.upToTurnId ? turnIds.indexOf(latest.upToTurnId) : -1;
      const targetTurnIds = new Set(turnIds.slice(checkpointIdx + 1, turnIds.length - keepRecent));
      const targetRows = rows.filter((r) => r.turnId && targetTurnIds.has(r.turnId));
      const cutoffEventSeq = targetRows.reduce<number | null>((max, row) => {
        // Late updates on old turns do not extend the checkpoint's event watermark.
        if (
          row.turnId !== cutoffTurnId ||
          (row.kind !== 'turn.started' && row.kind !== 'turn.ended')
        ) {
          return max;
        }
        const parsed = Number(row.seq);
        if (!Number.isSafeInteger(parsed)) return max;
        return max === null || parsed > max ? parsed : max;
      }, null);

      const pins = await this.options.worker.contextOp<ContextPin[]>('listContextPins', {
        threadId,
      });

      // Stage 1: Zero-LLM deterministic pruning strictly over WHERE is_pinned = 0 rows.
      const rawItems = buildReplayItemsFromRows(targetRows);
      const rawTranscript = rawItems.map((i) => `[${i.kind}/${i.role}] ${i.text}`).join('\n');
      const sourceTokens = this.options.tokenCounter.countTokens(rawTranscript, targetFamily);

      const stage1 = pruneHistoryDeterministic({
        rows: targetRows,
        pins,
        tokenCounter: this.options.tokenCounter,
        keepRecentTurns: 0,
        targetFamily,
      });

      const [worktreeRoot, checklistItems, taskProgressRuns] = await Promise.all([
        this.options.getWorktreeRoot(threadId),
        this.options.readChecklist?.(threadId, rows),
        this.options.readTaskProgressRuns?.(threadId, rows),
      ]);

      const priorSummary = latest ? stripTrailingPinnedSection(latest.summaryMd) : '';
      const snap = await this.snapshotBuilder.build({
        threadId,
        turnId: cutoffTurnId,
        pins,
        toolReferences: stage1.toolReferences,
        rows: targetRows,
        checklistItems,
        taskProgressRuns,
        worktreeRoot,
        astLedger: this.options.astLedger,
        latestCheckpoint: latest ? { ...latest, summaryMd: priorSummary } : null,
        localCache: this.options.localCache,
        tokenCounter: this.options.tokenCounter,
        targetFamily,
        maxTokens: 1_500,
        rootGoalPrompt: findRootGoalPrompt(rows),
      });

      // Re-scan every compacted turn (not just `targetRows`) so still-pinned decisions from earlier
      // checkpoints carry forward verbatim while newly unpinned ones drop out.
      const priorIds = new Set(turnIds.slice(0, Math.max(0, checkpointIdx + 1)));
      const pinned =
        priorIds.size > 0
          ? pruneHistoryDeterministic({
              rows: rows.filter(
                (r) => r.turnId && (priorIds.has(r.turnId) || targetTurnIds.has(r.turnId)),
              ),
              pins,
              tokenCounter: this.options.tokenCounter,
              keepRecentTurns: 0,
              targetFamily,
            }).preservedPinnedItems
          : stage1.preservedPinnedItems;
      const pinnedVerbatimSection = formatPinnedVerbatimSection(pinned);

      let summaryMd: string | null = null;
      let modelUsed: string | null = null;
      let failedModel: string | null = null;
      let stage: 'stage1' | 'stage2' = 'stage1';

      // Stage 2: Async utility-model checkpointing only when post-Stage-1 context tokens still
      // reach the compaction threshold (45,000 default) and compactionModel !== 'off'.
      const stage2Threshold = settings.compactionThresholdTokens ?? DEFAULT_STAGE2_THRESHOLD_TOKENS;
      const tokensSavedByStage1 = Math.max(0, sourceTokens - stage1.prunedTokens);
      const postStage1Tokens =
        threadContextTokens !== undefined
          ? Math.max(0, threadContextTokens - tokensSavedByStage1)
          : stage1.unpinnedPrunedTokens;
      const shouldRunStage2 =
        useUtilityModel &&
        (forceUtilityIfConfigured ||
          (stage1.unpinnedPrunedTokens > 0 && postStage1Tokens >= stage2Threshold));

      const writers = shouldRunStage2 ? await this.resolveWriters(settings) : [];
      if (writers.length > 0) {
        // Strictly filter WHERE is_pinned = 0 for Stage 2 LLM summarization; pinned items stay verbatim.
        const unpinnedStage1Lines = formatUnpinnedTranscript(stage1.items, pins);
        if (unpinnedStage1Lines.trim().length > 0) {
          const onPartial = this.liveSummaryNotifier(threadId, manual);
          for (const writer of writers) {
            try {
              // Every part continues the summary of the ones before it, so nothing in the range is left out.
              let llmSummary = priorSummary;
              for (const part of splitTranscript(unpinnedStage1Lines, writer.partChars)) {
                const prompt = [
                  llmSummary ? `Previous checkpoint:\n${llmSummary}` : '',
                  `Turns to compact:\n${part}`,
                ]
                  .filter(Boolean)
                  .join('\n\n');
                llmSummary = await writer.write(prompt, onPartial);
                if (!llmSummary.trim()) throw new Error('empty_summary');
              }
              summaryMd = [llmSummary, pinnedVerbatimSection].filter(Boolean).join('\n\n');
              modelUsed = writer.label;
              failedModel = null;
              stage = 'stage2';
              break;
            } catch (err) {
              console.warn(
                `[background-compactor] Stage 2 summary failed (${writer.label}), ${writer === writers.at(-1) ? 'falling back to Stage 1' : 'trying next candidate'}:`,
                err instanceof Error ? err.message : String(err),
              );
              summaryMd = null;
              failedModel = writer.label;
            }
          }
        }
      } else if (shouldRunStage2 && typeof settings.compactionModel === 'object') {
        failedModel = pickedLabel(settings.compactionModel);
      }

      if (!summaryMd) {
        summaryMd =
          [snap.markdown, pinnedVerbatimSection].filter(Boolean).join('\n\n') ||
          'Deterministic checkpoint created (no prior turns).';
        modelUsed = 'deterministic-snapshot';
        stage = 'stage1';
      }

      const summaryTokens = this.options.tokenCounter.countTokens(summaryMd, targetFamily);
      const replaced = latest
        ? latest.tokenCount + sourceTokens
        : Math.max(sourceTokens, threadContextTokens ?? 0);
      if (!manual && summaryTokens >= replaced) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens,
          sourceTokens,
          reason: 'below_threshold',
        };
      }
      if (!manual && this.options.isTurnActive?.(threadId)) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens,
          sourceTokens,
          reason: 'turn_active',
        };
      }
      const checkpointId = `chk-${randomUUID()}`;
      await this.options.worker.contextOp('saveCompactionCheckpoint', {
        id: checkpointId,
        threadId,
        upToTurnId: cutoffTurnId,
        upToEventId: cutoffEventSeq,
        summaryMd,
        tokenCount: summaryTokens,
        sourceTokens,
        modelUsed,
        snapshot: snap.snapshot,
      });

      try {
        const keptSince = turnsBeganAt(rows, turnIds.slice(-keepRecent));
        await this.options.worker.contextOp('cleanupEphemeralArtifactsOnCompaction', {
          threadId,
          ...(keptSince !== undefined ? { beforeCreatedAt: keptSince } : {}),
        });
      } catch {
        // Best-effort cleanup so worker test doubles without artifact ops still pass compaction.
      }

      this.options.onCompactionCut?.(threadId);

      await this.options.onCompacted?.(
        threadId,
        cutoffTurnId,
        sourceTokens,
        {
          system: 0,
          pinned: this.options.tokenCounter.countTokens(
            [pins.length ? JSON.stringify(pins) : '', pinnedVerbatimSection]
              .filter(Boolean)
              .join('\n'),
            targetFamily,
          ),
          tools: this.options.tokenCounter.countTokens(
            stage1.toolReferences.join('\n'),
            targetFamily,
          ),
          history: summaryTokens,
        },
        { summaryMd, checkpointId, stage, modelUsed, failedModel, manual },
      );
      settled = 'done';

      const saved = Math.max(0, sourceTokens - summaryTokens);
      if (saved > 0) {
        await this.options.localCache.recordSavings({
          key: `compact:${threadId}:${checkpointId}`,
          namespace: 'compaction',
          tokensSaved: saved,
          metadata: { checkpointId, stage, modelUsed, sourceTokens, summaryTokens },
          ttlMs: 30 * 24 * 60 * 60 * 1000,
        });
      }

      return {
        compacted: true,
        stage,
        checkpointId,
        summaryTokens,
        sourceTokens,
        prunedTokens: stage1.prunedTokens,
        prunedToolCount: stage1.prunedToolCount,
      };
    } finally {
      if (announced) this.notifyState(threadId, settled, manual);
    }
  }

  private notifyState(
    threadId: string,
    state: 'running' | 'done' | 'failed',
    manual: boolean,
    summaryMd?: string,
  ): void {
    try {
      if (summaryMd === undefined) this.options.onCompactionState?.(threadId, state, manual);
      else this.options.onCompactionState?.(threadId, state, manual, summaryMd);
    } catch {
      // A UI push must never break compaction.
    }
  }

  /**
   * Pushes the summary so far as a `running` state, at most every `LIVE_SUMMARY_INTERVAL_MS`
   * and capped at `COMPACTION_LIVE_SUMMARY_MAX_CHARS`, so the UI can show it being written.
   */
  private liveSummaryNotifier(threadId: string, manual: boolean): (text: string) => void {
    const clock = this.options.now ?? Date.now;
    let last = Number.NEGATIVE_INFINITY;
    return (text) => {
      const at = clock();
      if (at - last < LIVE_SUMMARY_INTERVAL_MS) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      last = at;
      this.notifyState(
        threadId,
        'running',
        manual,
        trimmed.slice(0, COMPACTION_LIVE_SUMMARY_MAX_CHARS),
      );
    };
  }

  /**
   * Resolves a local loopback or API-key utility model for Stage 2 (independent of provider harness
   * bindings, since this never runs a chat turn). Keys are read from the shared `ProviderKeyStore`;
   * `null` selects the deterministic Stage 1 fallback.
   * Never touches subscription vendor CLI binaries or credentials: only a harness the user picked does
   * (`resolveWriter`), so `auto` can't spend a plan.
   */
  private async resolveUtilityTargets(settings: ContextSettings): Promise<
    readonly {
      readonly providerId: string;
      readonly endpoint: string;
      readonly modelId: string;
      readonly apiKey: string;
      readonly keyOptional: boolean;
      readonly verbatimModel: boolean;
    }[]
  > {
    if (settings.compactionModel === 'off') return [];
    const providers = await this.options.worker.providerOp<ProviderRecord[]>('listProviders');

    if (typeof settings.compactionModel === 'object') {
      const { providerId, modelId } = settings.compactionModel;
      const provider = providers.find((p) => p.providerId === providerId && p.enabled);
      if (!provider) return [];
      if (provider.apiStyle !== 'openai') return [];
      const keyOptional = isLocalEndpoint(provider.baseUrl);
      const apiKey = this.options.keyStore.get(providerId) ?? '';
      if (!apiKey && !keyOptional) return [];
      return [
        {
          providerId,
          endpoint: chatCompletionsUrl(provider.baseUrl),
          modelId,
          apiKey,
          keyOptional,
          verbatimModel: provider.kind === 'custom',
        },
      ];
    }

    // 'auto': prefer local loopback Ollama/OpenAI-compatible chat models first, then OpenRouter/custom with key.
    const nonChatRe =
      /(?:^|[-_/:])(embed|embedding|embeddings|rerank|reranker|whisper|tts|audio|dall-e|imagen|flux|moderation|bge|nomic-embed)(?:$|[-_/:.0-9])/i;
    const localProvider = providers.find(
      (p) => p.enabled && p.apiStyle === 'openai' && isLocalEndpoint(p.baseUrl),
    );
    const localChatModel = localProvider?.models.find(
      (m) => m.modelId.trim().length > 0 && !nonChatRe.test(m.modelId),
    );
    if (localProvider && localChatModel) {
      return [
        {
          providerId: localProvider.providerId,
          endpoint: chatCompletionsUrl(localProvider.baseUrl),
          modelId: localChatModel.modelId,
          apiKey: this.options.keyStore.get(localProvider.providerId) ?? '',
          keyOptional: true,
          verbatimModel: localProvider.kind === 'custom',
        },
      ];
    }

    const openRouterEnabled = providers.some((p) => p.providerId === 'openrouter' && p.enabled);
    const openRouterKey = openRouterEnabled ? this.options.keyStore.get('openrouter') : undefined;
    if (openRouterKey) {
      return AUTO_PREFERRED_MODELS.map((modelId) => ({
        providerId: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        modelId,
        apiKey: openRouterKey,
        keyOptional: false,
        verbatimModel: false,
      }));
    }

    const customWithKey = providers.find(
      (p) =>
        p.enabled &&
        p.kind === 'custom' &&
        p.apiStyle === 'openai' &&
        p.models.some((m) => m.modelId.trim().length > 0 && !nonChatRe.test(m.modelId)) &&
        this.options.keyStore.has(p.providerId),
    );
    const customChatModel = customWithKey?.models.find(
      (m) => m.modelId.trim().length > 0 && !nonChatRe.test(m.modelId),
    );
    if (customWithKey && customChatModel) {
      return [
        {
          providerId: customWithKey.providerId,
          endpoint: chatCompletionsUrl(customWithKey.baseUrl),
          modelId: customChatModel.modelId,
          apiKey: this.options.keyStore.get(customWithKey.providerId) ?? '',
          keyOptional: false,
          verbatimModel: true,
        },
      ];
    }

    return [];
  }

  /** Candidate writers for the summary: the picked harness, or one or more API models. */
  private async resolveWriters(settings: ContextSettings): Promise<
    readonly {
      readonly label: string;
      readonly partChars: number;
      readonly write: (prompt: string, onPartial: (text: string) => void) => Promise<string>;
    }[]
  > {
    const picked = settings.compactionModel;
    if (typeof picked === 'object' && picked.harnessId) {
      const run = this.options.writeWithHarness;
      if (!run) return [];
      const choice = { ...picked, harnessId: picked.harnessId };
      return [
        {
          label: pickedLabel(picked),
          partChars: HARNESS_PART_CHARS,
          write: (prompt, onPartial) =>
            run(choice, { instructions: COMPACTION_PROMPT, prompt }, onPartial),
        },
      ];
    }
    const targets = await this.resolveUtilityTargets(settings);
    return targets.map((target) => ({
      label: `${target.providerId}:${target.modelId}`,
      partChars: API_PART_CHARS,
      write: (prompt, onPartial) => this.callUtilityModel(target, prompt, onPartial),
    }));
  }

  private async callUtilityModel(
    target: {
      readonly endpoint: string;
      readonly modelId: string;
      readonly apiKey: string;
      readonly keyOptional: boolean;
      readonly verbatimModel: boolean;
    },
    prompt: string,
    onPartial?: (textSoFar: string) => void,
  ): Promise<string> {
    const adapter = createOpenRouterAdapter({
      apiKey: target.apiKey,
      fetchImpl:
        this.options.fetchImpl ??
        (async (url, init) => {
          const res = await fetch(url, init as RequestInit);
          return {
            ok: res.ok,
            status: res.status,
            headers: Object.fromEntries(res.headers.entries()),
            body: res.body,
          };
        }),
      endpoint: target.endpoint,
      model: target.modelId,
      verbatimModel: target.verbatimModel,
      keyOptional: target.keyOptional,
      timeoutMs: 60_000,
    });

    let out = '';
    for await (const ev of adapter.start(
      { turnId: `cmp-${randomUUID()}`, prompt },
      { mode: 'plan', instructions: COMPACTION_PROMPT, maxTokens: 1_200 },
    )) {
      if (ev.kind === 'text') {
        out += ev.text;
        onPartial?.(out);
      }
    }
    const settled = await adapter.settle();
    if (settled.outcome !== 'completed' || !out.trim()) {
      throw new Error('compaction_failed');
    }
    return out.trim();
  }
}
