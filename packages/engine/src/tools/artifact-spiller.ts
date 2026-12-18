import type { Database } from 'bun:sqlite';
import { TokenCounter } from '../context/tokenizer';
import {
  createEphemeralArtifactStore,
  type EphemeralArtifactRecord,
  type EphemeralArtifactStore,
  hasEphemeralArtifactsFtsTable,
} from '../db/ephemeral-artifact-store';
import type { SemanticUiTool } from '../genui/catalog-compiler';
import { stripAnsiSafe } from './output-collapser';
import { buildSafeFtsQuery } from './recall-history';

export const ARTIFACT_SPILL_TOKEN_THRESHOLD = 3_000;
export const ARTIFACT_PREVIEW_HEAD_LINES = 15;
export const ARTIFACT_PREVIEW_TAIL_LINES = 10;
export const SEARCH_ARTIFACT_TOOL_NAME = 'search_artifact' as const;
export const SEARCH_ARTIFACT_MAX_TOKENS = 800;

const PREVIEW_MAX_TOKENS = 1_500;
const CONTEXT_RADIUS_LINES = 2;

/**
 * Frozen tool schema for `search_artifact`.
 * Omitted from fresh/idle threads (0 schema tokens) and dynamically registered once at least
 * one ephemeral tool artifact has been spilled in the active thread.
 */
export const SEARCH_ARTIFACT_TOOL_SCHEMA: SemanticUiTool = Object.freeze({
  type: 'function' as const,
  function: Object.freeze({
    name: SEARCH_ARTIFACT_TOOL_NAME,
    description:
      'Search a spilled ephemeral tool output artifact in SQLite FTS5 by keyword query and return ranked line-context snippets (<=800 tokens).',
    parameters: Object.freeze({
      type: 'object' as const,
      required: Object.freeze(['artifactId', 'query']),
      properties: Object.freeze({
        artifactId: Object.freeze({
          type: 'string',
          description: 'The ephemeral artifact ID returned in the spilled output notice.',
        }),
        query: Object.freeze({
          type: 'string',
          description: 'Full-text search query over the spilled artifact content.',
        }),
        maxTokens: Object.freeze({
          type: 'integer',
          description: 'Optional token cap for returned snippets (clamped to <=800 tokens).',
        }),
      }),
      additionalProperties: false,
    }),
  }),
});

export interface MaybeSpillToolOutputInput {
  readonly db?: Database;
  readonly store?: EphemeralArtifactStore;
  readonly threadId: string;
  readonly toolName: string;
  readonly rawText: string;
  readonly exitCode?: number | null;
  readonly thresholdTokens?: number;
  readonly tokenCounter?: TokenCounter;
  readonly stripAnsi?: (text: string) => string;
  readonly onSpilled?: (record: EphemeralArtifactRecord) => void;
}

export interface MaybeSpillToolOutputResult {
  readonly spilled: boolean;
  readonly output: string;
  readonly artifactId?: string;
  readonly totalTokens: number;
  readonly totalLines: number;
}

export interface SpillWebFetchOutputInput {
  readonly db?: Database;
  readonly store?: EphemeralArtifactStore;
  readonly threadId: string;
  readonly rawText: string;
  readonly url?: string;
  readonly status?: number;
  readonly thresholdTokens?: number;
  readonly tokenCounter?: TokenCounter;
  readonly onSpilled?: (record: EphemeralArtifactRecord) => void;
}

export interface SearchArtifactInput {
  readonly db: Database;
  readonly artifactId: string;
  readonly query: string;
  readonly threadId?: string;
  readonly maxTokens?: number;
  readonly tokenCounter?: TokenCounter;
}

export interface SearchArtifactMatch {
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly excerpt: string;
}

export interface SearchArtifactResult {
  readonly ok: boolean;
  readonly artifactId: string;
  readonly query: string;
  readonly matches: readonly SearchArtifactMatch[];
  readonly content: string;
  readonly tokens: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
  readonly error?: string;
}

