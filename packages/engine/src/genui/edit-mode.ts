/**
 * @primitive Cache-safe GenUI editMode target resolver & dynamic turn-tail builder (engine service).
 * @invariants
 * - Never mutates the static system prompt prefix (`compileGenUiCatalogBundle` / `assembleStaticSystemPrefix`);
 *   all `editMode` instructions, target OpenUI Lang source, and on-demand `Mock*` schemas are emitted
 *   exclusively into the dynamic turn-level context tail (`uiAnswerDelta`).
 * - Primary target resolution: explicit `editTargetBlockId` or quoted `[Ref: ... (#blockId)]` header.
 * - Secondary target resolution: implicit targeting ONLY when the immediately preceding assistant turn
 *   contains an OpenUI block AND the user prompt clearly asks to modify/swap/restyle that shown UI/mock
 *   (never hijacking workspace file or code edit requests).
 * - Security & subagent guards: always returns `null` in subagents (`isSubagent: true`); scrubs any
 *   `SecretInput` arguments (all but title and env-var name), values passed into it, values under
 *   credential-like keys and known token shapes, structurally, before injecting OpenUI source.
 * @consumers `DurableChatService`, `packages/engine/test/`
 */
import { compileMockCatalogTail, detectMockIntent } from './mock-catalog';

export interface ResolvedOpenUiBlock {
  readonly blockId: string;
  readonly turnId: string;
  readonly source: string;
}

export interface ResolveEditTargetInput {
  readonly prompt: string;
  readonly explicitEditTargetBlockId?: string | null;
  readonly isSubagent?: boolean;
  readonly lookupBlockById: (blockId: string) => ResolvedOpenUiBlock | null;
  readonly lookupLatestPreviousTurnBlock: () => ResolvedOpenUiBlock | null;
}

export interface GenUiTurnEditPlan {
  readonly editTarget: ResolvedOpenUiBlock | null;
  readonly includeMockCatalog: boolean;
  readonly dynamicTail: string | null;
}

/**
 * Matches `[Ref: Chart — Revenue (#genui-turn1-1)]` headers emitted by `formatQuotedReferencesForPrompt`.
 * The title may itself contain brackets (`Revenue [FY26]`), so the header runs to the `(#id)]` that
 * ends its line rather than to the first `]`.
 */
