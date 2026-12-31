import type { Database } from 'bun:sqlite';
import { type ContextExclusion, promptParts, prunePrompt, pruneStub } from '../context/exclusions';
import { TokenCounter } from '../context/tokenizer';
import { blockedPromptParts, recallAllowedSql } from '../db/context-exclusion-store';
import { visibleTurnSql } from '../db/visible-turns';
import type { SemanticUiTool } from '../genui/catalog-compiler';
import { fittingLength, maskRecallText, RECALL_NOTE_TOKENS, wholeCharacter } from './recall-page';

export const RECALL_THREAD_HISTORY_TOOL_NAME = 'recall_thread_history' as const;
export const RECALL_THREAD_HISTORY_MAX_TOKENS = 800;

/**
 * Frozen tool schema for `recall_thread_history`.
 * Left out of fresh threads (0 schema tokens); `ThreadRecall` says from when a chat's agent gets it.
 */
export const RECALL_THREAD_HISTORY_TOOL_SCHEMA = Object.freeze({
  type: 'function' as const,
  function: Object.freeze({
    name: RECALL_THREAD_HISTORY_TOOL_NAME,
    description:
      'Finds earlier parts of this chat that are no longer in your context, by words, or one item in full by event_id (<=800 tokens).',
    parameters: Object.freeze({
      type: 'object' as const,
      properties: Object.freeze({
        query: Object.freeze({
          type: 'string',
          description: 'Words to find.',
        }),
        eventId: Object.freeze({
          type: 'integer',
          description: 'From a stub or result.',
        }),
        offset: Object.freeze({
          type: 'integer',
          description: 'Where to go on.',
        }),
      }),
      additionalProperties: false,
    }),
  }),
}) satisfies SemanticUiTool;

export interface RecallThreadHistoryInput {
  readonly db: Database;
  readonly threadId: string;
  readonly query?: string;
  readonly maxTokens?: number;
  readonly tokenCounter?: TokenCounter;
}

export interface RecallHistoryHit {
  readonly eventId: number;
  readonly turnId: string | null;
  readonly kind: string;
  readonly createdAt: number;
  readonly excerpt: string;
}

export interface RecallOutputRef {
  readonly eventId: number;
  readonly digest: string;
  readonly byteLength?: number;
}

