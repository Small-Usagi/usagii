/**
 * @primitive ComposerGrammar (6-token composer input grammar and its `\` escape)
 * @invariants
 * - Single source of truth for what a typed token means: `/` commands & workflows, `@` files & context,
 *   `$` skills, `#` snippets, `!` shell commands (submit time only) and `{{variable}}` placeholders. The live
 *   composer, submit-time parsing and authored `.md` templates all use this module.
 * - Code comes first: nothing here acts inside a fenced block (```` ``` ```` or `~~~`; an unclosed fence runs
 *   to the end) or an inline backtick span (an unclosed one runs to the end of its line).
 * - `/` only at column 0 or right after a newline. `@`, `$` and `#` at the start, after whitespace (U+3000
 *   included) or a CJK separator; `@` and `$` also right after an opening bracket or quote. `#name` is a
 *   snippet, `# name` stays a Markdown heading, and a bare `#` opens nothing. `$ARGUMENTS`, `$20` and `${var}`
 *   are never skills.
 * - `!` never opens a menu. `parseShellSubmission` reads a whole single-line draft that starts with it; `!!…`
 *   and a Markdown image stay text.
 * - `\` right before an active trigger turns it off. It stays visible while drafting, and
 *   `unescapeComposerText` drops exactly one from the run on submit. Every other backslash is left alone.
 *   `unescapeComposerText(escapeComposerText(text)) === text` for any text.
 * - Full-width IME prefixes (`＠＃＄／！`) count as their ASCII prefix. Each is one UTF-16 code unit, so
 *   offsets always index the original text.
 * - Pure, deterministic and dependency-free, with linear scans over text people and tools can supply.
 * @consumers `composer-template.ts`, `ComposerMentionResolver` (engine), `createComposerTriggerController`,
 *   `<Composer />`, `ordered-draft.ts`, `detectEditorTrigger` (UI), `packages/shared/test/composer-grammar.test.ts`
 */

export const COMPOSER_TRIGGER_PREFIXES = ['@', '/', '$', '#', '!'] as const;
export type ComposerTriggerPrefix = (typeof COMPOSER_TRIGGER_PREFIXES)[number];

const PREFIX_SET: ReadonlySet<string> = new Set(COMPOSER_TRIGGER_PREFIXES);

/** Full-width forms a Japanese / Chinese IME commits for the five prefixes. */
export const FULL_WIDTH_TRIGGER_PREFIXES: Readonly<Record<string, ComposerTriggerPrefix>> = {
  '！': '!',
  '＠': '@',
  '＃': '#',
  '＄': '$',
  '／': '/',
};

/** The trigger prefix `ch` types (ASCII or its full-width IME form), or `null`. */
export function composerTriggerPrefixOf(ch: string): ComposerTriggerPrefix | null {
  if (PREFIX_SET.has(ch)) return ch as ComposerTriggerPrefix;
  return FULL_WIDTH_TRIGGER_PREFIXES[ch] ?? null;
}

/** Sentence punctuation the grammar strips from the end of a token. */
export const TRAILING_PUNCT_CHARS = '.,;:!?)]}\'"';

/**
 * Strips a trailing run of `chars` with a linear scan. Regexes like `/[.-]+$/` backtrack
 * quadratically on long runs of those characters (CodeQL polynomial ReDoS).
 */
