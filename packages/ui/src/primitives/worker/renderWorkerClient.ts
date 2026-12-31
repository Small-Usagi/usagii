import type { SyntaxThemeSpec, SyntaxTokenLine } from '../../lib/syntax-theme';
import type {
  RenderWorkerBatchRequest,
  RenderWorkerBatchResponse,
  RenderWorkerOutput,
  RenderWorkerResult,
  RenderWorkerTask,
} from './renderWorker';

export interface RenderWorkerLike {
  postMessage(message: RenderWorkerBatchRequest): void;
  addEventListener(
    type: 'message',
    listener: (event: { data: RenderWorkerBatchResponse }) => void,
  ): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  terminate(): void;
}

export interface RenderWorkerClientOptions {
  /** Micro-batch window in ms before flushing queued tasks to the worker (default: 4ms for 120Hz). */
  readonly batchWindowMs?: number;
  /** Optional worker factory for tests or custom bundler wiring. */
  readonly createWorker?: () => RenderWorkerLike | null;
}

export interface TokenizeCodeOptions {
  readonly maxLineLength?: number;
}

export interface RenderWorkerClient {
  highlight(code: string, lang: string): Promise<string>;
  tokenizeCode(
    code: string,
    lang: string,
    theme: SyntaxThemeSpec,
    options?: TokenizeCodeOptions,
  ): Promise<readonly SyntaxTokenLine[]>;
  renderMarkdown(source: string): Promise<string>;
  formatJson(raw: string, indent?: number): Promise<string>;
  tokenizeDiff(lines: readonly string[], lang: string): Promise<readonly string[]>;
  /** True when backed by a live off-main-thread Web Worker. */
  readonly isOffThread: () => boolean;
  dispose(): void;
}

function defaultCreateWorker(): RenderWorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./renderWorker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as RenderWorkerLike;
  } catch {
    return null;
  }
}

/**
 * @primitive createRenderWorkerClient
 * @invariants
 * - Domain-free off-main-thread compute primitive with 4ms micro-batched message passing so 120Hz Solid 2.0 frames never stall on Shiki syntax tokenization, Markdown rendering, diff tokenization, or large JSON parsing.
 * - Falls back gracefully to in-process async execution in headless/test runtimes without `Worker` (e.g. `happy-dom`) or after a worker crash, while keeping identical Promise contracts.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; terminates the worker and rejects pending tasks cleanly on `dispose()`.
 * @consumers `<MarkdownStream />`, `<CodeTokenLines />`, `<GenUiCodeSnippet />`, `<GitWorkspace />`, `<FileExplorerPane />`, large JSON tool-output formatting
 */
export function createRenderWorkerClient(
  options: RenderWorkerClientOptions = {},
): RenderWorkerClient {
  const batchWindowMs = options.batchWindowMs ?? 4;
  const workerFactory = options.createWorker ?? defaultCreateWorker;

  let worker: RenderWorkerLike | null = null;
  let workerInitAttempted = false;
  let disposed = false;
  let nextTaskId = 1;
  let nextBatchId = 1;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  const queuedTasks: RenderWorkerTask[] = [];
  const pending = new Map<
    number,
    {
      resolve: (value: RenderWorkerOutput) => void;
      reject: (reason: Error) => void;
    }
  >();

  const settleResult = (res: RenderWorkerResult): void => {
    const entry = pending.get(res.id);
    if (!entry) return;
    pending.delete(res.id);
    if (res.ok && res.output !== undefined) {
      entry.resolve(res.output);
    } else {
      entry.reject(new Error(res.error ?? 'worker_task_failed'));
    }
  };

  const ensureWorker = (): RenderWorkerLike | null => {
    if (disposed) return null;
    if (workerInitAttempted) return worker;
    workerInitAttempted = true;
    const created = workerFactory();
    if (!created) return null;
    created.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || !Array.isArray(data.results)) return;
      for (const res of data.results) {
        settleResult(res);
      }
    });
    created.addEventListener('error', () => {
      if (worker === created) {
        worker = null;
      }
      for (const [id, entry] of pending) {
        pending.delete(id);
        entry.reject(new Error('worker_crashed'));
      }
    });
    worker = created;
    return worker;
  };

  const flushBatch = (): void => {
    flushTimer = undefined;
    if (disposed || queuedTasks.length === 0) return;
    const tasks = queuedTasks.splice(0, queuedTasks.length);
    const activeWorker = ensureWorker();
    if (activeWorker) {
      try {
        const batchId = nextBatchId++;
        activeWorker.postMessage({ batchId, tasks });
        return;
      } catch {
        // Worker postMessage failed (e.g. terminated/uncloneable); fall back in-process.
        worker = null;
      }
    }
    // Headless / test / post-crash fallback when Worker is unavailable. Loaded only then: it brings
    // the whole syntax highlighter.
    void import('./renderWorker').then(
      ({ executeRenderWorkerTaskAsync }) => {
        for (const task of tasks) void executeRenderWorkerTaskAsync(task).then(settleResult);
      },
      () => {
        for (const task of tasks)
          settleResult({ id: task.id, ok: false, error: 'worker_unavailable' });
      },
    );
  };

  const enqueue = <T extends RenderWorkerOutput>(
    buildTask: (id: number) => RenderWorkerTask,
  ): Promise<T> => {
    if (disposed) {
      return Promise.reject(new Error('worker_disposed'));
    }
    const id = nextTaskId++;
    const task = buildTask(id);
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: resolve as (value: RenderWorkerOutput) => void,
        reject,
      });
      queuedTasks.push(task);
      if (flushTimer === undefined) {
        flushTimer = setTimeout(flushBatch, batchWindowMs);
      }
    });
  };

  return {
    highlight: (code, lang) => enqueue<string>((id) => ({ id, kind: 'highlight', code, lang })),
    tokenizeCode: (code, lang, theme, tokenizeOptions) =>
      enqueue<readonly SyntaxTokenLine[]>((id) => ({
        id,
        kind: 'tokenizeCode',
        code,
        lang,
        theme,
        ...(tokenizeOptions?.maxLineLength !== undefined
          ? { maxLineLength: tokenizeOptions.maxLineLength }
          : {}),
      })),
    renderMarkdown: (source) => enqueue<string>((id) => ({ id, kind: 'markdown', source })),
    formatJson: (raw, indent) => enqueue<string>((id) => ({ id, kind: 'formatJson', raw, indent })),
    tokenizeDiff: (lines, lang) =>
      enqueue<readonly string[]>((id) => ({ id, kind: 'tokenizeDiff', lines, lang })),
    isOffThread: () => ensureWorker() !== null,
    dispose() {
      disposed = true;
      if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      queuedTasks.length = 0;
      for (const [id, entry] of pending) {
        pending.delete(id);
        entry.reject(new Error('worker_disposed'));
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },
  };
}

let sharedClient: RenderWorkerClient | null = null;

/** Lazily initialized singleton render worker client shared across UI primitives. */
export function getSharedRenderWorkerClient(): RenderWorkerClient {
  if (!sharedClient) {
    sharedClient = createRenderWorkerClient();
  }
  return sharedClient;
}