const QUOTED_BLOCK_REF_RE = /\[Ref:[^\n]*?\(#([A-Za-z0-9_.:-]+)\)\](?=[ \t]*(?:\n|$))/gm;

/** Extracts all explicitly quoted GenUI `blockId` values from a prompt preamble. */
export function extractQuotedBlockIds(prompt: string): readonly string[] {
  const ids: string[] = [];
  QUOTED_BLOCK_REF_RE.lastIndex = 0;
  for (let m = QUOTED_BLOCK_REF_RE.exec(prompt); m !== null; m = QUOTED_BLOCK_REF_RE.exec(prompt)) {
    const id = m[1]?.trim();
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/** Patterns indicating the user is asking about workspace files, code, or tooling — never hijack. */
const WORKSPACE_OR_CODE_RE =
  /(?:\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|css|scss|html|md|rs|py|go|java|toml|yaml|yml|sql|sh)\b|(?:^|\s)(?:packages|src|src-tauri|scripts|docs|tests?)\/|```(?!openui)|(?:\b(?:refactor|compile|typecheck|unit\s+test|git\s+(?:diff|commit|push|branch)|pull\s+request|function|class|interface|endpoint|migration|file|repo|codebase)\b))/i;

const UI_EDIT_VERB = String.raw`\b(?:change|switch|convert|turn|swap|replace|update|edit|modify|restyle|style|make|add|remove|delete|rename|sort|hide|show|toggle|set)\b`;
const UI_EDIT_NOUN = String.raw`(?:chart|bar\s*chart|line\s*chart|donut|radar|table|column|row|form|field|tab|tabs|card|cards|widget|block|mock|mockup|preview|canvas|button|sidebar|nav|accent|color|colour|theme|density|title|label|header|legend|font|radius|tone|variant)`;
/**
 * The request must point at the UI already shown: a determiner ("the chart", "this table", "its
 * title", up to two words between) or a bare "it"/"this"/"that" object. "Add a table component to
 * the app" names a new thing and stays a normal request; the user can quote a block to be explicit.
 */
const IMPLICIT_UI_EDIT_RE = new RegExp(
  String.raw`${UI_EDIT_VERB}[\s\S]{0,80}?(?:\b(?:the|this|that|these|those|its|current|shown)\s+(?:[\w-]+\s+){0,2}${UI_EDIT_NOUN}s?\b|\b(?:it|this|that)\b(?:\s+(?:to|into|a|an|more|less|dark|light|compact|spacious|striped|bordered|blue|green|red|purple|amber)\b|\s*[.!?]?\s*$))`,
  'i',
);

/**
 * Returns true only when `prompt` clearly asks to modify, swap, or restyle a shown UI block/mock
 * and does NOT reference workspace files, source paths, or code changes.
 */
export function isImplicitUiEditPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 600) return false;
  if (WORKSPACE_OR_CODE_RE.test(trimmed)) return false;
  return IMPLICIT_UI_EDIT_RE.test(trimmed);
}

const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g;
/** Any value under a credential-like key, `key: "…"` or `key = "…"`, whatever its length or shape. */
const SECRET_KEY_NAME = String.raw`[\w$]*(?:api[_-]?key|secret|token|passw(?:or)?d|passphrase|private[_-]?key|credential|authorization|bearer|ephemeralValue)[\w$]*`;
const SECRET_KV_RE = new RegExp(
  String.raw`((?:^|[\s{,(])${SECRET_KEY_NAME}\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`,
  'gim',
);
/** A `SecretInput` env-var argument: an uppercase name, never a value. */
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const REDACTED_LITERAL = '"[REDACTED]"';

interface StringLiteral {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

/** Index just past the string literal opening at `start`, honouring backslash escapes. */
function stringLiteralEnd(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length && source[i] !== quote) {
    i += source[i] === '\\' ? 2 : 1;
  }
  return Math.min(i + 1, source.length);
}

/**
 * Finds every `SecretInput(…)` call and returns its top-level string arguments (by position) and
 * the bare identifiers passed into it, scanning past nested brackets and string literals.
 */
function scanSecretInputCalls(source: string): {
  readonly literals: ReadonlyArray<StringLiteral & { readonly argIndex: number }>;
  readonly identifiers: ReadonlySet<string>;
} {
  const literals: Array<StringLiteral & { argIndex: number }> = [];
  const identifiers = new Set<string>();
  const callRe = /\bSecretInput\s*\(/g;
  for (let m = callRe.exec(source); m !== null; m = callRe.exec(source)) {
    let depth = 1;
    let argIndex = 0;
    let i = m.index + m[0].length;
    while (i < source.length && depth > 0) {
      const ch = source[i] ?? '';
      if (ch === '"' || ch === "'") {
        const end = stringLiteralEnd(source, i);
        literals.push({ start: i, end, value: source.slice(i + 1, end - 1), argIndex });
        i = end;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      else if (ch === ',' && depth === 1) argIndex += 1;
      else if (/[A-Za-z_$]/.test(ch)) {
        const ident = /^[A-Za-z_$][\w$]*/.exec(source.slice(i))?.[0] ?? ch;
        if (!['true', 'false', 'null'].includes(ident)) identifiers.add(ident);
        i += ident.length;
        continue;
      }
      i += 1;
    }
    callRe.lastIndex = i;
  }
  return { literals, identifiers };
}

interface OpenUiStatementRange {
  /** Offset where the statement's text begins (just after the previous statement's newline). */
  readonly start: number;
  /** Assigned identifier (`name = …`), or `null` for a line that is not an assignment. */
  readonly name: string | null;
  /** Offset just after `=` (or the statement start when `name` is `null`). */
  readonly valueStart: number;
  /** Offset of the newline that ends the statement, or the source length. */
  readonly end: number;
  /** False when the source ends inside a string or an open bracket. */
  readonly complete: boolean;
}

/** Every top-level OpenUI statement is an assignment `name = …` (`==` is a comparison). */
const STATEMENT_START_RE = /^[ \t]*[A-Za-z_$][\w$]*[ \t]*=(?!=)/;
/** A line ending in one of these continues on the next line (`k = $on ?`, `a +`, `x,`). */
const CONTINUES_RE = /[=?:+\-*/%&|<>!,.]\s*$/;

/** `line` without a trailing `// …` comment (a `//` inside a string is kept). */
function withoutLineComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

/**
 * Whether the newline at `nl` ends the statement that began at `start`: only when the next line
 * opens a new assignment and this one does not end mid-expression. Anything else (a ternary's
 * `? …` / `: …` branch on its own line, a blank line) is still the same statement, so a value can
 * never be split away from the identifier it is assigned to.
 */
function startsNewStatement(source: string, start: number, nl: number): boolean {
  const lineStart = source.lastIndexOf('\n', nl - 1) + 1;
  const ownLine = withoutLineComment(source.slice(Math.max(start, lineStart), nl));
  if (CONTINUES_RE.test(ownLine)) return false;
  const nextEnd = source.indexOf('\n', nl + 1);
  const next = source.slice(nl + 1, nextEnd === -1 ? source.length : nextEnd);
  return next.trim() === '' ? false : STATEMENT_START_RE.test(next);
}

/**
 * Splits OpenUI Lang source into top-level statements. A newline ends a statement only outside
 * strings and brackets and before a new assignment, so a multi-line `name = Component(\n  …\n)`
 * or a ternary whose branches sit on their own lines is one range.
 */
function splitOpenUiStatements(source: string): readonly OpenUiStatementRange[] {
  const out: OpenUiStatementRange[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  const push = (end: number, complete: boolean) => {
    const text = source.slice(start, end);
    const m = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=)/.exec(text);
    if (text.trim())
      out.push({
        start,
        name: m?.[1] ?? null,
        valueStart: m ? start + m[0].length : start,
        end,
        complete,
      });
    start = end + 1;
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      // Line comment: skip to its newline, which is then handled as usual.
      const nl = source.indexOf('\n', i);
      i = (nl === -1 ? source.length : nl) - 1;
    } else if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? source.length : close + 1;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '\n' && depth === 0 && startsNewStatement(source, start, i)) push(i, true);
  }
  if (start < source.length) push(source.length, quote === null && depth === 0);
  return out;
}

/**
 * Removes `// …` and `/* … *\/` comments outside strings. Newlines are kept, so statement and line
 * structure is unchanged; an unterminated block comment drops the rest of the source.
 */
export function stripOpenUiComments(source: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1];
        i += 1;
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) break;
      i = nl - 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      const body = source.slice(i, close === -1 ? source.length : close + 2);
      out += body.replace(/[^\n]/g, '');
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    out += ch;
  }
  return out;
}

/**
 * Structurally redacts the OpenUI Lang source of a block before it is sent back to a harness as
 * `editMode` context. Pattern matching alone cannot know every credential shape, so:
 * - every string argument of a `SecretInput(…)` call is replaced, except its title (argument 0)
 *   and an env-var name (argument 1, uppercase identifier only);
 * - a statement whose value is passed into `SecretInput` (`key = "…"` then `SecretInput(…, key)`)
 *   has its string literals replaced;
 * - any value under a credential-like key (`apiKey: "…"`, `token = "…"`) is replaced;
 * - known token shapes (`sk-…`, `ghp_…`, `AKIA…`, `Bearer …`) are replaced anywhere.
 * Comments are removed first. The harness is told not to re-emit redacted statements;
 * `mergeStatements` keeps their stored source (comments included).
 */
export function sanitizeOpenUiSourceForEditContext(rawSource: string): string {
  // Comments carry no meaning for the edit (the parser drops them) but can hide syntax from the
  // scanners below (`SecretInput("API", // )`) or hold a secret themselves, so none are sent.
  const source = stripOpenUiComments(rawSource);
  const { literals, identifiers } = scanSecretInputCalls(source);
  let cleaned = source;
  // Replace back to front so earlier offsets stay valid.
  for (const lit of [...literals].reverse()) {
    const keep = lit.argIndex === 0 || (lit.argIndex === 1 && ENV_VAR_NAME_RE.test(lit.value));
    if (!keep)
      cleaned = `${cleaned.slice(0, lit.start)}${REDACTED_LITERAL}${cleaned.slice(lit.end)}`;
  }
  if (identifiers.size > 0) {
    // Whole statements, by bracket, string and comment boundaries: an assignment may span lines.
    const statements = splitOpenUiStatements(cleaned);
    const spans: { from: number; to: number; withhold: boolean }[] = [];
    for (const stmt of statements) {
      if (stmt.name !== null && identifiers.has(stmt.name))
        spans.push({ from: stmt.valueStart, to: stmt.end, withhold: !stmt.complete });
    }
    // Fail closed: an assignment to a secret identifier that the splitter did not see as a
    // statement start (it was joined onto an earlier line) is redacted to the end of that range.
    const lineRe = /^[ \t]*([A-Za-z_$][\w$]*)[ \t]*=(?!=)/gm;
    for (let m = lineRe.exec(cleaned); m !== null; m = lineRe.exec(cleaned)) {
      if (!m[1] || !identifiers.has(m[1])) continue;
      const lineAt = m.index;
      const at = m.index + m[0].length;
      const owner = statements.find((st) => st.start <= lineAt && lineAt < st.end);
      if (owner && owner.name === m[1] && owner.valueStart === at) continue;
      spans.push({
        from: at,
        to: owner?.end ?? cleaned.length,
        withhold: !(owner?.complete ?? false),
      });
    }
    // Overlapping spans merge, so offsets stay valid when applied back to front.
    spans.sort((a, b) => a.from - b.from);
    const merged: typeof spans = [];
    for (const span of spans) {
      const last = merged.at(-1);
      if (last && span.from <= last.to) {
        last.to = Math.max(last.to, span.to);
        last.withhold ||= span.withhold;
      } else merged.push({ ...span });
    }
    for (const span of merged.reverse()) {
      const value = cleaned.slice(span.from, span.to);
      const redacted = span.withhold
        ? ` ${REDACTED_LITERAL}` // Cannot be parsed reliably: withhold the whole value.
        : value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, REDACTED_LITERAL);
      cleaned = `${cleaned.slice(0, span.from)}${redacted}${cleaned.slice(span.to)}`;
    }
  }
  cleaned = cleaned.replace(SECRET_KV_RE, `$1${REDACTED_LITERAL}`);
  return cleaned.replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]');
}