export function trimCharsEnd(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

// ---------------------------------------------------------------------------------------------
// Code spans
// ---------------------------------------------------------------------------------------------

export type TextRange = readonly [start: number, end: number];

function runLength(text: string, index: number): number {
  const ch = text[index];
  let end = index;
  while (end < text.length && text[end] === ch) end += 1;
  return end - index;
}

/**
 * End of the fenced block opened by `count` × `ch` at `from`: the end of the first later line that holds only
 * at least as many of them (CommonMark closing fence), or the end of the text when it is never closed. That line
 * is indented by at most three spaces, or exactly like the opening one: a tab counts for more than three.
 */
function fenceEnd(text: string, from: number, ch: string, count: number, indent: string): number {
  let lineStart = text.indexOf('\n', from);
  while (lineStart >= 0) {
    lineStart += 1;
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? text.length : nl;
    let i = lineStart;
    while (i < lineEnd && i - lineStart < 3 && text[i] === ' ') i += 1;
    if (text[i] !== ch && text.startsWith(indent, lineStart)) i = lineStart + indent.length;
    const run = text[i] === ch ? runLength(text, i) : 0;
    // `trim`: a CRLF closing line still closes the fence.
    if (run >= count && text.slice(i + run, lineEnd).trim() === '') return lineEnd;
    lineStart = nl;
  }
  return text.length;
}

/**
 * True when the run at `index` opens a fenced block (CommonMark): it starts its line after at most three
 * spaces, and the rest of a backtick fence's line holds no backtick. Any other backtick run is an inline span.
 */
function opensFence(text: string, index: number): boolean {
  const ch = text[index];
  if (runLength(text, index) < 3) return false;
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const indent = text.slice(lineStart, index);
  if (indent.length > 3 || indent.trim() !== '') return false;
  if (ch === '~') return true;
  const infoStart = index + runLength(text, index);
  const nl = text.indexOf('\n', infoStart);
  return !text.slice(infoStart, nl < 0 ? text.length : nl).includes('`');
}

/** `[start, end)` ranges of `text` that are code: fenced blocks and inline backtick spans. */
export function codeRanges(text: string): readonly TextRange[] {
  const ranges: TextRange[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '`' && ch !== '~') {
      i += 1;
      continue;
    }
    const count = runLength(text, i);
    let end = i + count;
    if (opensFence(text, i)) {
      end = fenceEnd(text, i + count, ch, count, text.slice(text.lastIndexOf('\n', i) + 1, i));
      ranges.push([i, end]);
    } else if (ch === '`') {
      const lineEnd = text.indexOf('\n', i);
      const limit = lineEnd < 0 ? text.length : lineEnd;
      // Only a run of exactly as many backticks closes the span: `` a ``` b `` is one span.
      let close = text.indexOf('`', end);
      while (close >= 0 && close < limit && runLength(text, close) !== count) {
        close = text.indexOf('`', close + runLength(text, close));
      }
      end = close >= 0 && close < limit ? close + count : limit;
      ranges.push([i, end]);
    }
    i = end;
  }
  return ranges;
}

/** Answers "is this index in one of the ranges" for indexes asked in ascending order, in linear time. */
export function rangeCursor(ranges: readonly TextRange[]): (index: number) => TextRange | null {
  let at = 0;
  return (index) => {
    while (at < ranges.length && (ranges[at] as TextRange)[1] <= index) at += 1;
    const range = ranges[at];
    return range && index >= range[0] ? range : null;
  };
}

/** True when `index` falls inside a fenced block or inline backtick span. */
export function isInsideCode(text: string, index: number): boolean {
  return codeRanges(text).some(([s, e]) => index >= s && index < e);
}

// ---------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------

/** Opening brackets and quotes (ASCII and CJK) `@` and `$` may follow directly. */
const OPENER_CHARS = '([{"\'“‘「『（［｛【〔〈《〝';
/** CJK separators that end a word the way a space does (CJK text has no spaces), openers included. */
const CJK_BOUNDARY_CHARS = '、。，；：？「『（［｛【〔〈《〝';

/** CJK sentence punctuation, which ends a reference; one that belongs to its argument is percent-escaped. */
export const CJK_SENTENCE_CHARS = '、。，；：？！';

/** Whether a token with `prefix` may start at `index`. */
export function hasTriggerBoundary(
  text: string,
  index: number,
  prefix: ComposerTriggerPrefix,
): boolean {
  if (index === 0) return true;
  const before = text.charAt(index - 1);
  if (prefix === '/') return before === '\n';
  if (prefix === '!') return false;
  if (/\s/.test(before) || CJK_BOUNDARY_CHARS.includes(before)) return true;
  // `[text](#anchor)` is a link, not a snippet.
  return prefix !== '#' && OPENER_CHARS.includes(before);
}

