import { COMPACTION_SUMMARY_MAX_CHARS } from '@usagii/shared';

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