function truncateToMaxTokens(text: string, maxTokens: number, counter: TokenCounter): string {
  if (maxTokens <= 0) return '';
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

function buildCompactPreview(
  lines: readonly string[],
  includeTail: boolean,
  counter: TokenCounter,
): string {
  const head = lines.slice(0, ARTIFACT_PREVIEW_HEAD_LINES);
  let parts: string[];

  if (includeTail && lines.length > ARTIFACT_PREVIEW_HEAD_LINES) {
    const tailStart = Math.max(
      ARTIFACT_PREVIEW_HEAD_LINES,
      lines.length - ARTIFACT_PREVIEW_TAIL_LINES,
    );
    const tail = lines.slice(tailStart);
    const omitted = tailStart - ARTIFACT_PREVIEW_HEAD_LINES;
    parts =
      omitted > 0 ? [...head, `... (${omitted} lines omitted) ...`, ...tail] : [...head, ...tail];
  } else {
    parts = [...head];
  }

  const joined = parts.join('\n');
  if (counter.countTokens(joined) <= PREVIEW_MAX_TOKENS) {
    return joined;
  }

  // Pathological case (e.g. a single 10k-token minified JSON line): bound preview tokens
  // while preserving head (and tail on non-zero exit).
  if (includeTail && lines.length > ARTIFACT_PREVIEW_HEAD_LINES) {
    const halfBudget = Math.floor(PREVIEW_MAX_TOKENS / 2);
    const headText = truncateToMaxTokens(head.join('\n'), halfBudget, counter);
    const tailText = truncateToMaxTokens(
      lines.slice(-ARTIFACT_PREVIEW_TAIL_LINES).join('\n'),
      halfBudget,
      counter,
    );
    return `${headText}\n...\n${tailText}`;
  }
  return truncateToMaxTokens(joined, PREVIEW_MAX_TOKENS, counter);
}

/**
 * @primitive maybeSpillToolOutput
 * @invariants
 * - Strips ANSI escape sequences via `Bun.stripANSI()` (`stripAnsiSafe`) before token accounting.
 * - Measures token count with `gpt-tokenizer` (`TokenCounter`); payloads `<= 3,000` tokens pass
 *   through untouched with zero SQLite writes.
 * - Payloads `> 3,000` tokens spill once into `ephemeral_tool_artifacts` (+ FTS5 trigger sync)
 *   and return a deterministic compact envelope: top 15 lines (plus bottom 10 lines when
 *   `exitCode !== undefined && exitCode !== null && exitCode !== 0`) and an `artifactId` pointer.
 * - Byte-identical output of the same tool on the same thread spills once (`findDuplicate`);
 *   later reads return the existing `artifactId`.
 * - Must run *after* `collapsePassingCheckOutput` for `terminal_exec` so passing check runs stay
 *   1-line receipts and never spill.
 * @consumers `WorktreeBroker`, `AcpAdapter`, `DurableChatService`, `spillWebFetchOutput`,
 *   `Auto-Verify`, `artifact-spiller.test.ts`
 */
export function maybeSpillToolOutput(input: MaybeSpillToolOutputInput): MaybeSpillToolOutputResult {
  const cleaned = (input.stripAnsi ?? stripAnsiSafe)(input.rawText);
  const counter = input.tokenCounter ?? new TokenCounter();
  const threshold = input.thresholdTokens ?? ARTIFACT_SPILL_TOKEN_THRESHOLD;
  const totalTokens = counter.countTokens(cleaned);
  const lines = cleaned.length === 0 ? [] : cleaned.split(/\r?\n/);
  const totalLines = lines.length;

  if (totalTokens <= threshold) {
    return {
      spilled: false,
      output: cleaned,
      totalTokens,
      totalLines,
    };
  }

  const store = input.store ?? (input.db ? createEphemeralArtifactStore(input.db) : null);
  if (!store) {
    throw new Error('maybeSpillToolOutput requires either `db` or `store` when spilling output');
  }

  // Re-reading the same output (an ACP agent polling `terminal/output` after exit) reuses the
  // earlier artifact instead of inserting another copy of the full text.
  const existing = store.findDuplicate({
    threadId: input.threadId,
    toolName: input.toolName,
    fullText: cleaned,
  });
  const record =
    existing ??
    store.saveArtifact({
      threadId: input.threadId,
      toolName: input.toolName,
      fullText: cleaned,
      tokenCount: totalTokens,
    });
  if (!existing) input.onSpilled?.(record);

  const includeTail =
    input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0;
  const preview = buildCompactPreview(lines, includeTail, counter);
  const notice = `[Output spilled to ephemeral artifact ${record.artifactId} (${totalTokens} tokens, ${totalLines} lines). Call search_artifact(artifactId, query) to inspect specific sections.]`;
  const output = preview.length > 0 ? `${preview}\n\n${notice}` : notice;

  return {
    spilled: true,
    output,
    artifactId: record.artifactId,
    totalTokens,
    totalLines,
  };
}

/**
 * Convenience wrapper for web-fetch / page-markdown responses (`toolName = 'web_fetch'`).
 */
export function spillWebFetchOutput(input: SpillWebFetchOutputInput): MaybeSpillToolOutputResult {
  const header =
    input.url && input.status !== undefined
      ? `[web_fetch ${input.status} ${input.url}]\n`
      : input.url
        ? `[web_fetch ${input.url}]\n`
        : '';
  return maybeSpillToolOutput({
    db: input.db,
    store: input.store,
    threadId: input.threadId,
    toolName: 'web_fetch',
    rawText: `${header}${input.rawText}`,
    thresholdTokens: input.thresholdTokens,
    tokenCounter: input.tokenCounter,
    onSpilled: input.onSpilled,
  });
}

function extractQueryTerms(raw: string): string[] {
  return raw
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 12);
}

