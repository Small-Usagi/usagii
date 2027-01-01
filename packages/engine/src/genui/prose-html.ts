/** Full strip passes before the linear fallback. */
const MAX_STRIP_PASSES = 3;
/** Consumes each whole run, including runs that do not precede a tag starter. */
const TAG_OPENER_RUN_RE = /<+([A-Za-z/!?])?/g;

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return isAsciiAlpha(code) || (code >= 48 && code <= 57) || code === 45;
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

/**
 * Linear-time scanner matching `/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g` without regex
 * replacement so both CodeQL and worst-case inputs see deterministic O(N) behaviour.
 */
function stripRawHtmlTags(text: string): string {
  const len = text.length;
  let emitCursor = 0;
  let scanCursor = 0;
  let kept: string[] | null = null;
  while (scanCursor < len) {
    const lt = text.indexOf('<', scanCursor);
    if (lt === -1) break;
    let i = lt + 1;
    if (i < len && text.charCodeAt(i) === 47) i += 1; // optional '/'
    if (i >= len || !isAsciiAlpha(text.charCodeAt(i))) {
      scanCursor = lt + 1;
      continue;
    }
    i += 1;
    while (i < len && isTagNameChar(text.charCodeAt(i))) i += 1;

    let closeIdx = -1;
    if (i < len && text.charCodeAt(i) === 62) {
      closeIdx = i;
    } else if (i + 1 < len && text.charCodeAt(i) === 47 && text.charCodeAt(i + 1) === 62) {
      closeIdx = i + 1;
    } else if (i < len && isWhitespaceCode(text.charCodeAt(i))) {
      i += 1;
      while (i < len) {
        const ch = text.charCodeAt(i);
        if (ch === 60) break; // '<' aborts tag match
        if (ch === 62) {
          closeIdx = i;
          break;
        }
        i += 1;
      }
    }

    if (closeIdx !== -1) {
      if (kept === null) kept = [text.slice(0, lt)];
      else kept.push(text.slice(emitCursor, lt));
      emitCursor = closeIdx + 1;
      scanCursor = closeIdx + 1;
    } else {
      scanCursor = lt + 1;
    }
  }
  if (kept === null) return text;
  if (emitCursor < len) kept.push(text.slice(emitCursor));
  return kept.join('');
}

function stripDangerousBlocks(text: string): string {
  const opening = /<(?:script|style|iframe|object|embed)\b/gi;
  const closingByName = new Map<string, RegExp | null>();
  const kept: string[] = [];
  let cursor = 0;
  for (let match = opening.exec(text); match; match = opening.exec(text)) {
    const end = text.indexOf('>', opening.lastIndex);
    if (end === -1) break;

    const name = match[0].slice(1).toLowerCase();
    let closing = closingByName.get(name);
    if (closing === undefined) {
      closing = new RegExp(`</${name}\\s*>`, 'gi');
      closingByName.set(name, closing);
    }
    kept.push(text.slice(cursor, match.index));
    cursor = end + 1;
    if (closing) {
      closing.lastIndex = cursor;
      if (closing.test(text)) {
        // Successful searches consume the inspected range.
        cursor = closing.lastIndex;
      } else {
        // At most one unsuccessful suffix scan per name in this pass.
        closingByName.set(name, null);
      }
    }
    opening.lastIndex = cursor;
  }
  kept.push(text.slice(cursor));
  return kept.join('');
}

/**
 * Removes dangerous blocks and raw tags in bounded, linear work. A single pass is bypassable:
 * removing an inner tag can join its neighbours into a new one (`<scr<b>ipt>` -> `<script>`).
 * Up to `MAX_STRIP_PASSES` passes remove well-formed nesting (text that stabilises within them
 * gets exactly the fixpoint result); if it is still changing after the last pass, every remaining
 * run of `<` that precedes a tag-start character is dropped. Removing only `<` characters cannot create a
 * new `<`, and dropping the whole run means no surviving `<` precedes a tag-start character, so
 * the result never contains a tag opener however deeply the input nests, without rescanning the
 * text once per removed tag.
 */
function stripHtmlFromPlainSegment(segment: string): string {
  let current = segment;
  for (let pass = 0; pass < MAX_STRIP_PASSES; pass += 1) {
    const next = stripRawHtmlTags(stripDangerousBlocks(current));
    // Stable: no complete tag remains, and plain prose such as `a<b` is left untouched.
    if (next === current) return next;
    current = next;
  }
  // Nesting deeper than the pass budget: drop tag-opening `<` runs so no tag can survive.
  return current.replace(TAG_OPENER_RUN_RE, (run, starter: string | undefined) => starter ?? run);
}

/** Strips raw HTML tags outside inline backtick code spans while preserving prose and code. */
export function stripRawHtmlOutsideInlineCode(text: string): string {
  if (!text.includes('<')) return text;
  let out = '';
  let idx = 0;
  while (idx < text.length) {
    const tick = text.indexOf('`', idx);
    if (tick === -1) {
      out += stripHtmlFromPlainSegment(text.slice(idx));
      break;
    }
    if (tick > idx) {
      out += stripHtmlFromPlainSegment(text.slice(idx, tick));
    }
    let ticks = 1;
    while (text[tick + ticks] === '`') ticks += 1;
    const delim = '`'.repeat(ticks);
    const close = text.indexOf(delim, tick + ticks);
    if (close === -1) {
      out += text.slice(tick);
      break;
    }
    out += text.slice(tick, close + ticks);
    idx = close + ticks;
  }
  return out;
}
