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

/** How many characters from the start of `text` fit in `maxTokens`. */
export function fittingLength(text: string, maxTokens: number, counter: TokenCounter): number {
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

/**
 * @primitive recallPage (`packages/engine/src/tools/recall-page.ts`)
 * @invariants
 * - One page of a looked-up message or output, at most `maxTokens` tokens. When there is more, its
 *   last line names the `offset` of the next page. The pages in order are the whole text.
 * - `text` must be masked already. Masking a page would miss a secret that two pages share.
 * @consumers `ThreadRecall`, `packages/engine/test/recall-page.test.ts`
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
  const rest = text.slice(from, wholeCharacter(text, from + PAGE_MAX_CHARS));
  const all = `${header}\n${rest}`;
  if (from + rest.length === text.length && counter.countTokens(all) <= maxTokens) return all;
  const room = maxTokens - counter.countTokens(header) - RECALL_NOTE_TOKENS;
  const end = from + fittingLength(rest, room, counter);
  return `${header}\n${text.slice(from, end)}\n[Characters ${from} to ${end} of ${text.length}. For more, pass eventId=${eventId} and offset=${end}.]`;
}
