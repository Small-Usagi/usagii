/**
 * Dedicated off-main-thread Web Worker for CPU-heavy syntax highlighting (Shiki JS engine via
 * `@pierre/diffs`), Markdown block rendering, diff line tokenization, and large JSON formatting.
 *
 * Accepts batched request frames (`RenderWorkerBatchRequest`) and returns a single batched
 * response (`RenderWorkerBatchResponse`) so the WebView2 main thread only performs fine-grained
 * Solid 2.0 DOM updates at 120Hz.
 */
import { type DiffsThemeNames, getSharedHighlighter, type SupportedLanguages } from '@pierre/diffs';
import {
  getCachedHighlight,
  highlightCodeToLineHtml,
  renderSafeMarkdown,
} from '../../lib/markdown';
import { ensurePierreThemeRegistered } from '../../lib/pierre-theme';
import {
  MAX_SYNTAX_LINE_LENGTH,
  normalizeSyntaxLanguage,
  plainTextToTokenLines,
  type SyntaxThemeSpec,
  type SyntaxTokenLine,
} from '../../lib/syntax-theme';

// `@pierre/diffs` refuses to load grammars and themes when it finds itself in a worker, because its
// own workers get them from the main thread. This worker loads them itself, so say it is not one of
// those; without this every highlight request failed here and all code fell back to plain text.
(globalThis as { __DIFFS_WORKER__?: boolean }).__DIFFS_WORKER__ = false;

export type RenderWorkerTask =
  | {
      readonly id: number;
      readonly kind: 'highlight';
      readonly code: string;
      readonly lang: string;
    }
  | {
      readonly id: number;
      readonly kind: 'tokenizeCode';
      readonly code: string;
      readonly lang: string;
      readonly theme: SyntaxThemeSpec;
      readonly maxLineLength?: number;
    }
  | {
      readonly id: number;
      readonly kind: 'markdown';
      readonly source: string;
    }
  | {
      readonly id: number;
      readonly kind: 'formatJson';
      readonly raw: string;
      readonly indent?: number;
    }
  | {
      readonly id: number;
      readonly kind: 'tokenizeDiff';
      readonly lines: readonly string[];
      readonly lang: string;
    };

export type RenderWorkerOutput = string | readonly string[] | readonly SyntaxTokenLine[];

export interface RenderWorkerResult {
  readonly id: number;
  readonly ok: boolean;
  readonly output?: RenderWorkerOutput;
  readonly error?: string;
}

export interface RenderWorkerBatchRequest {
  readonly batchId: number;
  readonly tasks: readonly RenderWorkerTask[];
}

export interface RenderWorkerBatchResponse {
  readonly batchId: number;
  readonly results: readonly RenderWorkerResult[];
}

const SHIKI_TOKEN_CACHE_MAX_ENTRIES = 500;
const shikiTokenCache = new Map<string, readonly SyntaxTokenLine[]>();
const warmedShikiPairs = new Set<string>();
let shikiTokenRuns = 0;
let shikiTokenCacheHits = 0;

