import { COMPACTION_SUMMARY_MAX_CHARS } from '@usagii/shared';
import type { HandoffReplayItem, HandoffSourceRow } from '../acp/handoff';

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
