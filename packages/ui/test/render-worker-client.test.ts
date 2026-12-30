import { afterEach, describe, expect, test } from 'bun:test';
import {
  inferSyntaxLanguageFromPath,
  normalizeSyntaxLanguage,
  resetActiveSyntaxThemeForTests,
  resolveSyntaxThemeSpec,
} from '../src/lib/syntax-theme';
import {
  createRenderWorkerClient,
  executeRenderWorkerTask,
  executeRenderWorkerTaskAsync,
  getShikiTokenCacheStats,
  type RenderWorkerBatchRequest,
  type RenderWorkerBatchResponse,
  type RenderWorkerLike,
  resetShikiTokenCacheForTests,
} from '../src/primitives/worker';

afterEach(() => {
  resetShikiTokenCacheForTests();
  resetActiveSyntaxThemeForTests();
});

describe('createRenderWorkerClient', () => {
  test('batches concurrent highlight/formatJson/tokenizeDiff calls into one worker postMessage', async () => {
    const batches: RenderWorkerBatchRequest[] = [];
    let messageHandler: ((event: { data: RenderWorkerBatchResponse }) => void) | null = null;
    let terminated = false;

    const fakeWorker: RenderWorkerLike = {
      postMessage(msg) {
        batches.push(msg);
        const results = msg.tasks.map((task) => executeRenderWorkerTask(task));
        queueMicrotask(() => {
          messageHandler?.({ data: { batchId: msg.batchId, results } });
        });
      },
      addEventListener(type, listener) {
        if (type === 'message') {
          messageHandler = listener as (event: { data: RenderWorkerBatchResponse }) => void;
        }
      },
      terminate() {
        terminated = true;
      },
    };

    const client = createRenderWorkerClient({
      batchWindowMs: 2,
      createWorker: () => fakeWorker,
    });

    expect(client.isOffThread()).toBe(true);

    const [highlighted, formatted, diffLines] = await Promise.all([
      client.highlight('const x = 42;', 'ts'),
      client.formatJson('{"a":1,"b":[2,3]}'),
      client.tokenizeDiff(['const a = 1;', 'return a;'], 'ts'),
    ]);

    expect(batches).toHaveLength(1);
    expect(batches[0]?.tasks).toHaveLength(3);
    expect(highlighted).toContain('ura-tok-keyword');
    expect(formatted).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
    expect(diffLines).toHaveLength(2);

    client.dispose();
    expect(terminated).toBe(true);
  });

  test('falls back cleanly when Worker is unavailable and rejects after dispose', async () => {
    const client = createRenderWorkerClient({
      batchWindowMs: 1,
      createWorker: () => null,
    });

    expect(client.isOffThread()).toBe(false);
    const html = await client.renderMarkdown('Hello **world**');
    expect(html).toContain('<strong>world</strong>');

    client.dispose();
    await expect(client.formatJson('{}')).rejects.toThrow('worker_disposed');
  });

  test('normalizes language aliases and tokenizes structured Shiki tokens with theme-keyed cache', async () => {
    expect(normalizeSyntaxLanguage('TS')).toBe('typescript');
    expect(normalizeSyntaxLanguage('tsx')).toBe('tsx');
    expect(normalizeSyntaxLanguage('rs')).toBe('rust');
    expect(normalizeSyntaxLanguage('yml')).toBe('yaml');
    expect(normalizeSyntaxLanguage('JSONC')).toBe('jsonc');
    expect(normalizeSyntaxLanguage('sh')).toBe('shellscript');
    expect(normalizeSyntaxLanguage('plaintext')).toBeNull();
    expect(normalizeSyntaxLanguage('')).toBeNull();
    expect(inferSyntaxLanguageFromPath('src/main.rs')).toBe('rust');
    expect(inferSyntaxLanguageFromPath('config.yml')).toBe('yaml');
    expect(inferSyntaxLanguageFromPath('tsconfig.json')).toBe('jsonc');

    const client = createRenderWorkerClient({
      batchWindowMs: 1,
      createWorker: () => null,
    });

    const lightTheme = resolveSyntaxThemeSpec(
      { mode: 'light', underlyingPolarity: 'light', activeTheme: null },
      1,
    );
    const darkTheme = resolveSyntaxThemeSpec(
      { mode: 'dark', underlyingPolarity: 'dark', activeTheme: null },
      2,
    );
    const importedTheme = resolveSyntaxThemeSpec(
      {
        mode: 'dark',
        underlyingPolarity: 'dark',
        activeTheme: {
          themeId: 'imported-neon',
          digest: 'abc123def456',
          slotKind: 'dark',
          tokens: { '--ura-bg-surface': '#101014', '--ura-fg-primary': '#f0f0f5' },
          tokenColors: [
            { scope: 'keyword', settings: { foreground: '#ff00aa', fontStyle: 'bold' } },
            { scope: 'string', settings: { foreground: '#00ff88' } },
          ],
        },
      },
      3,
    );

    const code = 'const greeting = "hello";';
    const lightLines = await client.tokenizeCode(code, 'TS', lightTheme);
    const lightLinesCached = await client.tokenizeCode(code, 'typescript', lightTheme);
    expect(lightLines).toEqual(lightLinesCached);
    expect(getShikiTokenCacheStats().cacheHits).toBe(1);

    const darkLines = await client.tokenizeCode(code, 'TS', darkTheme);
    const importedLines = await client.tokenizeCode(code, 'TS', importedTheme);

    const colorsOf = (lines: typeof lightLines) =>
      lines[0]?.map((t) => t.color?.toLowerCase()).filter(Boolean) ?? [];

    expect(colorsOf(lightLines).length).toBeGreaterThan(0);
    expect(colorsOf(darkLines)).not.toEqual(colorsOf(lightLines));
    expect(colorsOf(importedLines)).toContain('#00ff88');

    // Untagged, unknown language, and oversized lines fall back safely without throwing.
    const untagged = await client.tokenizeCode('plain text', '', lightTheme);
    expect(untagged).toEqual([[{ content: 'plain text' }]]);

    const unknown = await client.tokenizeCode('foo bar', 'definitely-not-a-lang', lightTheme);
    expect(unknown).toEqual([[{ content: 'foo bar' }]]);

    const longLine = `const x = "${'a'.repeat(1200)}";`;
    const oversized = await client.tokenizeCode(longLine, 'ts', lightTheme, {
      maxLineLength: 1000,
    });
    expect(oversized).toHaveLength(1);
    expect(oversized[0]?.map((t) => t.content).join('')).toBe(longLine);

    client.dispose();
  });

  test('recovers cleanly to in-process async fallback after a worker error event', async () => {
    let errorHandler: ((event: unknown) => void) | null = null;
    let messageHandler: ((event: { data: RenderWorkerBatchResponse }) => void) | null = null;

    const flakyWorker: RenderWorkerLike = {
      postMessage(msg) {
        // Simulate worker crashing on the first batch.
        queueMicrotask(() => {
          errorHandler?.(new Error('boom'));
        });
        void messageHandler;
        void msg;
      },
      addEventListener(type, listener) {
        if (type === 'error') errorHandler = listener as (event: unknown) => void;
        if (type === 'message') {
          messageHandler = listener as (event: { data: RenderWorkerBatchResponse }) => void;
        }
      },
      terminate() {},
    };

    const client = createRenderWorkerClient({
      batchWindowMs: 1,
      createWorker: () => flakyWorker,
    });

    const theme = resolveSyntaxThemeSpec(null, 1);
    await expect(client.tokenizeCode('const a = 1;', 'ts', theme)).rejects.toThrow(
      'worker_crashed',
    );

    // Subsequent calls automatically fall back to in-process async Shiki tokenization.
    const recovered = await client.tokenizeCode('const a = 1;', 'ts', theme);
    expect(recovered[0]?.some((tok) => Boolean(tok.color))).toBe(true);

    // Also verify executeRenderWorkerTaskAsync directly.
    const direct = await executeRenderWorkerTaskAsync({
      id: 99,
      kind: 'tokenizeCode',
      code: 'fn main() {}',
      lang: 'rs',
      theme,
    });
    expect(direct.ok).toBe(true);
    client.dispose();
  });
});

