/**
 * @primitive defaultCommandFilter & fuzzyScore
 * @invariants
 * - Pure, deterministic fuzzy command scoring inspired by `cmdk` (`0` = no match, `(0, 1]` = match quality).
 * - Empty query always returns `1` so consumers preserve natural registration/group order.
 * - Prefers exact > prefix > word-boundary substring > substring > ordered subsequence with
 *   consecutive-character and word-start bonuses, checking both primary value and optional keywords.
 * - Zero DOM, Solid, or domain imports.
 * @consumers `<CommandRoot />`, `<CommandList />`, `<CommandPalette />`, `<ComposerTriggerPopover />`, `<AttachPicker />`
 */

/** Custom fuzzy filter signature accepted by `<CommandRoot filter={...} />`. */
export type CommandFilterFn = (
  value: string,
  search: string,
  keywords?: readonly string[],
) => number;

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text.charCodeAt(index - 1);
  // Space, slash, colon, hyphen, underscore, dot, or punctuation.
  return (
    prev === 32 ||
    prev === 47 ||
    prev === 58 ||
    prev === 45 ||
    prev === 95 ||
    prev === 46 ||
    prev === 64 ||
    prev === 36 ||
    prev === 35 ||
    prev === 33
  );
}

function scoreCandidate(candidate: string, query: string): number {
  const haystack = candidate.trim().toLowerCase();
  if (!haystack) return 0;
  if (haystack === query) return 1;
  if (haystack.startsWith(query)) {
    return 0.92 + (0.06 * query.length) / Math.max(haystack.length, 1);
  }
  const subIdx = haystack.indexOf(query);
  if (subIdx >= 0) {
    const boundaryBonus = isWordBoundary(haystack, subIdx) ? 0.12 : 0;
    const positionPenalty = Math.min(0.1, subIdx * 0.004);
    return 0.72 + boundaryBonus - positionPenalty;
  }

  // Ordered subsequence scan with consecutive and word-boundary bonuses.
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let firstMatch = -1;
  for (let hi = 0; hi < haystack.length && qi < query.length; hi += 1) {
    if (haystack[hi] === query[qi]) {
      if (firstMatch < 0) firstMatch = hi;
      consecutive += 1;
      score += 1 + (consecutive > 1 ? 0.5 : 0) + (isWordBoundary(haystack, hi) ? 0.6 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
  }
  if (qi < query.length) return 0;
  const maxPossible = query.length * 2.1;
  const spanPenalty = Math.min(0.15, (haystack.length - query.length) * 0.003);
  const leadPenalty = firstMatch > 0 ? Math.min(0.08, firstMatch * 0.003) : 0;
  return Math.max(
    0.05,
    Math.min(0.68, 0.25 + (score / maxPossible) * 0.42 - spanPenalty - leadPenalty),
  );
}

/** Scores `value` (and optional `keywords`) against `search` in `[0, 1]`. */
export function fuzzyScore(value: string, search: string, keywords?: readonly string[]): number {
  const query = search.trim().toLowerCase();
  if (!query) return 1;

  let best = scoreCandidate(value, query);
  if (keywords && keywords.length > 0) {
    for (const kw of keywords) {
      // Slightly discount keyword-only hits so primary label matches stay ahead on ties.
      const kwScore = scoreCandidate(kw, query) * 0.94;
      if (kwScore > best) best = kwScore;
    }
  }
  return best;
}

/** Default filter used by `<CommandRoot />`. */
export const defaultCommandFilter: CommandFilterFn = fuzzyScore;