function hashCodeText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2, 33) ^ code;
  }
  return `${text.length.toString(36)}.${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}

function shikiCacheGet(key: string): readonly SyntaxTokenLine[] | undefined {
  const cached = shikiTokenCache.get(key);
  if (cached === undefined) return undefined;
  shikiTokenCacheHits += 1;
  shikiTokenCache.delete(key);
  shikiTokenCache.set(key, cached);
  return cached;
}

function shikiCacheSet(key: string, value: readonly SyntaxTokenLine[]): void {
  shikiTokenCache.delete(key);
  shikiTokenCache.set(key, value);
  while (shikiTokenCache.size > SHIKI_TOKEN_CACHE_MAX_ENTRIES) {
    const oldest = shikiTokenCache.keys().next().value;
    if (oldest === undefined) break;
    shikiTokenCache.delete(oldest);
  }
}

export interface ShikiTokenCacheStats {
  readonly runs: number;
  readonly cacheHits: number;
  readonly cacheEntries: number;
}

/** Observability/test hook for the theme-keyed Shiki token cache. */
export function getShikiTokenCacheStats(): ShikiTokenCacheStats {
  return {
    runs: shikiTokenRuns,
    cacheHits: shikiTokenCacheHits,
    cacheEntries: shikiTokenCache.size,
  };
}

/** Test hook: clears the theme-keyed Shiki token cache and counters. */
export function resetShikiTokenCacheForTests(): void {
  shikiTokenCache.clear();
  shikiTokenRuns = 0;
  shikiTokenCacheHits = 0;
  warmedShikiPairs.clear();
}

function normalizeCodeBody(code: string): string {
  const normalized = code.replace(/\r\n/g, '\n');
  return normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
}

/**
 * Tokenizes `code` using the shared Shiki JS-engine highlighter (`@pierre/diffs`), keyed by
 * `(lang, theme.cacheKey, codeHash)`. Falls back cleanly to plain monospace lines for untagged
 * fences, unknown languages, or highlighter errors.
 */
export async function tokenizeCodeWithShiki(
  code: string,
  lang: string,
  theme: SyntaxThemeSpec,
  maxLineLength = MAX_SYNTAX_LINE_LENGTH,
): Promise<readonly SyntaxTokenLine[]> {
  const canonicalLang = normalizeSyntaxLanguage(lang);
  if (!canonicalLang) {
    return plainTextToTokenLines(code);
  }
  const body = normalizeCodeBody(code);
  const cacheKey = `${canonicalLang}:${theme.cacheKey}:${maxLineLength}:${hashCodeText(body)}`;
  const cached = shikiCacheGet(cacheKey);
  if (cached !== undefined) return cached;

  try {
    ensurePierreThemeRegistered(theme);
    const highlighter = await getSharedHighlighter({
      themes: [theme.shikiThemeName as DiffsThemeNames],
      langs: [canonicalLang as SupportedLanguages],
      preferredHighlighter: 'shiki-js',
    });
    // The shared Shiki JS-engine highlighter returns unstyled (single-token) lines for the very
    // first tokenization of each (lang, theme) pair, which then got cached permanently and left
    // git diffs / previews uncolored. A throwaway warm-up call primes the grammar first.
    const warmKey = `${canonicalLang}:${theme.shikiThemeName}`;
    if (!warmedShikiPairs.has(warmKey)) {
      warmedShikiPairs.add(warmKey);
      try {
        highlighter.codeToTokens('x', {
          lang: canonicalLang,
          theme: theme.shikiThemeName,
          tokenizeTimeLimit: 0,
        });
      } catch {
        // Warm-up is best effort; the real call below reports genuine failures.
      }
    }
    const result = highlighter.codeToTokens(body, {
      lang: canonicalLang,
      theme: theme.shikiThemeName,
      tokenizeMaxLineLength: maxLineLength,
      // By default Shiki gives up on a line after 500 ms. Compiling a grammar on a slow machine takes
      // longer, and the line would stay uncolored in the cache. Line length is bounded above.
      tokenizeTimeLimit: 0,
    });
    shikiTokenRuns += 1;
    const lines: SyntaxTokenLine[] = result.tokens.map((line) =>
      line.map((tok) => ({
        content: tok.content,
        ...(tok.color !== undefined ? { color: tok.color } : {}),
        ...(tok.fontStyle !== undefined && tok.fontStyle !== 0 ? { fontStyle: tok.fontStyle } : {}),
      })),
    );
    shikiCacheSet(cacheKey, lines);
    return lines;
  } catch {
    // Unknown grammar or transient highlighter error: degrade safely to plain monospace text.
    return plainTextToTokenLines(code);
  }
}

/** Pure synchronous task executor for non-Shiki tasks (preserved for backward compatibility). */
export function executeRenderWorkerTask(task: RenderWorkerTask): RenderWorkerResult {
  try {
    switch (task.kind) {
      case 'highlight': {
        return {
          id: task.id,
          ok: true,
          output: getCachedHighlight(task.code, task.lang),
        };
      }
      case 'tokenizeCode': {
        return {
          id: task.id,
          ok: true,
          output: plainTextToTokenLines(task.code),
        };
      }
      case 'markdown': {
        return {
          id: task.id,
          ok: true,
          output: renderSafeMarkdown(task.source),
        };
      }
      case 'formatJson': {
        const parsed: unknown = JSON.parse(task.raw);
        return {
          id: task.id,
          ok: true,
          output: JSON.stringify(parsed, null, task.indent ?? 2),
        };
      }
      case 'tokenizeDiff': {
        return {
          id: task.id,
          ok: true,
          output: highlightCodeToLineHtml(task.lines.join('\n'), task.lang),
        };
      }
    }
  } catch (err) {
    return {
      id: task.id,
      ok: false,
      error: err instanceof Error ? err.message : 'worker_task_failed',
    };
  }
}

/** Async task executor shared by the Web Worker and the in-process headless/test fallback. */
export async function executeRenderWorkerTaskAsync(
  task: RenderWorkerTask,
): Promise<RenderWorkerResult> {
  if (task.kind === 'tokenizeCode') {
    try {
      const lines = await tokenizeCodeWithShiki(
        task.code,
        task.lang,
        task.theme,
        task.maxLineLength ?? MAX_SYNTAX_LINE_LENGTH,
      );
      return { id: task.id, ok: true, output: lines };
    } catch (err) {
      return {
        id: task.id,
        ok: false,
        error: err instanceof Error ? err.message : 'worker_task_failed',
      };
    }
  }
  return executeRenderWorkerTask(task);
}

// Worker global entrypoint (guarded so importing executors on the main thread is safe).
const workerScope = globalThis as unknown as {
  postMessage?: (msg: RenderWorkerBatchResponse) => void;
  addEventListener?: (
    type: 'message',
    listener: (event: { data: RenderWorkerBatchRequest }) => void,
  ) => void;
  document?: unknown;
};

if (
  typeof workerScope.document === 'undefined' &&
  typeof workerScope.addEventListener === 'function'
) {
  workerScope.addEventListener('message', (event) => {
    const req = event.data;
    if (!req || !Array.isArray(req.tasks)) return;
    void Promise.all(req.tasks.map((task) => executeRenderWorkerTaskAsync(task))).then(
      (results) => {
        workerScope.postMessage?.({ batchId: req.batchId, results });
      },
    );
  });
}