/** What may follow each prefix up to the caret. `@` also takes paths (`src/a.ts`, `.env`, `メモ.md`). */
const PARTIAL_QUERY: Readonly<Record<ComposerTriggerPrefix, RegExp>> = {
  '/': /^(?:[a-zA-Z][\w.:-]*)?$/,
  '@': /^(?:[a-z]+:\S*|[\p{L}\p{N}_.:/%#~+-]*)$/u,
  $: /^(?:[a-zA-Z][\w.:-]*)?$/,
  '#': /^[a-zA-Z][\w-]*$/,
  '!': /^(?!)$/,
};
/** The longest complete token after each prefix. */
const TOKEN: Readonly<Record<ComposerTriggerPrefix, RegExp>> = {
  '/': /^[a-zA-Z][\w.:-]*/,
  '@': new RegExp(
    `^(?:[a-z]+:[^\\s${CJK_SENTENCE_CHARS}]+|[\\p{L}\\p{N}_.][\\p{L}\\p{N}_.:/%#~+-]*)`,
    'u',
  ),
  $: /^[a-zA-Z][\w.:-]*/,
  '#': /^[a-zA-Z][\w-]*/,
  '!': /^(?!)/,
};
/** `$ARGUMENTS` is the placeholder of imported command files, never a skill. */
const isReserved = (prefix: ComposerTriggerPrefix, body: string): boolean =>
  prefix === '$' && body === 'ARGUMENTS';

/** A complete trigger token found in text. */
export interface ComposerTriggerMatch {
  readonly prefix: Exclude<ComposerTriggerPrefix, '!'>;
  readonly start: number;
  /** Exclusive end. */
  readonly end: number;
  /** Raw token with its ASCII prefix, e.g. `@commit:abc123`. */
  readonly raw: string;
  /** What stands before the first colon, e.g. `commit`; the whole body when there is no scope. */
  readonly name: string;
  /** Colon-scoped argument, e.g. `abc123`. */
  readonly arg?: string;
}

/** Splits a token's body into its scope and argument: `file:src/a.ts`, but not the path `src/a.ts:12`. */
export function splitScope(body: string): { readonly name: string; readonly arg?: string } {
  const match = /^([a-z]+):(.+)$/s.exec(body);
  return match ? { name: match[1] as string, arg: match[2] as string } : { name: body };
}

/** The complete token at `index`, whose boundary and code context the caller has checked. */
function parseTokenAt(
  text: string,
  index: number,
  prefix: ComposerTriggerPrefix,
): ComposerTriggerMatch | null {
  if (prefix === '!') return null;
  // A token never holds whitespace, so only the rest of this word is looked at.
  const rest = text.slice(index + 1);
  const token = TOKEN[prefix].exec(rest)?.[0] ?? '';
  const scoped = splitScope(token).arg !== undefined;
  const body = trimCharsEnd(token, scoped ? TRAILING_PUNCT_CHARS : `${TRAILING_PUNCT_CHARS}-`);
  if (!body || isReserved(prefix, body)) return null;
  const end = index + 1 + body.length;
  // The token must end at a word boundary; full-width punctuation after it is sentence punctuation.
  if (/[\w@$#/]/.test(text.charAt(end))) return null;
  return { prefix, start: index, end, raw: `${prefix}${body}`, ...splitScope(body) };
}

/** Finds every complete trigger token in `text`, honouring boundary and code rules. */
export function scanComposerTriggers(text: string): readonly ComposerTriggerMatch[] {
  const inCode = rangeCursor(codeRanges(text));
  const out: ComposerTriggerMatch[] = [];
  let i = 0;
  while (i < text.length) {
    const code = inCode(i);
    if (code) {
      i = code[1];
      continue;
    }
    const prefix = composerTriggerPrefixOf(text.charAt(i));
    const match =
      prefix && hasTriggerBoundary(text, i, prefix) ? parseTokenAt(text, i, prefix) : null;
    if (match) out.push(match);
    i = match ? match.end : i + 1;
  }
  return out;
}

/** The trigger the caret is currently typing (popover query), or `null`. */
export interface ActiveComposerTrigger {
  readonly prefix: ComposerTriggerPrefix;
  /** Index of the prefix character. */
  readonly start: number;
  /** Text typed after the prefix up to the caret (may be empty, may contain `:`). */
  readonly query: string;
}

/** First index at or after `from` (and before `end`) that is not an opening bracket/quote. */
function skipOpeners(text: string, from: number, end: number): number {
  let start = from;
  while (start < end && OPENER_CHARS.includes(text.charAt(start))) start += 1;
  return start;
}

/** The trigger typed from `start` (already past any openers) up to `end`, or `null`. */
function activeTriggerAt(text: string, start: number, end: number): ActiveComposerTrigger | null {
  if (start >= end) return null;
  const prefix = composerTriggerPrefixOf(text.charAt(start));
  if (!prefix || prefix === '!' || !hasTriggerBoundary(text, start, prefix)) return null;
  const query = text.slice(start + 1, end);
  if (!PARTIAL_QUERY[prefix].test(query) || isReserved(prefix, query)) return null;
  if (isInsideCode(text, start)) return null;
  return { prefix, start, query };
}

/**
 * The trigger being typed at `caret`: walks back over non-whitespace to the token start and checks boundary,
 * code and the partial grammar (`@`, `$ui`, `@commit:ab`). CJK text has no spaces, so when the run's start is
 * not a trigger, one right after a CJK separator inside the run (`看一下、@ex`) is tried next, earliest first.
 * A candidate inside an opener run that was already skipped is not looked at again, which keeps a long run of
 * openers linear.
 */
export function findActiveTrigger(text: string, caret: number): ActiveComposerTrigger | null {
  const end = Math.max(0, Math.min(caret, text.length));
  let runStart = end;
  while (runStart > 0 && !/\s/.test(text.charAt(runStart - 1))) runStart -= 1;
  let examined = skipOpeners(text, runStart, end);
  const atRunStart = activeTriggerAt(text, examined, end);
  if (atRunStart) return atRunStart;
  for (let from = runStart + 1; from < end; from += 1) {
    if (from <= examined || !CJK_BOUNDARY_CHARS.includes(text.charAt(from - 1))) continue;
    examined = skipOpeners(text, from, end);
    const trigger = activeTriggerAt(text, examined, end);
    if (trigger) return trigger;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// `!cmd`
// ---------------------------------------------------------------------------------------------

/**
 * The shell command a whole draft asks for: one line that starts with `!` at column 0 (`command` is empty for a
 * bare `!`). `null` for anything else: several lines, an escaped `\!`, `!!…` and a Markdown image.
 */
export function parseShellSubmission(draft: string): { readonly command: string } | null {
  const line = /^[!！]([^\r\n]*)$/.exec(draft)?.[1];
  if (line === undefined || /^[!！]/.test(line) || /^\[[^\]]*\]\(/.test(line)) return null;
  return { command: line.trim() };
}

// ---------------------------------------------------------------------------------------------
// Backslash escapes
// ---------------------------------------------------------------------------------------------

/**
 * Whether the run of backslashes at `[start, end)` stands right before a trigger that would act without it.
 * `shell` answers for `!`, whose rule differs between a draft and a template.
 */
export function escapesTrigger(
  text: string,
  start: number,
  end: number,
  shell: (index: number) => boolean,
): boolean {
  if (text.startsWith('{{', end)) return true;
  const prefix = composerTriggerPrefixOf(text.charAt(end));
  if (!prefix) return false;
  if (prefix === '!') return shell(end);
  if (!hasTriggerBoundary(text, start, prefix)) return false;
  const next = text.slice(end + 1, end + 64);
  if (prefix === '@') return /^[\p{L}\p{N}._-]/u.test(next);
  return /^[a-zA-Z]/.test(next) && !(prefix === '$' && /^ARGUMENTS(?![.:-]*\w)/.test(next));
}

const draftShell =
  (text: string) =>
  (index: number): boolean =>
    /^\\*$/.test(text.slice(0, index)) && parseShellSubmission(text.slice(index)) !== null;

/** `text` with a plain letter for each character of a chip: a backtick or line break in its name was not typed. */
function withoutChipNames(text: string, skip: readonly TextRange[]): string {
  let typed = '';
  for (const [start, end] of skip) {
    // One name can start another (`@file:a` in `@file:abc`), so ranges may overlap.
    typed += text.slice(typed.length, start);
    typed += 'x'.repeat(Math.max(0, end - typed.length));
  }
  return typed + text.slice(typed.length);
}

/** Where the runs of backslashes start that turn a trigger off, outside code and the chips in `skip`. */
function activeEscapes(text: string, skip: readonly TextRange[] = []): number[] {
  const typed = withoutChipNames(text, skip);
  const inCode = rangeCursor(codeRanges(typed));
  const inSkip = rangeCursor(skip);
  const chips = new Set(skip.map(([start]) => start));
  const shell = draftShell(typed);
  const found: number[] = [];
  let i = 0;
  while (i < text.length) {
    const off = inCode(i) ?? inSkip(i);
    if (off) {
      i = off[1];
    } else if (text[i] === '\\') {
      const end = i + runLength(text, i);
      if (!chips.has(end) && escapesTrigger(text, i, end, shell)) found.push(i);
      i = end;
    } else {
      i += 1;
    }
  }
  return found;
}

/**
 * Where a draft's text drops one `\` when it is sent: before each trigger it turned off. `skip` holds the ranges of
 * chips, whose text is already final.
 */
export const composerUnescapePoints = activeEscapes;

/** `text` from `start` to `end` without the characters at `points` ({@link composerUnescapePoints}). */
export function unescapeAt(
  text: string,
  points: readonly number[],
  start = 0,
  end = text.length,
): string {
  let out = '';
  let from = start;
  for (const at of points) {
    if (at < start || at >= end) continue;
    out += text.slice(from, at);
    from = at + 1;
  }
  return out + text.slice(from, end);
}

/** The text a draft sends. */
export const unescapeComposerText = (text: string, skip: readonly TextRange[] = []): string =>
  unescapeAt(text, activeEscapes(text, skip));

/**
 * Where a sent message needs one more `\` when it goes back into the composer, so that sending it again gives the
 * same text and it runs neither as a `!cmd` nor as a `/command`. `skip` holds the ranges that become chips.
 */
export function composerEscapePoints(text: string, skip: readonly TextRange[] = []): number[] {
  const chipFirst = skip[0]?.[0] === 0;
  const typed = withoutChipNames(text, skip);
  const runs = !chipFirst && (parseShellSubmission(typed) !== null || /^[/／][a-zA-Z]/.test(text));
  return [...(runs ? [0] : []), ...activeEscapes(text, skip)];
}

/** `text` from `start` to `end`, with a `\` put in at each of `points` ({@link composerEscapePoints}). */
export function escapeAt(
  text: string,
  points: readonly number[],
  start = 0,
  end = text.length,
): string {
  let out = '';
  let from = start;
  for (const at of points) {
    if (at < start || at >= end) continue;
    out += `${text.slice(from, at)}\\`;
    from = at;
  }
  return out + text.slice(from, end);
}

/** The reverse of {@link unescapeComposerText}; `skip` holds the ranges that become chips. */
export const escapeComposerText = (text: string, skip: readonly TextRange[] = []): string =>
  escapeAt(text, composerEscapePoints(text, skip));
