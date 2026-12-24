import { z } from 'zod';
import { type QueuedFollowUpItem, queuedFollowUpItemSchema } from './extensions';
import { serializeUserTerminalRunBlock, type UserTerminalRunEnvelopeInput } from './shell';

/**
 * @primitive ComposerTriggerGrammar (5-trigger composer input grammar)
 * @invariants
 * - Exactly five independent trigger prefixes: `@` agents & execution targets, `/` commands &
 *   workflows, `$` skills / snippets / rules, `#` sessions / projects / external knowledge, `!` local
 *   session & workspace context. Each prefix owns a disjoint kind set (`COMPOSER_TRIGGER_KINDS`).
 * - Word-boundary rule: a trigger only fires at the start of the text or after whitespace
 *   (including U+3000 ideographic space) / an opening bracket or quote (ASCII or CJK `「『（［｛【〔〈《〝`)
 *   / a CJK separator (`、。，；：？`), and must be followed by an ASCII letter (or nothing, while
 *   typing). `/` additionally only fires at column 0 or right after a newline (optionally indented).
 * - Full-width IME prefixes (`！＠＃＄／`, U+FF01/FF20/FF03/FF04/FF0F; `FULL_WIDTH_TRIGGER_PREFIXES`)
 *   detect as their ASCII prefix. Each is one UTF-16 code unit, so every offset (`start`, `end`)
 *   still indexes the original text; `raw` always carries the ASCII prefix, and a picked row
 *   replaces the full-width character with its ASCII ref.
 * - Suppression rule: never fires inside fenced code blocks (```` ``` ````, an unclosed fence runs to
 *   the end of the text), inline backtick spans (an unclosed span runs to the end of its line),
 *   e-mail addresses (`user@domain.com`), paths (`packages/ui/src`), money (`$100`), template
 *   literals (`${var}`), hex colours (`#11100E`) or non-null assertions (`user!.id`).
 * - Selected mentions serialize ONLY into the user turn envelope (`<attached_context>`,
 *   `<active_skill>`, `<delegation_target>`); nothing here ever touches the frozen static system
 *   prompt prefix.
 * - Pure, deterministic and dependency-free (Zod only): shared verbatim by the engine resolver and
 *   the UI popover controller so both sides agree on what is a trigger.
 * @consumers `ComposerMentionResolver` (engine), `createComposerTriggerController` (UI),
 *   `<ComposerTriggerPopover />`, `packages/engine/test/composer-grammar-queue.test.ts`,
 *   `packages/ui/test/composer-triggers.test.tsx`
 */

export const COMPOSER_TRIGGER_PREFIXES = ['@', '/', '$', '#', '!'] as const;
export const composerTriggerPrefixSchema = z.enum(COMPOSER_TRIGGER_PREFIXES);
export type ComposerTriggerPrefix = z.infer<typeof composerTriggerPrefixSchema>;

/** Disjoint kind sets per prefix. Workspace / runtime context lives exclusively under `!`. */
export const COMPOSER_TRIGGER_KINDS = {
  '@': ['agent', 'harness'],
  '/': ['command', 'workflow', 'spawn'],
  $: ['skill', 'snippet', 'rule'],
  '#': ['thread', 'project', 'docs', 'mcp'],
  '!': [
    'file',
    'folder',
    'symbol',
    'diff',
    'staged',
    'commit',
    'branch',
    'pr',
    'issue',
    'errors',
    'terminal',
    'runtime',
    'browser',
    'checklist',
    'pinned',
  ],
} as const satisfies Record<ComposerTriggerPrefix, readonly string[]>;

export const composerMentionKindSchema = z.enum([
  ...COMPOSER_TRIGGER_KINDS['@'],
  ...COMPOSER_TRIGGER_KINDS['/'],
  ...COMPOSER_TRIGGER_KINDS.$,
  ...COMPOSER_TRIGGER_KINDS['#'],
  ...COMPOSER_TRIGGER_KINDS['!'],
  'image',
]);
export type ComposerMentionKind = z.infer<typeof composerMentionKindSchema>;

/** Envelope block a resolved pill serializes into (user turn only). */
export const userTurnEnvelopeSlotSchema = z.enum([
  'attached_context',
  'active_skill',
  'delegation_target',
]);
export type UserTurnEnvelopeSlot = z.infer<typeof userTurnEnvelopeSlotSchema>;

/** Maps a prefix to its envelope slot (`/` commands never become pills). */
export function envelopeSlotForPrefix(prefix: ComposerTriggerPrefix): UserTurnEnvelopeSlot | null {
  switch (prefix) {
    case '@':
      return 'delegation_target';
    case '$':
      return 'active_skill';
    case '#':
    case '!':
      return 'attached_context';
    default:
      return null;
  }
}

