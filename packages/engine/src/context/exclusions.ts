import type { ContextExclusionState, ContextRecallPolicy } from '@usagii/shared';
import { parseUserTurnEnvelope } from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';

/** One live row of `context_exclusions`. */
export interface ContextExclusion {
  readonly id: string;
  readonly threadId: string;
  readonly eventId: string;
  readonly partKey: string;
  readonly state: ContextExclusionState;
  readonly recallPolicy: ContextRecallPolicy;
  readonly unpinned: boolean;
  readonly tokenSavedEst: number;
  readonly reason: string | null;
  readonly createdAt: number;
}

/** The line that stands in for a pruned item; `seq` is the number `recall_thread_history` takes (omitted when recall is blocked). */
export function pruneStub(
  tokens: number,
  seq: string | number,
  recallPolicy?: ContextRecallPolicy,
): string {
  if (recallPolicy === 'block_recall') {
    return `[Pruned by user — ~${tokens} tokens omitted]`;
  }
  return `[Pruned by user — ~${tokens} tokens omitted | event_id=${seq}]`;
}

/** Events that together are one item, such as every streamed piece of a reply. */
export function itemKeyOf(row: {
  readonly kind: string;
  readonly turnId: string | null;
  readonly payload: Record<string, unknown>;
}): string | null {
  if (!row.turnId) return null;
  switch (row.kind) {
    case 'turn.started':
      return `${row.turnId}:prompt`;
    case 'turn.steer': {
      const { itemId, prompt } = row.payload;
      return `${row.turnId}:steer:${typeof itemId === 'string' ? itemId : typeof prompt === 'string' ? prompt : ''}`;
    }
    case 'text.range':
      return `${row.turnId}:reply`;
    case 'thought.range':
      return `${row.turnId}:thinking`;
    case 'plan.update':
      return `${row.turnId}:plan`;
    case 'tool.call':
    case 'tool.update':
      return typeof row.payload.toolCallId === 'string'
        ? `${row.turnId}:tool:${row.payload.toolCallId}`
        : null;
    default:
      return null;
  }
}

/** Whether `text` is the `pruneStub` of a whole item, and if its content can still be looked up. */
export function readPruneStub(text: string): 'recall' | 'blocked' | null {
  const [, tokens, seq] = /~(\d+) tokens omitted(?: \| event_id=(\d+))?\]$/.exec(text) ?? [];
  if (!tokens) return null;
  const stub = pruneStub(Number(tokens), seq ?? '', seq ? 'allow_recall' : 'block_recall');
  if (text !== stub) return null;
  return seq ? 'recall' : 'blocked';
}

/** The same grouping in SQL: true when event `other` belongs to the item of event `anchor`. */
export function sameItemSql(anchor: string, other: string): string {
  const call = (alias: string): string => `json_extract(${alias}.payload_json, '$.toolCallId')`;
  return `(${other}.event_id = ${anchor}.event_id OR (${other}.turn_id = ${anchor}.turn_id AND (
    (${anchor}.kind IN ('text.range', 'thought.range', 'plan.update') AND ${other}.kind = ${anchor}.kind)
    OR (${anchor}.kind IN ('tool.call', 'tool.update') AND ${other}.kind IN ('tool.call', 'tool.update')
      AND ${call(other)} = ${call(anchor)}))))`;
}

