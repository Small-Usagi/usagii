import { COMPACTION_SUMMARY_MAX_CHARS, type ContextPin } from '@usagii/shared';
import {
  buildReplayItemsFromRows,
  type HandoffReplayItem,
  type HandoffSourceRow,
} from '../acp/handoff';
import type { TokenCounter } from './tokenizer';

const PRUNABLE_TOOL_PREFIX_RE =
  /\b(?:fs_read|rg_search|terminal_exec|read_file|grep|search|shell|bash|terminal)\b/i;

/** Splits at line ends where it can, so every part is at most `max` characters. */
export function splitTranscript(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const line = rest.lastIndexOf('\n', max);
    const at = line > max / 2 ? line + 1 : max;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  if (rest.trim().length > 0 || parts.length === 0) parts.push(rest);
  return parts;
}

/** Cuts a compaction summary to the wire cap on a whole line where it can. */
export function capCompactionSummary(text: string): { text: string; truncated: boolean } {
  if (text.length <= COMPACTION_SUMMARY_MAX_CHARS) return { text, truncated: false };
  const head = text.slice(0, COMPACTION_SUMMARY_MAX_CHARS);
  const lastBreak = head.lastIndexOf('\n');
  const cut = lastBreak > COMPACTION_SUMMARY_MAX_CHARS * 0.8 ? head.slice(0, lastBreak) : head;
  // Never end on a lone high surrogate.
  const safe = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return { text: safe, truncated: true };
}

export function groupTurnIds(rows: readonly HandoffSourceRow[]): string[] {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const r of ordered) {
    if (r.turnId && !seen.has(r.turnId)) {
      seen.add(r.turnId);
      ids.push(r.turnId);
    }
  }
  return ids;
}

/** When the kept turns began: spilled output from before this is only referred to by what a summary replaces. */
export function turnsBeganAt(
  rows: readonly HandoffSourceRow[],
  turnIds: readonly string[],
): number | undefined {
  const times = rows.flatMap((row) =>
    row.turnId && turnIds.includes(row.turnId) && row.createdAt !== undefined ? row.createdAt : [],
  );
  return times.length > 0 ? times.reduce((a, b) => Math.min(a, b)) : undefined;
}

export function extractTurnId(itemId: string): string | null {
  const match = /^turn:([^:]+):/.exec(itemId);
  return match?.[1] ?? null;
}

export function buildPrunedToolStub(item: HandoffReplayItem): string {
  const arrowIdx = item.text.indexOf(' -> ');
  const header = (arrowIdx >= 0 ? item.text.slice(0, arrowIdx) : item.text).trim().slice(0, 160);
  const tag = PRUNABLE_TOOL_PREFIX_RE.exec(header)?.[0]?.toLowerCase() ?? 'tool';
  return `[pruned ${tag} event_id=${item.seq}: ${header} — recall via recall_thread_history(eventId=${item.seq})]`;
}

export const PINNED_VERBATIM_HEADING = '### Pinned Plan & Decisions (Verbatim)';
const PINNED_VERBATIM_ITEM_RE = /^- \[[^\n\]]+ event_id=[^\n\]]+\](?: |$)/;
const SUBSEQUENT_HEADING_RE = /^#{1,3} /m;

/** Formats preserved pinned items into the trailing verbatim block appended to compaction checkpoints. */
export function formatPinnedVerbatimSection(items: readonly HandoffReplayItem[]): string {
  if (items.length === 0) return '';
  return `${PINNED_VERBATIM_HEADING}\n${items
    .map((item) => {
      const body = item.text.trimEnd().replace(/\r?\n/g, '\n  ');
      return `- [${item.pinKind ?? 'plan'} event_id=${item.seq}] ${body}`;
    })
    .join('\n')}`;
}

/** Formats non-pinned Stage 1 items for Stage 2 LLM summarization so pinned items stay verbatim. */
export function formatUnpinnedTranscript(
  items: readonly HandoffReplayItem[],
  pins: readonly ContextPin[],
): string {
  return items
    .filter(
      (item) =>
        item.isPinned !== true &&
        item.kind !== 'plan' &&
        item.kind !== 'checklist' &&
        !pins.some((p) => p.target === item.itemId),
    )
    .map((item) => `[${item.kind}/${item.role}] ${item.text}`)
    .join('\n');
}

function isIndentedPinnedBlock(body: string): boolean {
  const lines = body.split('\n');
  if (lines.length === 0 || !PINNED_VERBATIM_ITEM_RE.test(lines[0] ?? '')) return false;
  return lines.every((line) => PINNED_VERBATIM_ITEM_RE.test(line) || line.startsWith('  '));
}

/**
 * Removes only a trailing generated `### Pinned Plan & Decisions (Verbatim)` section appended by
 * compaction, leaving inline quotations and earlier checkpoint sections (including AST / diff
 * sections emitted after them by `snapshot-builder`) intact. Handles both indented continuation
 * blocks and legacy unindented checkpoints.
 */
export function stripTrailingPinnedSection(summaryMd: string): string {
  const trimmed = summaryMd.trimEnd();
  const blockMarker = `\n\n${PINNED_VERBATIM_HEADING}\n`;
  let start = -1;
  let bodyStart = -1;
  if (trimmed.startsWith(`${PINNED_VERBATIM_HEADING}\n`)) {
    start = 0;
    bodyStart = PINNED_VERBATIM_HEADING.length + 1;
  }
  const lastBlock = trimmed.lastIndexOf(blockMarker);
  if (lastBlock >= 0) {
    start = lastBlock;
    bodyStart = lastBlock + blockMarker.length;
  }
  if (start < 0) return trimmed;
  const body = trimmed.slice(bodyStart);
  if (isIndentedPinnedBlock(body)) return trimmed.slice(0, start).trimEnd();
  if (PINNED_VERBATIM_ITEM_RE.test(body) && !SUBSEQUENT_HEADING_RE.test(body)) {
    return trimmed.slice(0, start).trimEnd();
  }
  return trimmed;
}