/** One masked secret found in outbound attachment text (`{{API_KEY_<hash>}}` placeholder). */
export const secretMaskFindingSchema = z.strictObject({
  ruleId: z.string().min(1).max(64),
  placeholder: z.string().regex(/^\{\{API_KEY_[0-9a-f]{8}\}\}$/),
  line: z.int().positive().optional(),
});
export type SecretMaskFinding = z.infer<typeof secretMaskFindingSchema>;

export const RESOLVED_PILL_CONTENT_MAX_CHARS = 65_536;

/**
 * A mention resolved to concrete context. `content` is already secret-masked; the warnings list the
 * masked spans (field name kept as `secretlintWarnings` for the composer contract, but produced by
 * the engine's zero-dependency deterministic masker).
 */
export const resolvedAttachmentPillSchema = z.strictObject({
  id: z.string().min(1).max(256),
  prefix: composerTriggerPrefixSchema,
  kind: composerMentionKindSchema,
  /** Canonical raw token, e.g. `!file:src/a.ts`, `@explore`, `#docs:react`. */
  ref: z.string().min(2).max(1024),
  label: z.string().min(1).max(256),
  tokenCount: z.int().nonnegative(),
  secretlintWarnings: z.array(secretMaskFindingSchema).max(256),
  content: z.string().max(RESOLVED_PILL_CONTENT_MAX_CHARS).optional(),
  truncated: z.boolean().optional(),
});
export type ResolvedAttachmentPill = z.infer<typeof resolvedAttachmentPillSchema>;

/** A queued or steering follow-up (single definition shared with the `queue.*` wire frames). */
export const queuedFollowUpSchema = queuedFollowUpItemSchema;
export type QueuedFollowUp = QueuedFollowUpItem;

/** One declared `/command` argument (`$ARGUMENTS` parameter bar field). */
export const slashCommandArgumentSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z][\w-]{0,63}$/),
  description: z.string().max(400).optional(),
  required: z.boolean().optional(),
  default: z.string().max(2048).optional(),
});
export type SlashCommandArgument = z.infer<typeof slashCommandArgumentSchema>;

export const slashCommandSourceSchema = z.enum(['builtin', 'workflow', 'custom', 'spawn']);
export type SlashCommandSource = z.infer<typeof slashCommandSourceSchema>;

