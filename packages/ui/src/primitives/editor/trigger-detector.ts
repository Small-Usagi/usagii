export const EDITOR_TRIGGER_PREFIXES = ['@', '/', '$', '#', '!'] as const;
export type EditorTriggerPrefix = (typeof EDITOR_TRIGGER_PREFIXES)[number];

const PREFIX_SET: ReadonlySet<string> = new Set(EDITOR_TRIGGER_PREFIXES);
const HEX_COLOR_RE = /^[0-9a-fA-F]{3,8}$/;
const DOLLAR_QUERY_RE = /^(?:[a-zA-Z][\w.-]*)?$/;
const GENERAL_QUERY_RE = /^(?:[a-zA-Z][\w.-]*)?$/;
const BANG_QUERY_RE = /^(?:[a-zA-Z][\w.-]*(?::[^\s]*)?)?$/;
const AT_DECORATOR_RE = /^[A-Z][a-zA-Z0-9_]*$/;

export interface EditorTriggerMatch {
  readonly prefix: EditorTriggerPrefix;
  /** Offset of the prefix character in the plain-text document. */
  readonly start: number;
  /** Caret offset (end of the active query). */
  readonly end: number;
  /** Text typed after the prefix up to the caret (may be empty or include `:scope`). */
  readonly query: string;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

function isHexColorQuery(query: string): boolean {
  return (
    HEX_COLOR_RE.test(query) &&
    (query.length === 3 || query.length === 4 || query.length === 6 || query.length === 8) &&
    /\d/.test(query)
  );
}

/**
 * Pure scanner returning true when `offset` falls inside a fenced code block
 * (```` ```...``` ````) or an inline backtick span (`` `...` ``).
 */
export function isOffsetInsideCode(text: string, offset: number): boolean {
  let i = 0;
  let inFence = false;
  let inlineTicks = 0;

  while (i < text.length && i <= offset) {
    if (inFence) {
      if ((i === 0 || text[i - 1] === '\n') && text.startsWith('```', i)) {
        // Closing fence ends at end of line; offsets on the fence line itself are still inside.
        const lineEnd = text.indexOf('\n', i + 3);
        if (lineEnd === -1 || offset <= lineEnd) return true;
        inFence = false;
        i = lineEnd + 1;
        continue;
      }
      if (i === offset) return true;
      i += 1;
      continue;
    }

    if (inlineTicks > 0) {
      if (text[i] === '`') {
        let count = 0;
        while (text[i + count] === '`') count += 1;
        if (count === inlineTicks) {
          if (offset < i + count) return true;
          inlineTicks = 0;
          i += count;
          continue;
        }
        i += count;
        continue;
      }
      if (i === offset) return true;
      i += 1;
      continue;
    }

    if ((i === 0 || text[i - 1] === '\n') && text.startsWith('```', i)) {
      inFence = true;
      const lineEnd = text.indexOf('\n', i + 3);
      if (lineEnd === -1) return offset >= i;
      if (offset <= lineEnd) return true;
      i = lineEnd + 1;
      continue;
    }

    if (text[i] === '`') {
      let count = 0;
      while (text[i + count] === '`') count += 1;
      inlineTicks = count;
      if (offset < i + count) return true;
      i += count;
      continue;
    }

    i += 1;
  }

  return inFence || inlineTicks > 0;
}

/**
 * Detects an active 5-trigger composer query (`@`, `/`, `$`, `#`, `!`) at `caret`
 * under strict boundary disambiguation and code-fence / inline-backtick suppression:
 * - `/`: only at column 0 or immediately after `\n` (never inside file paths like `packages/ui/src`).
 * - `@`: only after whitespace or start-of-line (ignores `user@domain.com` and `@Decorator`).
 * - `$`: only after whitespace or start-of-line with `[a-zA-Z]` query (ignores `$100` and `${foo}`).
 * - `#`: only after whitespace (ignores `# Heading` at column 0 and `#11100E` hex colors).
 * - `!`: only after whitespace or start-of-line (ignores `"Fix this!"` and `user!.id`),
 *   supporting colon scoping (`!file:`, `!symbol:`, `!diff`, `!errors`, `!terminal`, `!runtime`).
 * - All 5 triggers are suppressed inside ```` ```...``` ```` fenced code blocks and `` `...` `` backticks.
 */
export function detectEditorTrigger(text: string, caret: number): EditorTriggerMatch | null {
  const end = Math.max(0, Math.min(caret, text.length));
  if (end === 0) return null;

  // Walk backwards over non-whitespace characters to find the start of the current token.
  let start = end;
  while (start > 0 && !isWhitespace(text[start - 1])) {
    start -= 1;
  }

  const ch = text[start];
  if (ch === undefined || !PREFIX_SET.has(ch) || start >= end) {
    return null;
  }

  const prefix = ch as EditorTriggerPrefix;
  const prevChar = start > 0 ? text[start - 1] : undefined;
  const query = text.slice(start + 1, end);

  if (isOffsetInsideCode(text, start)) {
    return null;
  }

  switch (prefix) {
    case '/': {
      if (start !== 0 && prevChar !== '\n') return null;
      if (!GENERAL_QUERY_RE.test(query)) return null;
      return { prefix, start, end, query };
    }

    case '@': {
      if (start !== 0 && !isWhitespace(prevChar)) return null;
      if (query.length > 0 && AT_DECORATOR_RE.test(query)) return null;
      if (!GENERAL_QUERY_RE.test(query)) return null;
      return { prefix, start, end, query };
    }

    case '$': {
      if (start !== 0 && !isWhitespace(prevChar)) return null;
      if (!DOLLAR_QUERY_RE.test(query)) return null;
      return { prefix, start, end, query };
    }

    case '#': {
      if (start === 0 || prevChar === '\n' || !isWhitespace(prevChar)) return null;
      if (!GENERAL_QUERY_RE.test(query)) return null;
      if (isHexColorQuery(query)) return null;
      return { prefix, start, end, query };
    }

    case '!': {
      if (start !== 0 && !isWhitespace(prevChar)) return null;
      if (!BANG_QUERY_RE.test(query)) return null;
      return { prefix, start, end, query };
    }
  }
}