interface LineWindow {
  readonly lineStart: number; // 1-indexed
  readonly lineEnd: number; // 1-indexed
  readonly score: number;
}

function extractRankedLineWindows(
  fullText: string,
  terms: readonly string[],
): readonly SearchArtifactMatch[] {
  if (terms.length === 0) return [];
  const lines = fullText.split(/\r?\n/);
  const scored: Array<{ readonly index: number; readonly score: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const lower = (lines[i] ?? '').toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (lower.includes(term)) {
        score += 1;
      }
    }
    if (score > 0) {
      scored.push({ index: i, score });
    }
  }

  if (scored.length === 0) return [];

  // Sort by highest distinct-term score first, then earliest line number.
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  // Merge overlapping context windows around top hits (up to 16 windows).
  const windows: LineWindow[] = [];
  for (const hit of scored.slice(0, 24)) {
    const start = Math.max(0, hit.index - CONTEXT_RADIUS_LINES);
    const end = Math.min(lines.length - 1, hit.index + CONTEXT_RADIUS_LINES);
    const existing = windows.findIndex((w) => start <= w.lineEnd && end >= w.lineStart - 2);
    const prev = existing >= 0 ? windows[existing] : undefined;
    if (prev) {
      windows[existing] = {
        lineStart: Math.min(prev.lineStart, start + 1),
        lineEnd: Math.max(prev.lineEnd, end + 1),
        score: Math.max(prev.score, hit.score),
      };
    } else {
      windows.push({
        lineStart: start + 1,
        lineEnd: end + 1,
        score: hit.score,
      });
    }
    if (windows.length >= 16) break;
  }

  windows.sort((a, b) => b.score - a.score || a.lineStart - b.lineStart);

  return windows.map((w) => {
    const formatted: string[] = [];
    for (let ln = w.lineStart; ln <= w.lineEnd; ln++) {
      formatted.push(`L${ln}: ${lines[ln - 1] ?? ''}`);
    }
    return {
      lineStart: w.lineStart,
      lineEnd: w.lineEnd,
      excerpt: formatted.join('\n'),
    };
  });
}

interface RawFtsArtifactHit {
  artifact_id: string;
  thread_id: string;
  tool_name: string;
  full_text: string;
  fts_snippet: string;
}