export const DEFAULT_KEEP_RECENT_TURNS = 4;
export const DEFAULT_MAX_AUTO_PINNED_TOKENS = 12_000;

export interface Stage1PruneResult {
  readonly items: readonly HandoffReplayItem[];
  readonly prunedText: string;
  readonly prunedTokens: number;
  readonly unpinnedPrunedTokens: number;
  readonly prunedToolCount: number;
  readonly preservedPinnedItems: readonly HandoffReplayItem[];
  readonly toolReferences: readonly string[];
}

/**
 * @primitive pruneHistoryDeterministic
 * @invariants
 * - Zero-LLM Stage 1 pruning operating strictly on unpinned history (`WHERE is_pinned = 0`).
 * - Preserves Turn 1's initial prompt, all `is_pinned = 1` rows (`Plan` mode, `PLAN.md`/`SPEC.md`/`docs/*.md`,
 *   checklist/roadmap mutations), all user `context_pins`, and the newest `keepRecent` turns 100% verbatim.
 * - Collapses older unpinned `fs_read`, `rg_search`, `terminal_exec`, and stale tool outputs into 1-line
 *   pointer stubs tagged with their SQLite `event_id` (`seq`).
 * @consumers `BackgroundCompactor`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export function pruneHistoryDeterministic(input: {
  readonly rows: readonly HandoffSourceRow[];
  readonly pins?: readonly ContextPin[];
  readonly tokenCounter: TokenCounter;
  readonly keepRecentTurns?: number;
  readonly targetFamily?: string;
  readonly maxAutoPinnedTokens?: number;
}): Stage1PruneResult {
  const keepRecent = Math.max(0, input.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS);
  const maxAutoPinnedTokens = Math.max(
    0,
    input.maxAutoPinnedTokens ?? DEFAULT_MAX_AUTO_PINNED_TOKENS,
  );
  const family = input.targetFamily ?? 'openai';
  const turnIds = groupTurnIds(input.rows);
  const firstTurnId = turnIds[0] ?? null;
  const recentTurnIds = keepRecent > 0 ? new Set(turnIds.slice(-keepRecent)) : new Set<string>();
  const pinnedMessageTargets = new Set(
    (input.pins ?? [])
      .filter((pin) => pin.kind === 'message' || pin.kind === 'user' || pin.kind === 'plan')
      .map((pin) => pin.target),
  );

  const rawItems = buildReplayItemsFromRows(input.rows);

  // Select newest auto-pinned (`pin_kind === 'plan'`) items within `maxAutoPinnedTokens` so
  // unbounded Plan-mode transcripts never deadlock compaction. Explicit user pins are always kept.
  const keptAutoPinnedIds = new Set<string>();
  let autoPinnedUsed = 0;
  for (let i = rawItems.length - 1; i >= 0; i -= 1) {
    const item = rawItems[i];
    if (!item) continue;
    const isAutoPlanPin =
      (item.isPinned === true && item.pinKind !== 'user') ||
      item.kind === 'plan' ||
      item.kind === 'checklist';
    if (!isAutoPlanPin || pinnedMessageTargets.has(item.itemId)) continue;
    const cost = input.tokenCounter.countTokens(item.text, family);
    if (autoPinnedUsed + cost <= maxAutoPinnedTokens || keptAutoPinnedIds.size === 0) {
      keptAutoPinnedIds.add(item.itemId);
      autoPinnedUsed += cost;
    }
  }

  const outItems: HandoffReplayItem[] = [];
  const preservedPinnedItems: HandoffReplayItem[] = [];
  const toolReferences: string[] = [];
  const unpinnedLines: string[] = [];
  let prunedToolCount = 0;

  for (const item of rawItems) {
    const turnId = extractTurnId(item.itemId);
    const isTurn1Prompt = firstTurnId !== null && item.itemId === `turn:${firstTurnId}:user`;
    const isRecent = turnId !== null && recentTurnIds.has(turnId);
    const isUserPin =
      pinnedMessageTargets.has(item.itemId) || (item.isPinned === true && item.pinKind === 'user');
    const isKeptAutoPin = keptAutoPinnedIds.has(item.itemId);

    if (isTurn1Prompt || isUserPin || isKeptAutoPin) {
      outItems.push(item);
      if (isUserPin || isKeptAutoPin) preservedPinnedItems.push(item);
      continue;
    }

    if (isRecent) {
      outItems.push(item);
      unpinnedLines.push(`[${item.kind}/${item.role}] ${item.text}`);
      continue;
    }

    if (item.kind === 'tool') {
      const stub = buildPrunedToolStub(item);
      outItems.push({ ...item, text: stub });
      toolReferences.push(
        `- Archived tool (event_id=${item.seq}): ${item.text.split(' -> ', 1)[0]?.slice(0, 160) ?? ''}`,
      );
      unpinnedLines.push(`[${item.kind}/${item.role}] ${stub}`);
      prunedToolCount += 1;
      continue;
    }

    outItems.push(item);
    unpinnedLines.push(`[${item.kind}/${item.role}] ${item.text}`);
  }

  const prunedText = outItems.map((item) => `[${item.kind}/${item.role}] ${item.text}`).join('\n');
  return {
    items: outItems,
    prunedText,
    prunedTokens: input.tokenCounter.countTokens(prunedText, family),
    unpinnedPrunedTokens: input.tokenCounter.countTokens(unpinnedLines.join('\n'), family),
    prunedToolCount,
    preservedPinnedItems,
    toolReferences: [...new Set(toolReferences)].slice(-16),
  };
}
