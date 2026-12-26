import {
  COMPACTION_SUMMARY_MAX_CHARS,
  type ContextUsage,
  ContextUsageSchema,
} from '@usagii/shared';

const nonNegative = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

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

/** Reads a `context_compacted` row; anything malformed reads as none. */
export function readCompaction(payload: Record<string, unknown>): HydratedCompaction | null {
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

/**
 * Reads a `context_usage` row: the engine's count of a turn's prompt by category. The turn's
 * reported row (rescaled to the provider's total) follows its estimate, so the last one wins.
 */
export function readContextUsage(payload: Record<string, unknown>): ContextUsage | null {
  if (!payload || typeof payload !== 'object' || payload.kind !== 'context_usage') return null;
  const parsed = ContextUsageSchema.safeParse(payload.usage);
  return parsed.success ? parsed.data : null;
}

/** The newest turn's context usage, if any turn recorded one. */
export function latestContextUsage(
  turns: readonly { readonly contextUsage?: ContextUsage }[],
): ContextUsage | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const usage = turns[i]?.contextUsage;
    if (usage) return usage;
  }
  return null;
}