/**
 * @primitive searchArtifact
 * @invariants
 * - Queries `ephemeral_tool_artifacts_fts` (`porter unicode61`, BM25-ranked) scoped to `artifactId`
 *   (and `threadId` when supplied) in `<1 ms`.
 * - Read-only query; never mutates SQLite rows or leaks cross-thread artifacts.
 * - Strictly caps returned payload at `<= 800` `gpt-tokenizer` tokens (clamping caller `maxTokens`).
 * @consumers `EphemeralArtifactRegistry`, `ContextStore`, `DurableChatService`, `artifact-spiller.test.ts`
 */
export function searchArtifact(input: SearchArtifactInput): SearchArtifactResult {
  const started = performance.now();
  const counter = input.tokenCounter ?? new TokenCounter();
  const maxTokens = Math.min(
    SEARCH_ARTIFACT_MAX_TOKENS,
    Math.max(32, Math.floor(input.maxTokens ?? SEARCH_ARTIFACT_MAX_TOKENS)),
  );
  const artifactId = input.artifactId.trim();
  const query = input.query.trim();

  if (!artifactId) {
    return {
      ok: false,
      artifactId,
      query,
      matches: [],
      content: '[search_artifact error: artifactId is required]',
      tokens: counter.countTokens('[search_artifact error: artifactId is required]'),
      truncated: false,
      elapsedMs: performance.now() - started,
      error: 'invalid_artifact_id',
    };
  }

  const store = createEphemeralArtifactStore(input.db);
  const artifact = store.getArtifact({
    artifactId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });
  if (!artifact) {
    const msg = `[Artifact ${artifactId} not found or already purged.]`;
    return {
      ok: false,
      artifactId,
      query,
      matches: [],
      content: msg,
      tokens: counter.countTokens(msg),
      truncated: false,
      elapsedMs: performance.now() - started,
      error: 'artifact_not_found',
    };
  }

  const ftsQuery = buildSafeFtsQuery(query);
  if (!ftsQuery) {
    const msg = `[search_artifact error: query must contain searchable terms.]`;
    return {
      ok: false,
      artifactId,
      query,
      matches: [],
      content: msg,
      tokens: counter.countTokens(msg),
      truncated: false,
      elapsedMs: performance.now() - started,
      error: 'invalid_query',
    };
  }

  let ftsHit: RawFtsArtifactHit | null = null;
  if (hasEphemeralArtifactsFtsTable(input.db)) {
    try {
      ftsHit = input.threadId
        ? (input.db
            .query<RawFtsArtifactHit, [string, string, string]>(
              `SELECT a.artifact_id, a.thread_id, a.tool_name, a.full_text,
                      snippet(ephemeral_tool_artifacts_fts, 2, '>>>', '<<<', '...', 24) AS fts_snippet
               FROM ephemeral_tool_artifacts_fts f
               JOIN ephemeral_tool_artifacts a ON a.rowid = f.rowid
               WHERE ephemeral_tool_artifacts_fts MATCH ?1
                 AND a.artifact_id = ?2
                 AND a.thread_id = ?3
               ORDER BY bm25(ephemeral_tool_artifacts_fts)
               LIMIT 1`,
            )
            .get(ftsQuery, artifactId, input.threadId) ?? null)
        : (input.db
            .query<RawFtsArtifactHit, [string, string]>(
              `SELECT a.artifact_id, a.thread_id, a.tool_name, a.full_text,
                      snippet(ephemeral_tool_artifacts_fts, 2, '>>>', '<<<', '...', 24) AS fts_snippet
               FROM ephemeral_tool_artifacts_fts f
               JOIN ephemeral_tool_artifacts a ON a.rowid = f.rowid
               WHERE ephemeral_tool_artifacts_fts MATCH ?1
                 AND a.artifact_id = ?2
               ORDER BY bm25(ephemeral_tool_artifacts_fts)
               LIMIT 1`,
            )
            .get(ftsQuery, artifactId) ?? null);
    } catch {
      ftsHit = null;
    }
  }

  if (!ftsHit) {
    const msg = `[No matches found in artifact ${artifactId} for query "${query}".]`;
    const bounded = truncateToMaxTokens(msg, maxTokens, counter);
    return {
      ok: true,
      artifactId,
      query,
      matches: [],
      content: bounded,
      tokens: counter.countTokens(bounded),
      truncated: false,
      elapsedMs: performance.now() - started,
    };
  }

  const terms = extractQueryTerms(query);
  const candidateMatches = extractRankedLineWindows(ftsHit.full_text, terms);
  const effectiveCandidates: readonly SearchArtifactMatch[] =
    candidateMatches.length > 0
      ? candidateMatches
      : [{ lineStart: 1, lineEnd: 1, excerpt: ftsHit.fts_snippet }];

  const header = `[artifact=${artifactId} tool=${ftsHit.tool_name}]`;
  const parts: string[] = [header];
  const accepted: SearchArtifactMatch[] = [];
  let truncated = false;

  for (const match of effectiveCandidates) {
    const block = `--- lines ${match.lineStart}-${match.lineEnd} ---\n${match.excerpt}`;
    const candidate = [...parts, block].join('\n');
    if (counter.countTokens(candidate) <= maxTokens) {
      parts.push(block);
      accepted.push(match);
      continue;
    }

    const usedSoFar = counter.countTokens(parts.join('\n'));
    const remaining = maxTokens - usedSoFar - 2;
    if (remaining > 16) {
      const clipped = truncateToMaxTokens(block, remaining, counter);
      if (clipped) {
        parts.push(clipped);
        accepted.push({
          lineStart: match.lineStart,
          lineEnd: match.lineEnd,
          excerpt: clipped,
        });
      }
    }
    truncated = true;
    break;
  }

  let content = parts.join('\n');
  let tokens = counter.countTokens(content);
  if (tokens > maxTokens) {
    content = truncateToMaxTokens(content, maxTokens, counter);
    tokens = counter.countTokens(content);
    truncated = true;
  }

  return {
    ok: true,
    artifactId,
    query,
    matches: accepted,
    content,
    tokens,
    truncated,
    elapsedMs: performance.now() - started,
  };
}