const TIMELINE_STYLE_HINTS =
  'Optional timeline styling props (scoped inside `.genui-block-content`, never affecting app chrome): `accent` (#hex/rgb/hsl), `tone` (neutral|accent|info|success|warning|error), `variant` (default|subtle|elevated|outline), `density` (compact|comfortable|spacious), `striped` (boolean), `bordered` (boolean).';

/**
 * Resolves the target OpenUI block (if any), whether to expose the on-demand `Mock*` catalog,
 * and builds the dynamic turn-level tail string (or `null`) without touching the static prompt prefix.
 */
export function buildGenUiTurnEditPlan(input: ResolveEditTargetInput): GenUiTurnEditPlan {
  if (input.isSubagent) {
    return { editTarget: null, includeMockCatalog: false, dynamicTail: null };
  }

  let editTarget: ResolvedOpenUiBlock | null = null;

  // Primary path: explicit editTargetBlockId or quoted `[Ref: ... (#blockId)]` in prompt.
  const explicitId =
    input.explicitEditTargetBlockId?.trim() || extractQuotedBlockIds(input.prompt)[0];
  if (explicitId) {
    editTarget = input.lookupBlockById(explicitId);
  } else if (isImplicitUiEditPrompt(input.prompt)) {
    // Secondary path: immediately preceding assistant turn's OpenUI block.
    editTarget = input.lookupLatestPreviousTurnBlock();
  }

  const includeMockCatalog = detectMockIntent(input.prompt, editTarget?.source ?? null);
  const sections: string[] = [];

  if (editTarget) {
    const safeSource = sanitizeOpenUiSourceForEditContext(editTarget.source);
    sections.push(
      [
        `<genui_edit_mode target_block_id="${editTarget.blockId}">`,
        'You are editing an existing OpenUI block in-place via `mergeStatements`.',
        'Emit ONLY the added or modified OpenUI Lang statements inside a single ```openui fence (assign `id = null` to remove a statement). Keep unchanged statement IDs and `root` valid so existing live state (`$variables`, active tabs, inputs) is preserved.',
        'Values shown as "[REDACTED]" or [REDACTED_SECRET] are withheld for security: never re-emit a statement that contains one (omitted statements keep their stored source), and never write a redacted marker into your output.',
        TIMELINE_STYLE_HINTS,
        'Current OpenUI Lang source:',
        '```openui',
        safeSource,
        '```',
        '</genui_edit_mode>',
      ].join('\n'),
    );
  }

  if (includeMockCatalog) {
    sections.push(compileMockCatalogTail());
  }

  return {
    editTarget,
    includeMockCatalog,
    dynamicTail: sections.length > 0 ? sections.join('\n\n') : null,
  };
}
