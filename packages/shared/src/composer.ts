import { z } from 'zod';
import { COMPOSER_TRIGGER_PREFIXES, type ComposerTriggerPrefix } from './composer-grammar';
import { type ComposerMentionKind, composerMentionKindSchema } from './composer-refs';
import { type QueuedFollowUpItem, queuedFollowUpItemSchema } from './extensions';
import { serializeUserTerminalRunBlock, type UserTerminalRunEnvelopeInput } from './shell';

export * from './composer-grammar';
export * from './composer-refs';
export * from './composer-template';

export const composerTriggerPrefixSchema = z.enum(COMPOSER_TRIGGER_PREFIXES);

/** Envelope block a resolved pill serializes into (user turn only). */
export const userTurnEnvelopeSlotSchema = z.enum([
  'attached_context',
  'active_skill',
  'delegation_target',
]);
export type UserTurnEnvelopeSlot = z.infer<typeof userTurnEnvelopeSlotSchema>;

/** The envelope slot a chip goes to by its kind. Commands and snippets become text, never chips. */
export function envelopeSlotForKind(kind: ComposerMentionKind): UserTurnEnvelopeSlot | null {
  switch (kind) {
    case 'agent':
    case 'harness':
      return 'delegation_target';
    case 'skill':
    case 'rule':
      return 'active_skill';
    case 'command':
    case 'workflow':
    case 'spawn':
    case 'snippet':
      return null;
    default:
      return 'attached_context';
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
  /** Raw token, e.g. `@file:src/a.ts`, `@agent:explore`, `$tdd`; older chats hold `!file:…`. */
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

/** One declared `/command` argument (a field of the arguments bar). */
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
  /** Prompt template (`parseTemplate`); `{{arguments}}` = all args, `{{name}}` = one declared argument. */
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
    const slot = envelopeSlotForKind(pill.kind);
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