/**
 * @primitive EphemeralArtifactRegistry
 * @invariants
 * - Omits `search_artifact` from static tool arrays on idle threads (0 schema tokens).
 * - Activates `search_artifact` for a `threadId` once at least one ephemeral artifact is spilled.
 * - Clears activation on thread deletion or compaction reset so idle threads return to 0 overhead.
 * - Produces deterministically sorted tool arrays so prompt-cache prefix byte order stays stable.
 * @consumers `DurableChatService`, `BackgroundCompactor`, `artifact-spiller.test.ts`
 */
export class EphemeralArtifactRegistry {
  private readonly activeThreads = new Set<string>();

  markArtifactSpilled(threadId: string): void {
    this.activeThreads.add(threadId);
  }

  isRegistered(threadId: string): boolean {
    return this.activeThreads.has(threadId);
  }

  clearThread(threadId: string): void {
    this.activeThreads.delete(threadId);
  }

  /**
   * Returns `baseTools` unchanged when no artifacts exist for `threadId`; appends
   * `SEARCH_ARTIFACT_TOOL_SCHEMA` (deterministically sorted by function name) once activated.
   */
  getToolSchemasForThread(
    threadId: string,
    baseTools: readonly SemanticUiTool[] = [],
  ): readonly SemanticUiTool[] {
    if (!this.isRegistered(threadId)) {
      return baseTools;
    }
    if (baseTools.some((t) => t.function.name === SEARCH_ARTIFACT_TOOL_NAME)) {
      return baseTools;
    }
    return Object.freeze(
      [...baseTools, SEARCH_ARTIFACT_TOOL_SCHEMA].sort((a, b) =>
        a.function.name < b.function.name ? -1 : a.function.name === b.function.name ? 0 : 1,
      ),
    );
  }
}
