import { type ContextUsage, ContextUsageSchema } from '@usagii/shared';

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