describe('Shiki cold-start tokenization', () => {
  test('first tokenization of a tsx fragment is already colored', async () => {
    const { tokenizeCodeWithShiki, resetShikiTokenCacheForTests } = await import(
      '../src/primitives/worker/renderWorker'
    );
    const { getActiveSyntaxTheme } = await import('../src/lib/syntax-theme');
    resetShikiTokenCacheForTests();
    const lines = await tokenizeCodeWithShiki("foo('a', () => {", 'tsx', getActiveSyntaxTheme());
    expect(lines[0]?.length ?? 0).toBeGreaterThan(1);
  });

  test('a slow first tokenization is still colored', async () => {
    const { tokenizeCodeWithShiki, resetShikiTokenCacheForTests } = await import(
      '../src/primitives/worker/renderWorker'
    );
    const { getActiveSyntaxTheme } = await import('../src/lib/syntax-theme');
    resetShikiTokenCacheForTests();
    const realNow = Date.now;
    let clock = realNow();
    // Every look at the clock finds a second gone by, as on a busy machine compiling a grammar.
    Date.now = () => (clock += 1_000);
    try {
      const lines = await tokenizeCodeWithShiki('bar(1, () => {', 'tsx', getActiveSyntaxTheme());
      expect(lines[0]?.length ?? 0).toBeGreaterThan(1);
    } finally {
      Date.now = realNow;
    }
  });
});
