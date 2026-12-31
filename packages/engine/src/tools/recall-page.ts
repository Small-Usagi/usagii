import type { TokenCounter } from '../context/tokenizer';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';

/** No more characters than this are weighed for one page; 800 tokens of prose are about 3,500. */
const PAGE_MAX_CHARS = 8_000;
/** Kept free for the line that says how to go on. */
export const RECALL_NOTE_TOKENS = 48;

export function maskRecallText(raw: string): string {
  return redactSensitiveText(maskSecretsWithPlaceholders(raw).text);
}

/** `at`, or one less when it would split a character of two code units. */
export function wholeCharacter(text: string, at: number): number {
  const code = text.charCodeAt(at);
  const before = text.charCodeAt(at - 1);
  const splits = code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff;
  return splits ? at - 1 : at;
}

/** The most of `text` from `from` on that one page can hold, never ending inside a character. */
function pageWindow(text: string, from: number): string {
  return text.slice(from, wholeCharacter(text, from + PAGE_MAX_CHARS));
}

/** How many characters from the start of `text` fit in `maxTokens`. */
function fittingLength(text: string, maxTokens: number, counter: TokenCounter): number {
  if (counter.countTokens(text) <= maxTokens) return text.length;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (counter.countTokens(text.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return wholeCharacter(text, lo);
}

/** One letter as the index (`unicode61`) keeps it: no case, and no accent on a letter from A to Z. */
function foldLetter(letter: string): string {
  if (letter < '\u0080') return letter.toLowerCase();
  if (letter === '\u0131') return letter; // Turkish `ı`, whose capital is that of `i`.
  if (/[\u0300-\u0331]/.test(letter)) return '';
  const parts = letter.normalize('NFD');
  const base = parts.length === 2 && parts < '\u0080' ? parts.slice(0, 1) : letter;
  // By way of the capital, because some letters have two small forms, such as the Greek sigma.
  const capital = base.toUpperCase();
  return (capital.length === base.length ? capital : base).toLowerCase();
}

/**
 * `text` as the search index compares it, without case and accents. `at` has the place in `text` of
 * each of its characters, because some letters get longer or shorter on the way.
 */
function fold(text: string): { readonly folded: string; readonly at: readonly number[] } {
  let folded = '';
  const at: number[] = [];
  let index = 0;
  for (const letter of text) {
    const lower = foldLetter(letter);
    for (let i = 0; i < lower.length; i += 1) at.push(index);
    folded += lower;
    index += letter.length;
  }
  return { folded, at };
}

/** Where `words` stand in `folded` with no letter or number of another word against them, or -1. */
function wholeWordsAt(folded: string, words: string): number {
  const inWord = '[\\p{L}\\p{N}\\p{Co}]';
  const before = new RegExp(`^${inWord}`, 'u').test(words) ? `(?<!${inWord})` : '';
  const after = new RegExp(`${inWord}$`, 'u').test(words) ? `(?!${inWord})` : '';
  return folded.search(new RegExp(`${before}${RegExp.escape(words)}${after}`, 'u'));
}

/**
 * Where the words of `query` stand in `text`: all of them together, else the longest one. Whole words
 * go first, because the index finds only those: `art` is not in `start`.
 */
function findMatch(text: string, query: string): { readonly from: number; readonly end: number } {
  const { folded, at: places } = fold(text);
  const wanted = query.trim();
  const words = wanted.split(/[^\p{L}\p{N}\p{M}_]+/u).toSorted((a, b) => b.length - a.length);
  const plains = [wanted, ...words].map((what) => fold(what).folded).filter(Boolean);
  for (const find of [wholeWordsAt, (all: string, part: string) => all.indexOf(part)]) {
    for (const plain of plains) {
      const at = find(folded, plain);
      if (at >= 0) return { from: places[at] ?? 0, end: places[at + plain.length] ?? text.length };
    }
  }
  return { from: 0, end: 0 };
}

/** The part of a long text that fits, from `start` or from the match when that comes later. */
export function clipToMatch(
  text: string,
  start: number,
  query: string,
  maxTokens: number,
  counter: TokenCounter,
) {
  const fit = (from: number) => from + fittingLength(pageWindow(text, from), maxTokens, counter);
  const found = findMatch(text.slice(start), query);
  const match = start + found.from;
  const end = fit(start);
  if (start + found.end <= end) return { from: start, end };
  const from = wholeCharacter(text, Math.max(start, match - 200));
  const until = fit(from);
  // What stands before the match may take all the room, in a script with many tokens per letter.
  if (until < start + found.end) return { from: match, end: fit(match) };
  return { from, end: until };
}

/**
 * @primitive recallPage (`packages/engine/src/tools/recall-page.ts`)
 * @invariants
 * - One page of a looked-up message or output, at most `maxTokens` tokens. When there is more, its
 *   last line names the `offset` of the next page. The pages in order are the whole text.
 * - `text` must be masked already. Masking a page would miss a secret that two pages share.
 * @consumers `ThreadRecall`, `packages/engine/test/recall-paging.test.ts`
 */
export function recallPage(input: {
  readonly eventId: number;
  readonly header: string;
  readonly text: string;
  readonly offset: number;
  readonly maxTokens: number;
  readonly counter: TokenCounter;
}): string {
  const { eventId, header, text, maxTokens, counter } = input;
  if (input.offset > 0 && input.offset >= text.length) {
    return `${header}\n[Nothing more: it ends at character ${text.length}.]`;
  }
  const from = wholeCharacter(text, input.offset);
  const rest = pageWindow(text, from);
  const all = `${header}\n${rest}`;
  if (from + rest.length === text.length && counter.countTokens(all) <= maxTokens) return all;
  const room = maxTokens - counter.countTokens(header) - RECALL_NOTE_TOKENS;
  const end = from + fittingLength(rest, room, counter);
  return `${header}\n${text.slice(from, end)}\n[Characters ${from} to ${end} of ${text.length}. For more, pass eventId=${eventId} and offset=${end}.]`;
}
