import type { SlashCommandDef } from './composer';
import {
  type ComposerTriggerMatch,
  codeRanges,
  composerTriggerPrefixOf,
  escapesTrigger,
  hasTriggerBoundary,
  rangeCursor,
  scanComposerTriggers,
  type TextRange,
} from './composer-grammar';

/**
 * One piece of an authored `.md` template, in order. `raw` is what the file says.
 * `mention` and `skill` keep their token in the text and also attach what it names.
 */
export type TemplateNode =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'variable'; readonly name: string; readonly raw: string }
  | { readonly type: 'shell'; readonly command: string; readonly raw: string }
  | { readonly type: 'mention' | 'skill' | 'snippet'; readonly token: ComposerTriggerMatch };

const VARIABLE_SOURCE = '\\{\\{\\s*([A-Za-z0-9][\\w.-]*)\\s*\\}\\}';
/** The placeholders of command files written before `{{…}}`: `$ARGUMENTS`, and `$name` for a declared argument. */
const DOLLAR_RE = /\$([A-Za-z][\w-]*)/y;

/** `{{variable}}` ranges outside code that no `\` turns off, in order. */
export function templateTabStops(
  text: string,
): ReadonlyArray<{ readonly name: string; readonly start: number; readonly end: number }> {
  const inCode = rangeCursor(codeRanges(text));
  const out: Array<{ name: string; start: number; end: number }> = [];
  for (const m of text.matchAll(new RegExp(VARIABLE_SOURCE, 'g'))) {
    if (inCode(m.index) || text.charAt(m.index - 1) === '\\') continue;
    out.push({ name: m[1] as string, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Distinct `{{variable}}` names in a snippet / command template, in first-seen order. */
export function listTemplateVariables(template: string): readonly string[] {
  return [...new Set(templateTabStops(template).map((stop) => stop.name))];
}

/** Whether a template takes what is typed after the command's name. */
export function templateTakesArguments(template: string): boolean {
  return (
    template.includes('$ARGUMENTS') ||
    listTemplateVariables(template).some((name) => name === 'arguments' || /^\d+$/.test(name))
  );
}

const legacyName = (name: string, declared: ReadonlySet<string>): string | null =>
  name === 'ARGUMENTS' ? 'arguments' : declared.has(name) ? name : null;

/**
 * Rewrites the older `$ARGUMENTS` and `$name` placeholders of a command file to `{{arguments}}` and `{{name}}`,
 * the form Settings shows and saves. Inside code spans they stay, because `{{…}}` is never filled there and
 * {@link parseTemplate} still fills the old ones.
 */
export function normalizeCommandTemplate(
  template: string,
  declaredNames: readonly string[],
): string {
  const declared = new Set(declaredNames);
  const inCode = rangeCursor(codeRanges(template));
  return template.replace(/\$([A-Za-z][\w-]*)/g, (match, name: string, at: number) => {
    const variable = legacyName(name, declared);
    const escaped = template.charAt(at - 1) === '\\';
    return variable === null || escaped || inCode(at) ? match : `{{${variable}}}`;
  });
}

/** The inline code span right after a `!` at `index`, when it makes a shell command: `` !`git status` ``. */
function shellSpanAt(
  text: string,
  ranges: readonly TextRange[],
  boundary: number,
  index: number,
): TextRange | null {
  if (composerTriggerPrefixOf(text.charAt(index)) !== '!') return null;
  if (!hasTriggerBoundary(text, boundary, '@')) return null;
  const span = ranges.find(([start]) => start === index + 1);
  if (!span) return null;
  const [start, end] = span;
  // One closed pair of single backticks; a longer run at the end of the line closes nothing.
  const closed = text[end - 1] === '`' && text[end - 2] !== '`';
  return end - start > 2 && text[start + 1] !== '`' && closed ? span : null;
}

/** Whether the line around `index` is a Markdown heading, where `#name` is not a snippet. */
function inHeading(text: string, index: number): boolean {
  return /^ {0,3}#{1,6}[ \t]/.test(text.slice(text.lastIndexOf('\n', index - 1) + 1, index));
}

/**
 * @primitive parseTemplate
 * @invariants
 * - One pass over the original file text. Values, command output and snippet bodies are put in afterwards and are
 *   never read as template text, so none of them can bring in a placeholder, a command or an attachment.
 * - Code spans are literal, apart from the `` !`cmd` `` span itself and an older `$ARGUMENTS` / `$name`. The text
 *   of a `` !`cmd` `` span is never filled in, so typed arguments cannot become shell code.
 * - A `\` before an active token makes it text and is dropped; every other backslash stays.
 * - Never used for `AGENTS.md`, which goes out exactly as written.
 * @consumers `renderCommandTemplate` (engine), `packages/shared/test/composer-template.test.ts`
 */
export function parseTemplate(
  template: string,
  declaredNames: readonly string[] = [],
): readonly TemplateNode[] {
  const declared = new Set(declaredNames);
  const ranges = codeRanges(template);
  const inCode = rangeCursor(ranges);
  const tokens = new Map(scanComposerTriggers(template).map((token) => [token.start, token]));
  const variableRe = new RegExp(VARIABLE_SOURCE, 'y');
  const nodes: TemplateNode[] = [];
  let text = '';
  const push = (node: TemplateNode): void => {
    if (text) nodes.push({ type: 'text', text });
    text = '';
    nodes.push(node);
  };
  let i = 0;
  while (i < template.length) {
    const ch = template.charAt(i);
    if (ch === '$' && template.charAt(i - 1) !== '\\') {
      DOLLAR_RE.lastIndex = i;
      const match = DOLLAR_RE.exec(template);
      const name = match && legacyName(match[1] as string, declared);
      if (match && name) {
        push({ type: 'variable', name, raw: match[0] });
        i += match[0].length;
        continue;
      }
    }
    if (inCode(i)) {
      text += ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      let end = i;
      while (template.charAt(end) === '\\') end += 1;
      const from = i;
      const escaped = escapesTrigger(
        template,
        from,
        end,
        (at) => shellSpanAt(template, ranges, from, at) !== null,
      );
      text += template.slice(escaped ? from + 1 : from, end);
      i = end;
      if (template.startsWith('{{', end)) {
        text += '{{';
        i += 2;
      } else if (escaped) {
        text += template.charAt(end);
        i += 1;
      }
      continue;
    }
    if (ch === '{') {
      variableRe.lastIndex = i;
      const match = variableRe.exec(template);
      if (match) {
        push({ type: 'variable', name: match[1] as string, raw: match[0] });
        i += match[0].length;
        continue;
      }
    }
    const span = shellSpanAt(template, ranges, i, i);
    if (span) {
      const command = template.slice(span[0] + 1, span[1] - 1).trim();
      const raw = template.slice(i, span[1]);
      if (command) push({ type: 'shell', command, raw });
      else text += raw;
      i = span[1];
      continue;
    }
    const token = tokens.get(i);
    if (token && token.prefix !== '/' && !(token.prefix === '#' && inHeading(template, i))) {
      const type = token.prefix === '@' ? 'mention' : token.prefix === '$' ? 'skill' : 'snippet';
      push({ type, token });
      i = token.end;
      continue;
    }
    text += ch;
    i += 1;
  }
  if (text) nodes.push({ type: 'text', text });
  return nodes;
}

/** What a command was called with: the text after its name, and the fields of the arguments bar. */
export interface CommandInput {
  readonly args?: string;
  readonly values?: Readonly<Record<string, string>>;
}

/** A field's value; a declared `constructor` is not the one every object has. */
const fieldOf = (
  values: Readonly<Record<string, string>> | undefined,
  name: string,
): string | undefined => (values && Object.hasOwn(values, name) ? values[name] : undefined);

/**
 * Looks up a command's `{{…}}` values: `arguments` is all the text, `1`, `2`, … its words, and a declared argument
 * its field, its word or its default. `undefined` leaves the placeholder as it is.
 */
export function commandValues(
  def: Pick<SlashCommandDef, 'argumentsSchema'>,
  input: CommandInput,
): (name: string) => string | undefined {
  const declared = def.argumentsSchema ?? [];
  const words = (input.args ?? '').trim().split(/\s+/).filter(Boolean);
  const resolved = new Map<string, string>();
  declared.forEach((arg, idx) => {
    // A cleared field falls back to the declared default rather than sending an empty value.
    const filled = fieldOf(input.values, arg.name);
    const value = (filled?.trim() ? filled : undefined) ?? words[idx] ?? arg.default;
    if (value !== undefined) resolved.set(arg.name, value);
  });
  const all =
    input.args?.trim() ??
    declared
      .map((arg) => resolved.get(arg.name))
      .filter(Boolean)
      .join(' ');
  return (name) =>
    resolved.get(name) ??
    (name === 'arguments' ? all : /^\d+$/.test(name) ? (words[Number(name) - 1] ?? '') : undefined);
}

/** Declared arguments the user has not filled (required and without default). */
export function missingRequiredArguments(
  def: Pick<SlashCommandDef, 'argumentsSchema'>,
  values: Readonly<Record<string, string>>,
): readonly string[] {
  return (def.argumentsSchema ?? [])
    .filter((a) => a.required && !fieldOf(values, a.name)?.trim() && !a.default?.trim())
    .map((a) => a.name);
}
