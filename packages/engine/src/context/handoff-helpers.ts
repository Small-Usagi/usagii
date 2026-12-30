import type { ContextPin } from '@usagii/shared';
import type { HandoffReplayItem, HandoffSourceRow } from '../acp/handoff';

/**
 * @primitive handoff-helpers
 * @invariants
 * - Pure, side-effect-free helpers for compaction and handoff replay deduplication.
 * - Never drops an explicit user pin absent from the rendered snapshot text.
 * - Normalizes `\n  ` indentation when checking whether verbatim pinned content already appears.
 * @consumers `HandoffCompiler`, `BackgroundCompactor`, `DurableChatService`
 */

/**
 * Finds the root goal prompt from the earliest `turn.started` row with a non-empty prompt.
 * Used during multi-compaction cuts so later slices never overwrite Turn 1's original goal.
 */
export function findRootGoalPrompt(rows: readonly HandoffSourceRow[]): string | undefined {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
  for (const row of ordered) {
    if (row.kind !== 'turn.started') continue;
    try {
      const payload = JSON.parse(row.payloadJson) as { prompt?: unknown };
      if (typeof payload.prompt === 'string' && payload.prompt.trim().length > 0) {
        return payload.prompt.trim();
      }
    } catch {
      // Skip malformed rows when scanning for Turn 1's goal.
    }
  }
  return undefined;
}

/**
 * Extracts a multi-turn summary for `warm-session-delta` covering recent non-thought user and
 * assistant turns since the previous switch (up to the last 4 turns), falling back to the tail
 * items so non-diff work from B isn't silently dropped on `A -> B -> A`.
 */
export function extractWarmDeltaSummary(items: readonly HandoffReplayItem[]): string {
  const conversational = items.filter(
    (item) =>
      (item.role === 'assistant' || item.role === 'user') &&
      item.kind !== 'thought' &&
      item.text.trim().length > 0,
  );
  if (conversational.length === 0) {
    return items
      .slice(-2)
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n');
  }
  const turnIds: string[] = [];
  const seen = new Set<string>();
  for (let i = conversational.length - 1; i >= 0; i -= 1) {
    const match = /^turn:([^:]+):/.exec(conversational[i]?.itemId ?? '');
    const tid = match?.[1];
    if (tid && !seen.has(tid)) {
      seen.add(tid);
      turnIds.unshift(tid);
      if (turnIds.length >= 4) break;
    }
  }
  const windowIds = new Set(turnIds);
  const selected =
    windowIds.size > 0
      ? conversational.filter((item) => {
          const match = /^turn:([^:]+):/.exec(item.itemId);
          return match?.[1] ? windowIds.has(match[1]) : false;
        })
      : conversational.slice(-2);
  if (selected.length === 1) {
    return selected[0]?.text.trim() ?? '';
  }
  return selected.map((item) => `[${item.role}] ${item.text.trim()}`).join('\n');
}

/**
 * Filters out pinned items whose exact trimmed text already appears in `snapshotText` (e.g.
 * carried inside `Prior Compaction Checkpoint`), while always keeping oversized or absent pins.
 */
export function filterUnduplicatedPins(
  pins: readonly ContextPin[],
  pinnedItems: readonly HandoffReplayItem[],
  snapshotText: string,
): readonly ContextPin[] {
  if (!snapshotText) return pins;
  const normalizedSnapshot = snapshotText.replace(/\n {2}/g, '\n');
  return pins.filter((pin) => {
    const item = pinnedItems.find((entry) => entry.itemId === pin.target);
    const body = (item?.text ?? pin.target).trim();
    if (!body) return false;
    return !normalizedSnapshot.includes(body);
  });
}

/**
 * Drops pre-cutoff pinned messages from `context` when their trimmed text is already embedded
 * verbatim inside `checkpointSummaryMd`, preventing double-injection after compaction.
 */
export function deduplicatePinnedContextMessages<
  T extends { readonly content: string; readonly pinned?: boolean },
>(messages: readonly T[], checkpointSummaryMd: string | undefined): T[] {
  if (!checkpointSummaryMd) return [...messages];
  const normalized = checkpointSummaryMd.replace(/\n {2}/g, '\n');
  return messages.filter((msg) => {
    if (!msg.pinned) return true;
    const body = msg.content.trim();
    return body.length === 0 || !normalized.includes(body);
  });
}

export function renderReplayItems(items: readonly HandoffReplayItem[]): string {
  return items.map((item) => `[${item.itemId} ${item.kind}/${item.role}] ${item.text}`).join('\n');
}

export function verbatimReplayItem(item: HandoffReplayItem): HandoffReplayItem {
  if (item.kind !== 'turn' || item.role !== 'assistant') return item;
  return { ...item, text: item.text.replace(/^\[(?:builder|reviewer)\] /, '') };
}

export function pruneStaleToolSummary(item: HandoffReplayItem): HandoffReplayItem {
  if (item.kind !== 'tool') return item;
  const arrow = item.text.indexOf(' -> ');
  if (arrow === -1) return item;
  return {
    ...item,
    text: `${item.text.slice(0, arrow)} -> [tool output archived]`,
  };
}