export const ITEM_GROUP_MAX = 40;
/** Name of a group the user made for commands or skills. A group exists while something is in it. */
export const itemGroupSchema = z
  .string()
  .max(ITEM_GROUP_MAX)
  .regex(/^[^\s"\\](?:[^\r\n"\\]*[^\s"\\])?$/);
/** The heading of what comes with the app, which users can't add to. */
export const isAppGroup = (group: string): boolean => group.trim().toLowerCase() === 'usagii';

/** A `/` command definition: built-in, saved workflow, custom `.usagii/commands/*.md`, or spawn. */
export const slashCommandDefSchema = z.strictObject({
  /** Token without `/`, namespaced like `spawn:explore`. */
  name: z.string().regex(/^[A-Za-z][\w.-]*(?::[\w.-]+)?$/),
  source: slashCommandSourceSchema,
  /** May have several lines; menus show it on one. */
  description: z.string().max(2_000).optional(),
  /** Prompt template; `$ARGUMENTS` = all args, `$name` / `{{name}}` = one declared argument. */
  template: z.string().max(65_536).optional(),
  argumentsSchema: z.array(slashCommandArgumentSchema).max(16).optional(),
  /** The heading it stands under in the `/` menu and in Settings; made up by the user. */
  group: itemGroupSchema.optional(),
});
export type SlashCommandDef = z.infer<typeof slashCommandDefSchema>;

/** Built-in `@` execution targets: single-turn harness/model overrides. */
export const COMPOSER_HARNESS_TARGETS = [
  { name: 'codex', detail: 'OpenAI Codex harness' },
  { name: 'claude', detail: 'Claude Code harness' },
  { name: 'gemini', detail: 'Gemini CLI harness' },
] as const;

/**
 * Thread slug used for `#thread-name` (lowercase, dash-separated title, max 64 chars). Always starts
 * with a letter so the trigger grammar accepts it (`2026 Planning` → `t-2026-planning`). Slugs are
 * for search and display only: a picked thread is referenced by {@link threadRef} (its stable id).
 */
export function threadSlug(title: string): string {
  const slug = trimCharsEnd(
    trimCharsStart(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-'),
    '-',
  ).slice(0, 64);
  if (!slug) return 'thread';
  return /^[a-z]/.test(slug) ? slug : trimCharsEnd(`t-${slug}`.slice(0, 64), '-');
}

/** Sentence punctuation the trigger grammar strips from the end of a token. */
const TRAILING_PUNCT_CHARS = '.,;:!?)]}\'"';

/**
 * Strips a trailing run of `chars` with a linear scan. Regexes like `/[.-]+$/` backtrack
 * quadratically on long runs of those characters (CodeQL polynomial ReDoS).
 */
function trimCharsEnd(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

/** Strips a leading run of `chars` with a linear scan. */
function trimCharsStart(value: string, chars: string): string {
  let start = 0;
  while (start < value.length && chars.includes(value.charAt(start))) start += 1;
  return value.slice(start);
}

/** Canonical ref of a picked thread: `#thread:<threadId>`, unambiguous across equal titles. */
export function threadRef(threadId: string): string {
  return `#thread:${encodeComposerRefArg(threadId)}`;
}

/**
 * Encodes a scoped ref argument (`!file:<path>`, `!folder:<path>`, `!symbol:<path>#<name>`) so the
 * whole value survives {@link scanComposerTriggers}: whitespace, `%` and `#` are percent-escaped,
 * and so is any trailing punctuation the grammar would otherwise strip. Plain paths stay readable
 * (`src/a.ts` → `src/a.ts`; `docs/Release Notes.md` → `docs/Release%20Notes.md`).
 */
export function encodeComposerRefArg(value: string): string {
  // Interior `.`, `,`, `:` … are left alone; only the run at the very end needs escaping.
  const body = trimCharsEnd(value, TRAILING_PUNCT_CHARS);
  const tail = value.slice(body.length);
  const hex = (ch: string): string => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  return body.replace(/[%\s#]/g, (ch) => encodeURIComponent(ch)) + tail.replace(/./g, hex);
}

/** Inverse of {@link encodeComposerRefArg}; a malformed escape leaves the raw value unchanged. */
export function decodeComposerRefArg(value: string): string {
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------------------------------------
// Code-region masking
// ---------------------------------------------------------------------------------------------

/**
 * End of the fenced block opened by a run of `ticks` backticks at `from`: the end of the first
 * later line that holds only a run of at least `ticks` backticks (CommonMark closing fence), or the
 * end of the text when the fence is never closed.
 */
function fenceEnd(text: string, from: number, ticks: number): number {
  // `\r?`: a CRLF closing line still closes the fence.
  const closeRe = new RegExp(`^[ \\t]{0,3}\`{${ticks},}[ \\t]*\\r?$`);
  let lineStart = text.indexOf('\n', from);
  while (lineStart >= 0) {
    lineStart += 1;
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? text.length : nl;
    if (closeRe.test(text.slice(lineStart, lineEnd))) return lineEnd;
    lineStart = nl;
  }
  return text.length;
}

/**
 * True when the backtick run at `index` opens a fenced block (CommonMark): it starts its line
 * after at most three spaces of indentation, and the rest of that line holds no backtick. Any
 * other run (`Example ```code``` then`) is an inline span closed on the same line.
 */
function opensFence(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const indent = text.slice(lineStart, index);
  if (indent.length > 3 || indent.trim() !== '') return false;
  let ticksEnd = index;
  while (text[ticksEnd] === '`') ticksEnd += 1;
  const nl = text.indexOf('\n', ticksEnd);
  return !text.slice(ticksEnd, nl < 0 ? text.length : nl).includes('`');
}

/**
 * Returns `[start, end)` ranges of `text` that are code: fenced blocks (closed only by a fence line
 * at least as long as the opener; an unclosed fence runs to the end) and inline backtick spans (an
 * unclosed span runs to the end of its line).
 */
export function codeRanges(text: string): ReadonlyArray<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text.startsWith('```', i) && opensFence(text, i)) {
      let ticks = 3;
      while (text[i + ticks] === '`') ticks += 1;
      const end = fenceEnd(text, i + ticks, ticks);
      ranges.push([i, end]);
      i = end;
      continue;
    }
    if (text[i] === '`') {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks += 1;
      const marker = '`'.repeat(ticks);
      const lineEnd = text.indexOf('\n', i);
      const limit = lineEnd < 0 ? n : lineEnd;
      const close = text.indexOf(marker, i + ticks);
      const end = close >= 0 && close < limit ? close + ticks : limit;
      ranges.push([i, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return ranges;
}

/** True when `index` falls inside a fenced block or inline backtick span. */
export function isInsideCode(text: string, index: number): boolean {
  return codeRanges(text).some(([s, e]) => index >= s && index < e);
}

// ---------------------------------------------------------------------------------------------
// Trigger scanning
// ---------------------------------------------------------------------------------------------

/** A complete trigger token found in text. */
export interface ComposerTriggerMatch {
  readonly prefix: ComposerTriggerPrefix;
  readonly start: number;
  /** Exclusive end. */
  readonly end: number;
  /** Raw token including prefix, e.g. `!commit:abc123`. */
  readonly raw: string;
  /** Name part after the prefix, e.g. `commit`. */
  readonly name: string;
  /** Colon-scoped argument, e.g. `abc123`. */
  readonly arg?: string;
}

const PREFIX_SET: ReadonlySet<string> = new Set(COMPOSER_TRIGGER_PREFIXES);

/**
 * Full-width forms a Japanese / Chinese IME commits for the five prefixes (`！＠＃＄／`). Each is a
 * single UTF-16 code unit, like its ASCII prefix, so detection maps it without moving any offset.
 */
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

/** Opening brackets and quotes (ASCII and CJK) a trigger may follow directly. */
const OPENER_CHARS = '([{"\'“‘「『（［｛【〔〈《〝';
/**
 * CJK separators that end a word the way a space does (CJK text has no spaces): the ideographic
 * comma / full stop, full-width comma, semicolon, colon and question mark, and the CJK openers.
 * U+3000 ideographic space is already whitespace (`\s`).
 */
const CJK_BOUNDARY_CHARS = '、。，；：？「『（［｛【〔〈《〝';
const NAME_RE = /^[A-Za-z][\w.-]*/;
const ARG_RE = /^:[^\s]*/;
const HEX_COLOR_RE = /^[0-9a-fA-F]{3,8}$/;

function isBoundaryChar(ch: string): boolean {
  // `''.includes('')` is true: an absent character is never a boundary.
  if (ch.length !== 1) return false;
  return /\s/.test(ch) || OPENER_CHARS.includes(ch) || CJK_BOUNDARY_CHARS.includes(ch);
}

function hasBoundaryBefore(text: string, index: number, prefix: ComposerTriggerPrefix): boolean {
  if (prefix === '/') {
    // Column 0, or after a newline with optional indentation (ASCII or ideographic spaces).
    let j = index - 1;
    while (j >= 0 && (text[j] === ' ' || text[j] === '\t' || text[j] === '\u3000')) j -= 1;
    return j < 0 || text[j] === '\n';
  }
  if (index === 0) return true;
  return isBoundaryChar(text[index - 1] ?? '');
}

/** Hex colour guard: `#11100E`, `#fff0` (at least one digit, 3/4/6/8 hex chars). */
function looksLikeHexColor(prefix: ComposerTriggerPrefix, body: string): boolean {
  if (prefix !== '#') return false;
  return HEX_COLOR_RE.test(body) && [3, 4, 6, 8].includes(body.length) && /\d/.test(body);
}

function parseTokenAt(
  text: string,
  index: number,
  prefix: ComposerTriggerPrefix,
): ComposerTriggerMatch | null {
  const rest = text.slice(index + 1);
  const nameMatch = NAME_RE.exec(rest);
  if (!nameMatch) return null;
  let name = nameMatch[0];
  let consumed = name.length;
  let arg: string | undefined;
  const argMatch = ARG_RE.exec(rest.slice(consumed));
  if (argMatch && argMatch[0].length > 1) {
    const rawArg = argMatch[0].slice(1);
    const trimmed = trimCharsEnd(rawArg, TRAILING_PUNCT_CHARS);
    if (trimmed.length > 0) {
      arg = trimmed;
      consumed += 1 + trimmed.length;
    }
  }
  // Names never end with `.` / `-` (sentence punctuation, e.g. "ask @explore.").
  if (arg === undefined) {
    const trimmedName = trimCharsEnd(name, '.-');
    consumed -= name.length - trimmedName.length;
    name = trimmedName;
  }
  if (!name) return null;
  if (looksLikeHexColor(prefix, name)) return null;
  const end = index + 1 + consumed;
  // The token must end at a word boundary (no `user!.id`-style continuation). Full-width
  // punctuation after it (`@explore！`) is sentence punctuation, not a continuation.
  const after = text[end];
  if (after !== undefined && /[\w@$#!/]/.test(after)) return null;
  return {
    prefix,
    start: index,
    end,
    // Always the ASCII prefix: a full-width `＠explore` resolves as `@explore`.
    raw: `${prefix}${text.slice(index + 1, end)}`,
    name,
    ...(arg !== undefined ? { arg } : {}),
  };
}

/** Finds every complete trigger token in `text`, honouring boundary and code suppression rules. */
export function scanComposerTriggers(text: string): readonly ComposerTriggerMatch[] {
  const code = codeRanges(text);
  const inCode = (i: number): boolean => code.some(([s, e]) => i >= s && i < e);
  const out: ComposerTriggerMatch[] = [];
  let i = 0;
  while (i < text.length) {
    const prefix = composerTriggerPrefixOf(text[i] ?? '');
    if (prefix && !inCode(i)) {
      if (hasBoundaryBefore(text, i, prefix)) {
        const match = parseTokenAt(text, i, prefix);
        if (match) {
          out.push(match);
          i = match.end;
          continue;
        }
      }
    }
    i += 1;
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

const PARTIAL_QUERY_RE = /^(?:[A-Za-z][\w.-]*(?::\S*)?)?$/;

/** First index at or after `from` (and before `end`) that is not an opening bracket/quote. */
function skipOpeners(text: string, from: number, end: number): number {
  let start = from;
  while (start < end && OPENER_CHARS.includes(text[start] ?? '')) start += 1;
  return start;
}

/** The trigger typed from `start` (already past any openers) up to `end`, or `null`. */
function activeTriggerAt(text: string, start: number, end: number): ActiveComposerTrigger | null {
  if (start >= end) return null;
  const prefix = composerTriggerPrefixOf(text[start] ?? '');
  if (!prefix) return null;
  if (!hasBoundaryBefore(text, start, prefix)) return null;
  if (isInsideCode(text, start)) return null;
  const query = text.slice(start + 1, end);
  if (!PARTIAL_QUERY_RE.test(query)) return null;
  if (looksLikeHexColor(prefix, query)) return null;
  return { prefix, start, query };
}

/**
 * Resolves the trigger being typed at `caret`: walks back over non-whitespace to the token start
 * and validates boundary, code suppression and the partial grammar (`@`, `!fi`, `!commit:ab`).
 * The full-width IME prefixes (`＠ex`) count as their ASCII prefix; `start` still indexes `text`.
 * CJK text has no spaces, so when the run's start is not a trigger, one right after a CJK
 * separator inside the run (`看一下、@ex`) is tried next, earliest first. Each candidate first
 * skips opening brackets/quotes (the trigger may follow one: `看「@ex`); a candidate inside an
 * opener run already skipped lands on the same index, so it is not re-examined, which keeps a
 * long run of openers linear rather than quadratic.
 */
export function findActiveTrigger(text: string, caret: number): ActiveComposerTrigger | null {
  const end = Math.max(0, Math.min(caret, text.length));
  let runStart = end;
  while (runStart > 0 && !/\s/.test(text[runStart - 1] ?? '')) runStart -= 1;
  // Index reached by the last candidate after skipping openers; every `from` up to it resolves
  // to that same index (only openers lie between), so it has already been examined.
  let examined = skipOpeners(text, runStart, end);
  const atRunStart = activeTriggerAt(text, examined, end);
  if (atRunStart) return atRunStart;
  for (let from = runStart + 1; from < end; from += 1) {
    if (from <= examined) continue;
    if (!CJK_BOUNDARY_CHARS.includes(text[from - 1] ?? '\0')) continue;
    examined = skipOpeners(text, from, end);
    const trigger = activeTriggerAt(text, examined, end);
    if (trigger) return trigger;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Templates: `$ARGUMENTS` and `{{variable}}` tab-stops
// ---------------------------------------------------------------------------------------------

const VARIABLE_RE = /\{\{\s*([A-Za-z][\w-]*)\s*\}\}/g;

/** Distinct `{{variable}}` tab-stop names in a snippet / command template, in first-seen order. */
export function listTemplateVariables(template: string): readonly string[] {
  const seen: string[] = [];
  for (const m of template.matchAll(VARIABLE_RE)) {
    const name = m[1];
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/** `{{variable}}` tab-stop ranges, in order (for Tab navigation in the composer). */
export function templateTabStops(
  text: string,
): ReadonlyArray<{ readonly name: string; readonly start: number; readonly end: number }> {
  const out: Array<{ name: string; start: number; end: number }> = [];
  for (const m of text.matchAll(VARIABLE_RE)) {
    if (m.index === undefined || !m[1]) continue;
    out.push({ name: m[1], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/**
 * Expands a `/command` template. `$ARGUMENTS` receives the full argument string; each declared
 * argument fills `$name` and `{{name}}` (falling back to its `default`, else left as a tab-stop).
 */
export function expandSlashCommandTemplate(
  def: Pick<SlashCommandDef, 'template' | 'argumentsSchema'>,
  input: { readonly args?: string; readonly values?: Readonly<Record<string, string>> },
): string {
  const template = def.template ?? '';
  const values = input.values ?? {};
  const declared = def.argumentsSchema ?? [];
  const positional = (input.args ?? '').trim().split(/\s+/).filter(Boolean);
  const resolved = new Map<string, string>();
  declared.forEach((arg, idx) => {
    // A cleared field falls back to the declared default rather than sending an empty value.
    const filled = values[arg.name];
    const value = (filled?.trim() ? filled : undefined) ?? positional[idx] ?? arg.default;
    if (value !== undefined) resolved.set(arg.name, value);
  });
  const allArgs =
    input.args?.trim() ??
    declared
      .map((a) => resolved.get(a.name))
      .filter(Boolean)
      .join(' ');
  // One pass over the original template: exact names only (`$file` never eats `$file-name`),
  // values inserted literally (no `$&` patterns) and never re-scanned for placeholders.
  return template.replace(
    /\$ARGUMENTS\b|\{\{\s*([A-Za-z][\w-]*)\s*\}\}|\$([A-Za-z][\w-]*)/g,
    (match: string, braced: string | undefined, dollar: string | undefined) => {
      if (match === '$ARGUMENTS') return allArgs;
      const value = resolved.get((braced ?? dollar) as string);
      return value ?? match;
    },
  );
}

/** Declared arguments the user has not filled (required and without default). */
export function missingRequiredArguments(
  def: Pick<SlashCommandDef, 'argumentsSchema'>,
  values: Readonly<Record<string, string>>,
): readonly string[] {
  return (def.argumentsSchema ?? [])
    .filter((a) => a.required && !values[a.name]?.trim() && !a.default?.trim())
    .map((a) => a.name);
}

// ---------------------------------------------------------------------------------------------
// User turn envelope
// ---------------------------------------------------------------------------------------------

/** A pill reference as the UI knows it (content optional; the engine expands bare refs). */
export interface EnvelopePillInput {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  readonly ref: string;
  readonly label?: string;
  readonly tokenCount?: number;
  readonly content?: string;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function unescapeAttr(value: string): string {
  return value
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

/** Neutralizes envelope closing tags inside attached content so it cannot break out. */
function fenceContent(content: string): string {
  return content.replace(
    /<\/(attached_context|active_skill|delegation_target|context)>/gi,
    '<\\/$1>',
  );
}

const ENVELOPE_TAG: Record<UserTurnEnvelopeSlot, string> = {
  delegation_target: 'delegation_target',
  active_skill: 'active_skill',
  attached_context: 'attached_context',
};

function renderPill(pill: EnvelopePillInput): string {
  const attrs = [
    `ref="${escapeAttr(pill.ref)}"`,
    `kind="${pill.kind}"`,
    ...(pill.label ? [`label="${escapeAttr(pill.label)}"`] : []),
    ...(pill.tokenCount !== undefined ? [`tokens="${pill.tokenCount}"`] : []),
  ].join(' ');
  return pill.content === undefined
    ? `<context ${attrs}/>`
    : `<context ${attrs}>\n${fenceContent(pill.content)}\n</context>`;
}

/**
 * Serializes pills into the user turn: `<delegation_target>`, `<active_skill>` and
 * `<attached_context>` blocks (in that order) followed by the prompt. Never a system message.
 * Pills are deduplicated by `ref`; `/` command pills are ignored.
 */
export function serializeUserTurnEnvelope(input: {
  readonly prompt: string;
  readonly pills: readonly EnvelopePillInput[];
  readonly terminalRuns?: readonly UserTerminalRunEnvelopeInput[];
}): string {
  const bySlot = new Map<UserTurnEnvelopeSlot, EnvelopePillInput[]>();
  const seen = new Set<string>();
  for (const pill of input.pills) {
    const slot = envelopeSlotForPrefix(pill.prefix);
    if (!slot || seen.has(pill.ref)) continue;
    seen.add(pill.ref);
    const list = bySlot.get(slot) ?? [];
    list.push(pill);
    bySlot.set(slot, list);
  }
  const blocks: string[] = [];
  for (const slot of ['delegation_target', 'active_skill', 'attached_context'] as const) {
    const pills = bySlot.get(slot);
    if (!pills?.length) continue;
    const tag = ENVELOPE_TAG[slot];
    blocks.push(`<${tag}>\n${pills.map(renderPill).join('\n')}\n</${tag}>`);
  }
  if (input.terminalRuns && input.terminalRuns.length > 0) {
    for (const run of input.terminalRuns) {
      blocks.push(serializeUserTerminalRunBlock(run));
    }
  }
  if (blocks.length === 0) {
    // A plain prompt that itself starts like an envelope (a pasted example) gets an empty
    // envelope ahead of it, so it is read back as the user's text, never as attachments.
    return parseUserTurnEnvelope(input.prompt).prompt === input.prompt
      ? input.prompt
      : `${EMPTY_ENVELOPE}\n\n${input.prompt}`;
  }
  return `${blocks.join('\n')}\n\n${input.prompt}`;
}

/** An envelope with no attachments: marks the text after it as all prompt. */
const EMPTY_ENVELOPE = '<attached_context>\n</attached_context>';

const TRIMMED_MARKER = '\n[… trimmed to fit the prompt limit]';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function utf8Bytes(text: string): number {
  return utf8Encoder.encode(text).length;
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes on a character boundary. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = utf8Encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  // Back off continuation bytes (10xxxxxx) so the cut never splits a character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return utf8Decoder.decode(bytes.subarray(0, end));
}

/**
 * Trims attachment content, largest entry first, until the serialized envelope fits `maxBytes`.
 * Entries that cannot keep any content become bare refs; the prompt itself is never cut. Used by
 * the client before sending and by the engine after expanding.
 */
export function fitEnvelopeToBytes(
  prompt: string,
  inputs: readonly EnvelopePillInput[],
  maxBytes: number,
  countTokens?: (text: string) => number,
  terminalRuns?: readonly UserTerminalRunEnvelopeInput[],
): EnvelopePillInput[] {
  const out = [...inputs];
  const size = (): number =>
    utf8Bytes(serializeUserTurnEnvelope({ prompt, pills: out, terminalRuns }));
  for (let guard = 0; guard < out.length * 2 + 2; guard += 1) {
    const overflow = size() - maxBytes;
    if (overflow <= 0) break;
    let largest = -1;
    for (let i = 0; i < out.length; i += 1) {
      const c = out[i]?.content;
      if (c !== undefined && (largest < 0 || c.length > (out[largest]?.content?.length ?? 0))) {
        largest = i;
      }
    }
    const entry = largest >= 0 ? out[largest] : undefined;
    if (!entry || entry.content === undefined) break;
    const keep = utf8Bytes(entry.content) - overflow - utf8Bytes(TRIMMED_MARKER) - 16;
    if (keep <= 0) {
      const { content: _content, tokenCount: _tokens, ...bare } = entry;
      out[largest] = bare;
      continue;
    }
    const content = `${truncateUtf8(entry.content, keep)}${TRIMMED_MARKER}`;
    out[largest] = {
      ...entry,
      content,
      ...(countTokens ? { tokenCount: countTokens(content) } : {}),
    };
  }
  // No content left to trim but still over budget (the prompt alone is near the limit): shed
  // envelope metadata, then whole refs from the end. The prompt itself is never cut, so whenever
  // the unexpanded turn fit, the fitted one does too.
  if (size() > maxBytes) {
    for (let i = 0; i < out.length; i += 1) {
      const { tokenCount: _tokens, ...rest } = out[i] as EnvelopePillInput;
      out[i] = rest;
    }
  }
  if (size() > maxBytes) {
    for (let i = 0; i < out.length; i += 1) {
      const { label: _label, ...rest } = out[i] as EnvelopePillInput;
      out[i] = rest;
    }
  }
  while (out.length > 0 && size() > maxBytes) out.pop();
  return out;
}

/** A `<context>` entry parsed back out of an envelope. */
export interface ParsedEnvelopeRef {
  readonly slot: UserTurnEnvelopeSlot;
  readonly ref: string;
  readonly kind: string;
  readonly label?: string;
  /** Present when the entry already carries content; absent for bare refs awaiting expansion. */
  readonly content?: string;
}

const ENVELOPE_SLOTS = ['attached_context', 'active_skill', 'delegation_target'] as const;

function isAttrNameChar(code: number): boolean {
  return (code >= 97 && code <= 122) || code === 95;
}

/** `name="value"` attributes, scanned linearly (no backtracking regex over client text). */
function parseEnvelopeAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  for (;;) {
    const eq = source.indexOf('="', i);
    if (eq < 0) break;
    let nameStart = eq;
    while (nameStart > i && isAttrNameChar(source.charCodeAt(nameStart - 1))) nameStart -= 1;
    const close = source.indexOf('"', eq + 2);
    if (close < 0) break;
    if (nameStart < eq)
      attrs[source.slice(nameStart, eq)] = unescapeAttr(source.slice(eq + 2, close));
    i = close + 1;
  }
  return attrs;
}

/** `<context …/>` and `<context …>\n…\n</context>` entries of one block body, in order. */
function parseEnvelopeEntries(
  body: string,
): Array<{ readonly attrs: Record<string, string>; readonly content?: string }> {
  const out: Array<{ attrs: Record<string, string>; content?: string }> = [];
  const OPEN = '<context ';
  const CLOSE = '\n</context>';
  let i = 0;
  for (;;) {
    const open = body.indexOf(OPEN, i);
    if (open < 0) break;
    const gt = body.indexOf('>', open + OPEN.length);
    if (gt < 0) break;
    const head = body.slice(open + OPEN.length, gt);
    if (head.endsWith('/')) {
      out.push({ attrs: parseEnvelopeAttrs(head.slice(0, -1)) });
      i = gt + 1;
      continue;
    }
    const close = body[gt + 1] === '\n' ? body.indexOf(CLOSE, gt + 2) : -1;
    if (close < 0) {
      i = open + 1;
      continue;
    }
    out.push({ attrs: parseEnvelopeAttrs(head), content: body.slice(gt + 2, close) });
    i = close + CLOSE.length;
  }
  return out;
}

/** A `<user_terminal_run>` block parsed back out of an envelope. */
export interface ParsedEnvelopeTerminalRun {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly artifactId?: string;
}

/**
 * Maps parsed `<user_terminal_run>` blocks back to serializer input, so an envelope rewrite
 * (mention expansion, sanitizing) keeps the shell results and their artifact ids.
 */
export function terminalRunsToEnvelopeInputs(
  runs: readonly ParsedEnvelopeTerminalRun[] | undefined,
): UserTerminalRunEnvelopeInput[] {
  return (runs ?? []).map((run) => ({
    command: run.command,
    cwd: run.cwd,
    exitCode: run.exitCode,
    output: run.output,
    ...(run.artifactId ? { spilledArtifactId: run.artifactId } : {}),
  }));
}

/** Parses envelope blocks at the head of a user turn back into refs plus the bare prompt. */
export function parseUserTurnEnvelope(text: string): {
  readonly refs: readonly ParsedEnvelopeRef[];
  readonly prompt: string;
  readonly terminalRuns?: readonly ParsedEnvelopeTerminalRun[];
} {
  const refs: ParsedEnvelopeRef[] = [];
  const terminalRuns: ParsedEnvelopeTerminalRun[] = [];
  let lastEnd = 0;
  let consumed = false;
  // Envelope blocks are contiguous at the head of the turn, joined by exactly one newline; the
  // blank line `serializeUserTurnEnvelope` writes before the prompt ends the envelope, so a
  // literal `<attached_context>` example at the start of the prompt stays prompt text. Parsed
  // with `indexOf` scans: the text is client-controlled (no polynomial regex backtracking).
  for (let first = true; ; first = false) {
    let start = lastEnd;
    if (first) {
      while (start < text.length && /\s/.test(text.charAt(start))) start += 1;
    } else {
      if (text.charAt(lastEnd) !== '\n') break;
      start = lastEnd + 1;
    }
    if (text.startsWith('<user_terminal_run ', start)) {
      const gt = text.indexOf('>', start + '<user_terminal_run '.length);
      if (gt < 0) break;
      const head = text.slice(start + '<user_terminal_run '.length, gt);
      const attrs = parseEnvelopeAttrs(head);
      if (!attrs.command || !attrs.cwd) break;
      const closeTag = '</user_terminal_run>';
      const close = text.indexOf(closeTag, gt + 1);
      if (close < 0) break;
      const rawBody = text.slice(gt + 1, close);
      const output =
        rawBody.startsWith('\n') && rawBody.endsWith('\n') ? rawBody.slice(1, -1) : rawBody;
      const parsedExit =
        attrs.exit_code === undefined || attrs.exit_code === 'null'
          ? null
          : Number.parseInt(attrs.exit_code, 10);
      terminalRuns.push({
        command: attrs.command,
        cwd: attrs.cwd,
        exitCode: parsedExit !== null && Number.isFinite(parsedExit) ? parsedExit : null,
        output,
        ...(attrs.artifact_id ? { artifactId: attrs.artifact_id } : {}),
      });
      lastEnd = close + closeTag.length;
      consumed = true;
      continue;
    }
    const slot = ENVELOPE_SLOTS.find((s) => text.startsWith(`<${s}>\n`, start));
    if (!slot) break;
    const bodyStart = start + slot.length + 3;
    const closeTag = `\n</${slot}>`;
    // An empty block (`<slot>\n</slot>`) closes on the opening line's own newline.
    const close = text.indexOf(closeTag, bodyStart - 1);
    if (close < 0) break;
    const body = close < bodyStart ? '' : text.slice(bodyStart, close);
    const blockRefs: ParsedEnvelopeRef[] = [];
    for (const entry of parseEnvelopeEntries(body)) {
      const { attrs } = entry;
      if (!attrs.ref || !attrs.kind) continue;
      blockRefs.push({
        slot,
        ref: attrs.ref,
        kind: attrs.kind,
        ...(attrs.label ? { label: attrs.label } : {}),
        ...(entry.content !== undefined ? { content: entry.content } : {}),
      });
    }
    // A block with entries but no usable ref is literal text, not an envelope: stop there.
    if (body !== '' && blockRefs.length === 0) break;
    refs.push(...blockRefs);
    lastEnd = close + closeTag.length;
    consumed = true;
  }
  const prompt = consumed ? text.slice(lastEnd).replace(/^\n+/, '') : text;
  return terminalRuns.length > 0 ? { refs, prompt, terminalRuns } : { refs, prompt };
}