export interface RecallThreadHistoryResult {
  readonly ok: boolean;
  readonly hits: readonly RecallHistoryHit[];
  readonly outputRefs?: readonly RecallOutputRef[];
  readonly content: string;
  readonly tokens: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

interface RawRecallRow {
  seq: number;
  event_id: string;
  turn_id: string | null;
  kind: string;
  payload_json: string;
  created_at: number;
}

function hasEventLogFts(db: Database): boolean {
  try {
    const row = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_log_fts'",
      )
      .get();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Sanitizes free-text (including non-Latin Unicode scripts) into a safe FTS5 MATCH expression
 * by splitting on non-letter/non-number characters and quoting every term so operators (`OR`,
 * `NOT`, `NEAR`, column filters `col:term`, wildcards `*`) cannot inject FTS5 syntax.
 */
export function buildSafeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ');
}

/** Escapes SQLite LIKE wildcards (`\`, `%`, `_`) so literal queries never match arbitrary rows. */
export function escapeLikePattern(raw: string): string {
  return raw.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function summarizeEventPayload(
  kind: string,
  payloadJson: string,
): {
  readonly text: string;
  readonly outputRef?: { readonly digest: string; readonly byteLength?: number };
} {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    if (typeof parsed.prompt === 'string') return { text: parsed.prompt };
    if (typeof parsed.text === 'string') return { text: parsed.text };
    const inlineOutput =
      typeof parsed.output === 'string' && parsed.output.trim().length > 0
        ? `\n${parsed.output}`
        : '';
    const refObj =
      !inlineOutput && parsed.outputRef && typeof parsed.outputRef === 'object'
        ? (parsed.outputRef as { digest?: unknown; byteLength?: unknown })
        : null;
    const outputRef =
      refObj && typeof refObj.digest === 'string' && /^[0-9a-f]{32,128}$/.test(refObj.digest)
        ? {
            digest: refObj.digest,
            ...(typeof refObj.byteLength === 'number' ? { byteLength: refObj.byteLength } : {}),
          }
        : undefined;
    if (typeof parsed.summary === 'string') {
      const title = typeof parsed.title === 'string' ? `${parsed.title}: ` : '';
      return {
        text: `${title}${parsed.summary}${inlineOutput}`,
        ...(outputRef ? { outputRef } : {}),
      };
    }
    if (typeof parsed.title === 'string') {
      return { text: `${parsed.title}${inlineOutput}`, ...(outputRef ? { outputRef } : {}) };
    }
    if (inlineOutput || outputRef) {
      return { text: `${kind}${inlineOutput}`, ...(outputRef ? { outputRef } : {}) };
    }
    return { text: `${kind} ${payloadJson}` };
  } catch {
    return { text: payloadJson };
  }
}

/**
 * A message without its blocked parts. Fails closed: when a blocked attachment is not where it
 * should be in the text, none of the message is shown.
 */
function withoutBlocked(
  prompt: string,
  seq: number,
  blocked: readonly Pick<ContextExclusion, 'partKey' | 'tokenSavedEst'>[],
): string {
  const found = new Set(promptParts(prompt).map((part) => part.key));
  // Pictures (`image:`) are never in the text.
  const lost = blocked.some((b) => b.partKey.startsWith('ref:') && !found.has(b.partKey));
  if (!lost) {
    return prunePrompt(
      prompt,
      String(seq),
      blocked.map((b) => ({ ...b, recallPolicy: 'block_recall' as const })),
    );
  }
  return pruneStub(
    blocked.reduce((sum, b) => sum + b.tokenSavedEst, 0),
    seq,
    'block_recall',
  );
}

function truncateToMaxTokens(text: string, maxTokens: number, counter: TokenCounter): string {
  if (counter.countTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}...`;
    if (counter.countTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo).trimEnd()}...` : '';
}

const EVENT_COLUMNS = 'e.seq, e.event_id, e.turn_id, e.kind, e.payload_json, e.created_at';
/** A reply and its thoughts are stored in pieces as they stream in. */
const STREAMED_KINDS: ReadonlySet<string> = new Set(['text.range', 'thought.range']);

function rowHeader(row: RawRecallRow): string {
  return `[event_id=${row.seq} kind=${row.kind}${row.turn_id ? ` turn=${row.turn_id}` : ''}]`;
}

function recallAllowed(db: Database): string {
  return `${visibleTurnSql(db, 'e.turn_id')} AND ${recallAllowedSql(db, 'e')}`;
}

/** The pieces of the reply (or thoughts) `row` belongs to, in order. */
function streamedPieces(db: Database, threadId: string, row: RawRecallRow): RawRecallRow[] {
  return db
    .query<RawRecallRow, [string, string | null, string]>(
      `SELECT ${EVENT_COLUMNS} FROM event_log e
       WHERE e.thread_id = ?1 AND e.turn_id = ?2 AND e.kind = ?3 AND ${recallAllowed(db)}
       ORDER BY e.seq`,
    )
    .all(threadId, row.turn_id, row.kind);
}

const joinPieces = (pieces: readonly RawRecallRow[]): string =>
  pieces.map((piece) => summarizeEventPayload(piece.kind, piece.payload_json).text).join('');

export interface RecallEvent {
  readonly header: string;
  /** All of it, not masked yet. */
  readonly text: string;
  /** A tool output too large for the journal; it follows `text`. */
  readonly outputRef?: { readonly digest: string };
}

/**
 * @primitive readRecallEvent
 * @invariants
 * - All of the message, reply or tool result an `event_id` belongs to. A reply is stored in pieces;
 *   the number of any piece gives the whole reply, so offsets into it mean the same for each.
 * - `null` for another chat's event, a rewound turn and an item pruned with `block_recall`. A
 *   message with a blocked part has a stub there, and no `outputRef`.
 * @consumers `ContextStore`, `ThreadRecall`
 */
export function readRecallEvent(input: {
  readonly db: Database;
  readonly threadId: string;
  readonly eventId: number;
}): RecallEvent | null {
  const { db, threadId, eventId } = input;
  const row = db
    .query<RawRecallRow, [string, number]>(
      `SELECT ${EVENT_COLUMNS} FROM event_log e
       WHERE e.thread_id = ?1 AND e.seq = ?2 AND ${recallAllowed(db)}`,
    )
    .get(threadId, eventId);
  if (!row) return null;
  const header = rowHeader(row);
  if (row.turn_id && STREAMED_KINDS.has(row.kind)) {
    return { header, text: joinPieces(streamedPieces(db, threadId, row)) };
  }
  const { text, outputRef } = summarizeEventPayload(row.kind, row.payload_json);
  const parts = blockedPromptParts(db, threadId).get(row.event_id);
  if (parts) return { header, text: withoutBlocked(text, row.seq, parts) };
  return { header, text, ...(outputRef ? { outputRef: { digest: outputRef.digest } } : {}) };
}

/** Where the words of `query` stand in `text`: all of them together, else the longest one. */
function matchIndex(text: string, query: string): number {
  const inText = text.toLowerCase();
  const wanted = query.trim().toLowerCase();
  const together = wanted ? inText.indexOf(wanted) : -1;
  if (together >= 0) return together;
  const words = wanted.split(/[^\p{L}\p{N}_]+/u).toSorted((a, b) => b.length - a.length);
  for (const word of words) {
    const at = word ? inText.indexOf(word) : -1;
    if (at >= 0) return at;
  }
  return 0;
}

/** The part of a long text that fits, moved to the match when that comes later. */
function clip(text: string, query: string, maxTokens: number, counter: TokenCounter) {
  const fit = (from: number) =>
    from + fittingLength(text.slice(from, from + 8_000), maxTokens, counter);
  const match = matchIndex(text, query);
  const end = fit(0);
  if (match < end) return { from: 0, end };
  const from = wholeCharacter(text, Math.max(0, match - 200));
  return { from, end: fit(from) };
}

/**
 * @primitive recallThreadHistory
 * @invariants
 * - Queries `bun:sqlite` `event_log` / `event_log_fts` scoped strictly to `threadId` in `<1 ms`.
 * - Caps returned payload strictly at `<= 800` `gpt-tokenizer` tokens (never blows out the active window).
 * - A hit that does not fit shows the part around the match, and names the `eventId` and `offset`
 *   that go on from there. Its text is masked before it is cut.
 * - Supports full Unicode (including non-Latin scripts) in FTS5 and escapes `%`/`_`/`\` in LIKE fallback.
 * - Leaves out turns a rewind took back and items the user pruned with `block_recall`; a blocked part
 *   of a message is replaced by its stub, or the whole message when that part can't be found in it.
 * - Read-only query against the append-only journal; never mutates rows or leaks cross-thread events.
 * @consumers `RecallHistoryRegistry`, `DurableChatService`, `context-handoff.test.ts`
 */
export function recallThreadHistory(input: RecallThreadHistoryInput): RecallThreadHistoryResult {
  const started = performance.now();
  const counter = input.tokenCounter ?? new TokenCounter();
  const maxTokens = Math.min(
    RECALL_THREAD_HISTORY_MAX_TOKENS,
    Math.max(32, Math.floor(input.maxTokens ?? RECALL_THREAD_HISTORY_MAX_TOKENS)),
  );

  const allowed = recallAllowed(input.db);
  let rows: RawRecallRow[] = [];
  if (input.query && input.query.trim().length > 0) {
    const trimmedQuery = input.query.trim();
    const ftsQuery = buildSafeFtsQuery(trimmedQuery);
    if (hasEventLogFts(input.db)) {
      if (ftsQuery) {
        try {
          rows = input.db
            .query<RawRecallRow, [string, string]>(
              `SELECT e.seq, e.event_id, e.turn_id, e.kind, e.payload_json, e.created_at
               FROM event_log_fts f
               JOIN event_log e ON e.seq = f.rowid
               WHERE event_log_fts MATCH ?1 AND e.thread_id = ?2 AND ${allowed}
               ORDER BY bm25(event_log_fts), e.seq DESC
               LIMIT 12`,
            )
            .all(ftsQuery, input.threadId);
        } catch {
          rows = [];
        }
      }
    } else {
      const escaped = escapeLikePattern(trimmedQuery.slice(0, 128));
      const likeTerm = `%${escaped}%`;
      rows = input.db
        .query<RawRecallRow, [string, string]>(
          `SELECT e.seq, e.event_id, e.turn_id, e.kind, e.payload_json, e.created_at
           FROM event_log e
           WHERE e.thread_id = ?1 AND e.payload_json LIKE ?2 ESCAPE '\\' AND ${allowed}
           ORDER BY e.seq DESC
           LIMIT 12`,
        )
        .all(input.threadId, likeTerm);
    }
  } else {
    rows = input.db
      .query<RawRecallRow, [string]>(
        `SELECT e.seq, e.event_id, e.turn_id, e.kind, e.payload_json, e.created_at
         FROM event_log e
         WHERE e.thread_id = ?1 AND ${allowed}
         ORDER BY e.seq DESC
         LIMIT 8`,
      )
      .all(input.threadId);
  }

  const blockedParts = blockedPromptParts(input.db, input.threadId);
  const hits: RecallHistoryHit[] = [];
  const outputRefs: RecallOutputRef[] = [];
  const lines: string[] = [];
  let usedTokens = 0;
  let truncated = false;

  for (const row of rows) {
    const parts = blockedParts.get(row.event_id);
    const summarized = summarizeEventPayload(row.kind, row.payload_json);
    const rawExcerpt = parts ? withoutBlocked(summarized.text, row.seq, parts) : summarized.text;
    const prefix = `${rowHeader(row)} `;
    const fullLine = `${prefix}${rawExcerpt}`;
    const lineTokens = counter.countTokens(fullLine);

    if (usedTokens + lineTokens <= maxTokens) {
      lines.push(fullLine);
      usedTokens += lineTokens;
      hits.push({
        eventId: row.seq,
        turnId: row.turn_id,
        kind: row.kind,
        createdAt: row.created_at,
        excerpt: rawExcerpt,
      });
      if (!parts && summarized.outputRef) {
        outputRefs.push({ eventId: row.seq, ...summarized.outputRef });
      }
      continue;
    }

    const remaining = maxTokens - usedTokens;
    const room = remaining - counter.countTokens(prefix) - RECALL_NOTE_TOKENS;
    if (room > 16) {
      const masked = maskRecallText(rawExcerpt);
      const { from, end } = clip(masked, input.query ?? '', room, counter);
      const excerpt = masked.slice(from, end);
      if (excerpt) {
        const earlier =
          row.turn_id && STREAMED_KINDS.has(row.kind)
            ? streamedPieces(input.db, input.threadId, row).filter((piece) => piece.seq < row.seq)
            : [];
        const next = maskRecallText(joinPieces(earlier)).length + end;
        lines.push(
          `${prefix}${from > 0 ? '...' : ''}${excerpt}...\n[Cut. For more, pass eventId=${row.seq} and offset=${next}.]`,
        );
        usedTokens = counter.countTokens(lines.join('\n'));
        hits.push({
          eventId: row.seq,
          turnId: row.turn_id,
          kind: row.kind,
          createdAt: row.created_at,
          excerpt,
        });
        if (!parts && summarized.outputRef) {
          outputRefs.push({ eventId: row.seq, ...summarized.outputRef });
        }
      }
    }
    truncated = true;
    break;
  }

  let content = lines.join('\n');
  let tokens = counter.countTokens(content);
  if (tokens > maxTokens) {
    content = truncateToMaxTokens(content, maxTokens, counter);
    tokens = counter.countTokens(content);
    truncated = true;
  }

  return {
    ok: true,
    hits,
    ...(outputRefs.length > 0 ? { outputRefs } : {}),
    content,
    tokens,
    truncated,
    elapsedMs: performance.now() - started,
  };
}

/**
 * @primitive RecallHistoryRegistry
 * @invariants
 * - Omits `recall_thread_history` from static tool arrays on fresh threads (0 schema tokens).
 * - Activates `recall_thread_history` for a `threadId` strictly after `BackgroundCompactor`'s first cut
 *   or `HandoffCompiler`'s first cross-harness switch.
 * - Produces deterministically sorted tool arrays so prompt-cache prefix byte order stays stable.
 * @consumers `DurableChatService`, `BackgroundCompactor`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export class RecallHistoryRegistry {
  private readonly activatedThreads = new Map<string, 'compaction' | 'handoff'>();

  markCompacted(threadId: string): void {
    if (!this.activatedThreads.has(threadId)) {
      this.activatedThreads.set(threadId, 'compaction');
    }
  }

  markCrossHarnessSwitch(threadId: string): void {
    if (!this.activatedThreads.has(threadId)) {
      this.activatedThreads.set(threadId, 'handoff');
    }
  }

  isRegistered(threadId: string): boolean {
    return this.activatedThreads.has(threadId);
  }

  activationReason(threadId: string): 'compaction' | 'handoff' | null {
    return this.activatedThreads.get(threadId) ?? null;
  }

  clearThread(threadId: string): void {
    this.activatedThreads.delete(threadId);
  }

  /**
   * Returns `baseTools` unchanged on fresh threads; appends `RECALL_THREAD_HISTORY_TOOL_SCHEMA`
   * at a fixed suffix position once activated for `threadId` so existing tool indices stay stable.
   */
  getToolSchemasForThread(
    threadId: string,
    baseTools: readonly SemanticUiTool[] = [],
  ): readonly SemanticUiTool[] {
    if (!this.isRegistered(threadId)) {
      return baseTools;
    }
    if (baseTools.some((t) => t.function.name === RECALL_THREAD_HISTORY_TOOL_NAME)) {
      return baseTools;
    }
    return Object.freeze([...baseTools, RECALL_THREAD_HISTORY_TOOL_SCHEMA]);
  }
}