export function parsePayload(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The attached contents inside a message, in order; `key` names one for an exclusion. */
export function promptParts(prompt: string): readonly {
  readonly key: string;
  readonly label: string;
  readonly ref: string;
  readonly content: string;
  readonly start: number;
}[] {
  const out: ReturnType<typeof promptParts>[number][] = [];
  let cursor = 0;
  for (const [index, ref] of parseUserTurnEnvelope(prompt).refs.entries()) {
    if (ref.content === undefined) continue;
    // `ref.content` is a verbatim slice and refs come in order, so this finds that very entry.
    const at = prompt.indexOf(`>\n${ref.content}\n</context>`, cursor);
    if (at < 0) break;
    const start = at + 2;
    out.push({
      key: `ref:${index}`,
      label: ref.label ?? ref.ref,
      ref: ref.ref,
      content: ref.content,
      start,
    });
    cursor = start + ref.content.length;
  }
  return out;
}

/** `prompt` without the parts in `excluded`: the text around them, and the other parts, stay. */
export function prunePrompt(
  prompt: string,
  seq: string,
  excluded: readonly (Pick<ContextExclusion, 'partKey' | 'tokenSavedEst'> & {
    readonly recallPolicy?: ContextRecallPolicy;
  })[],
): string {
  const whole = excluded.find((e) => e.partKey === '');
  if (whole) return pruneStub(whole.tokenSavedEst, seq, whole.recallPolicy);
  const byKey = new Map(
    excluded.map((e) => [e.partKey, { tokens: e.tokenSavedEst, recallPolicy: e.recallPolicy }]),
  );
  let out = '';
  let cursor = 0;
  for (const part of promptParts(prompt)) {
    const entry = byKey.get(part.key);
    if (entry === undefined) continue;
    byKey.delete(part.key);
    out += prompt.slice(cursor, part.start) + pruneStub(entry.tokens, seq, entry.recallPolicy);
    cursor = part.start + part.content.length;
  }
  out += prompt.slice(cursor);
  // Pictures are not part of the text, so what is left stands for them.
  for (const entry of byKey.values())
    out += `\n${pruneStub(entry.tokens, seq, entry.recallPolicy)}`;
  return out;
}

/**
 * @primitive applyExclusions
 * @invariants
 * - Never drops, adds or reorders a row: a pruned item keeps its envelope (turn, tool call id, title
 *   and status) and only its content becomes the one-line `pruneStub`, so a tool result is never
 *   left without its call. The input rows are not changed.
 * - Only `active` exclusions count; a `staged` one changes nothing that is sent.
 * - Deterministic: the same rows and exclusions always give the same text.
 * @consumers `DurableChatService` (every replay, switch and compaction reads rows through it),
 *   `packages/engine/test/context-exclusions.test.ts`
 */
export function applyExclusions<T extends HandoffSourceRow>(
  rows: readonly T[],
  exclusions: readonly ContextExclusion[],
): T[] {
  const active = exclusions.filter((e) => e.state === 'active');
  if (active.length === 0) return [...rows];
  const byEvent = new Map<string, ContextExclusion[]>();
  for (const e of active) byEvent.set(e.eventId, [...(byEvent.get(e.eventId) ?? []), e]);

  const parsed = rows.map((row) => {
    const payload = parsePayload(row.payloadJson);
    return { row, payload, key: itemKeyOf({ ...row, payload }) };
  });
  const byItem = new Map<string, { readonly seq: string; readonly by: ContextExclusion[] }>();
  for (const { row, key } of parsed) {
    const by = row.eventId ? byEvent.get(row.eventId) : undefined;
    if (key && by) byItem.set(key, { seq: row.seq, by });
  }
  const stubbed = new Set<string>();
  return parsed.map(({ row, payload, key }) => {
    const item = key ? byItem.get(key) : undefined;
    if (!key || !item) return row;
    const { seq, by } = item;
    if (row.kind === 'turn.started') {
      const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
      return withPayload(row, { ...payload, prompt: prunePrompt(prompt, seq, by) });
    }
    const stub = pruneStub(by[0]?.tokenSavedEst ?? 0, seq, by[0]?.recallPolicy);
    if (row.kind === 'plan.update') {
      return withPayload(row, { ...payload, entries: [{ content: stub, status: 'pending' }] });
    }
    if (row.kind === 'tool.call' || row.kind === 'tool.update') {
      const { output: _output, outputRef: _ref, command: _command, ...rest } = payload;
      return withPayload(row, row.kind === 'tool.update' ? { ...rest, summary: stub } : rest);
    }
    // Streamed pieces: the first one holds the stub, the others are empty.
    const text = stubbed.has(key) ? '' : stub;
    stubbed.add(key);
    return withPayload(row, { ...payload, text });
  });
}

function withPayload<T extends HandoffSourceRow>(row: T, payload: Record<string, unknown>): T {
  const { tokenCount: _count, ...rest } = row;
  return { ...rest, payloadJson: JSON.stringify(payload), isPinned: false, pinKind: null } as T;
}

/** Resolves item paths relative to `root` without altering already-absolute paths. */
export function resolveExcludedAbsolutePaths(
  paths: readonly string[],
  root: string | undefined,
): string[] {
  return paths.map((path) =>
    root && !/^(?:[\\/]|[A-Za-z]:)/.test(path) ? `${root.replace(/[\\/]+$/, '')}/${path}` : path,
  );
}

/** Estimates image token cost using the tile heuristic (capped at 1,600). */
export function estimateImageTokens(image: {
  readonly width?: number;
  readonly height?: number;
}): number {
  return Math.min(1_600, Math.ceil(((image.width ?? 1_000) * (image.height ?? 1_000)) / 750));
}

/** Estimates tool output token cost from inline text or byte-length metadata. */
export function estimateOutputTokens(
  payload: Record<string, unknown>,
  count: (t: string) => number,
): number {
  if (typeof payload.output === 'string') return count(payload.output);
  const ref = payload.outputRef as { byteLength?: unknown } | undefined;
  return typeof ref?.byteLength === 'number' ? Math.ceil(ref.byteLength / 4) : 0;
}

/** Collapses whitespace and truncates a context item label to `maxChars`. */
export function formatOneLine(text: string, maxChars = 160): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1).trimEnd()}…` : line;
}
