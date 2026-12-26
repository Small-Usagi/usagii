/** What a prompt may hold: its byte limit, and the transcripts of attached sessions behind the person's words. */
import { USER_TURN_PROMPT_MAX_BYTES } from '@usagii/shared';

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Truncates to at most `maxGraphemes` grapheme clusters, never splitting a surrogate pair,
 * ZWJ emoji sequence, flag, or combining cluster (unlike a UTF-16 `slice`).
 */
export function truncateToGraphemes(text: string, maxGraphemes: number): string {
  if (maxGraphemes <= 0) return '';
  let out = '';
  let count = 0;
  for (const part of graphemeSegmenter.segment(text)) {
    if (count >= maxGraphemes) break;
    out += part.segment;
    count += 1;
  }
  return out;
}

/** `thread.send`'s prompt limit in UTF-8 bytes (see `turn-protocol.ts`). */
export const THREAD_SEND_PROMPT_MAX_BYTES = USER_TURN_PROMPT_MAX_BYTES;
/** Attached sessions together, so one attachment can't fill the model's context by itself. */
const SESSION_CONTEXT_MAX_BYTES = 32_768;
const CONTEXT_SEPARATOR = '\n\n---\n\n';
const CONTEXT_HEADER = 'Context from the attached session "';

/** First line of an attached session's transcript, as the model reads it. */
export const sessionContextHeader = (title: string, refId: string): string =>
  `${CONTEXT_HEADER}${title}" (${refId}):\n\n`;

/** The person's own words: a sent prompt without the attached transcripts only the model needs. */
export function withoutSessionContext(prompt: string): string {
  const start = prompt.indexOf(`${CONTEXT_SEPARATOR}${CONTEXT_HEADER}`);
  return start < 0 ? prompt : prompt.slice(0, start);
}

const CONTEXT_ELLIPSIS = '…';

export const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** The end of `text` that fits in `maxBytes` of UTF-8, cut on a character boundary. */
function utf8Tail(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  if (maxBytes <= 0) return '';
  let start = bytes.length - maxBytes;
  // Skip continuation bytes (10xxxxxx) so the cut lands at the start of a character.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  return new TextDecoder().decode(bytes.subarray(start));
}

/**
 * Appends attached-session transcripts to `prompt` so that the result stays within
 * {@link THREAD_SEND_PROMPT_MAX_BYTES}. The bytes the prompt leaves are shared out, shortest
 * transcript first, so a short one keeps all of it and the rest goes to the longer ones. A
 * transcript that doesn't fit whole keeps its newest end behind an ellipsis.
 */
export function fitSessionContext(
  prompt: string,
  sessions: readonly { readonly header: string; readonly transcript: string }[],
): string {
  if (sessions.length === 0) return prompt;
  const fixed =
    utf8Length(prompt) +
    sessions.reduce(
      (sum, s) =>
        sum + utf8Length(CONTEXT_SEPARATOR) + utf8Length(s.header) + utf8Length(CONTEXT_ELLIPSIS),
      0,
    );
  let left = Math.min(THREAD_SEND_PROMPT_MAX_BYTES - fixed, SESSION_CONTEXT_MAX_BYTES);
  if (left <= 0) return prompt;
  const sizes = sessions.map((s) => utf8Length(s.transcript));
  const budget = new Array<number>(sessions.length).fill(0);
  const order = sizes.map((_, i) => i).sort((a, b) => (sizes[a] ?? 0) - (sizes[b] ?? 0));
  order.forEach((index, position) => {
    const share = Math.floor(left / (order.length - position));
    const given = Math.min(sizes[index] ?? 0, share);
    budget[index] = given;
    left -= given;
  });
  const blocks = sessions
    .map((s, i) => {
      const room = budget[i] ?? 0;
      const body =
        (sizes[i] ?? 0) <= room
          ? s.transcript
          : `${CONTEXT_ELLIPSIS}${utf8Tail(s.transcript, room)}`;
      return body.length > CONTEXT_ELLIPSIS.length ? `${s.header}${body}` : '';
    })
    .filter(Boolean);
  if (blocks.length === 0) return prompt;
  const result = `${prompt}${CONTEXT_SEPARATOR}${blocks.join(CONTEXT_SEPARATOR)}`;
  return utf8Length(result) <= THREAD_SEND_PROMPT_MAX_BYTES ? result : prompt;
}
