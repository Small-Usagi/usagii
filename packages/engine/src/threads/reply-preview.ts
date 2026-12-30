/**
 * The start of a session's last reply, as one short line for the sessions list.
 *
 * `lastReplySql` is a correlated subquery for `thread.list`: the text of the first 40 `text.range`
 * rows (streamed pieces, in order) of the newest turn that has reply text (`t` is the listed
 * thread) and passes `visible`, a condition on `l.turn_id`. `replyPreview` turns that into plain words: Markdown marks and code blocks are dropped,
 * white space is folded, and the result is cut to `REPLY_PREVIEW_CHARS` characters.
 */

/** Longest preview, in characters (the row cuts it further to fit). */
export const REPLY_PREVIEW_CHARS = 140;

export const lastReplySql = (
  visible: string,
): string => `(SELECT group_concat(json_extract(r.payload_json, '$.text'), '')
   FROM (
     SELECT e.payload_json
     FROM event_log e
     WHERE e.thread_id = t.thread_id
       AND e.kind = 'text.range'
       AND e.turn_id = (
         SELECT l.turn_id
         FROM event_log l
         WHERE l.thread_id = t.thread_id AND l.kind = 'text.range' AND ${visible}
         ORDER BY l.seq DESC LIMIT 1)
     ORDER BY e.seq ASC
     LIMIT 40
   ) r)`;

/** Markdown to plain words: no code blocks, links keep their words, marks and headings go. */
export function plainReplyText(markdown: string): string {
  const withoutCodeBlocks: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLength = 0;
  const fenceMarker = (line: string): RegExpMatchArray | null => {
    const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    const unlisted = unquoted.replace(/^(?: {0,3}(?:[-+*]|\d+[.)])[ \t]+)/, '');
    return unlisted.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  };
  for (const line of markdown.split(/\r?\n/)) {
    const fence = fenceMarker(line);
    if (fenceChar) {
      const closingText = fence?.[1];
      const closingInfo = fence?.[2] ?? '';
      if (
        closingText &&
        closingText[0] === fenceChar &&
        closingText.length >= fenceLength &&
        closingInfo.trim() === ''
      ) {
        fenceChar = null;
        fenceLength = 0;
      }
      continue;
    }
    if (fence) {
      const openingText = fence[1];
      const openingInfo = fence[2] ?? '';
      if (openingText && !(openingText[0] === '`' && openingInfo.includes('`'))) {
        fenceChar = openingText[0] as '`' | '~';
        fenceLength = openingText.length;
      }
      continue;
    }
    withoutCodeBlocks.push(line);
  }

  return withoutCodeBlocks
    .join('\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>\n]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](?=\s|$|[.,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The preview from the reply's text, or null when it holds no words. */
export function replyPreview(text: string | null): string | null {
  if (!text) return null;
  const plain = plainReplyText(text);
  if (!plain) return null;
  const chars = Array.from(plain);
  if (chars.length <= REPLY_PREVIEW_CHARS) return plain;
  return `${chars
    .slice(0, REPLY_PREVIEW_CHARS - 1)
    .join('')
    .trimEnd()}…`;
}

/** `{ lastReply }` for a `thread.list` item, or nothing when the reply has no words. */
export function lastReplyField(text: string | null): { lastReply?: string } {
  const lastReply = replyPreview(text);
  return lastReply ? { lastReply } : {};
}
