/**
 * Dedicated off-main-thread Web Worker for CPU-heavy syntax highlighting, Markdown block rendering,
 * diff line tokenization, and large JSON formatting (Pillar 3).
 *
 * Accepts batched request frames (`RenderWorkerBatchRequest`) and returns a single batched
 * response (`RenderWorkerBatchResponse`) so the WebView2 main thread only performs fine-grained
 * Solid 2.0 DOM updates at 120Hz.
 */
import {
  getCachedHighlight,
  highlightCodeToLineHtml,
  renderSafeMarkdown,
} from '../../lib/markdown';

export type RenderWorkerTask =
  | {
      readonly id: number;
      readonly kind: 'highlight';
      readonly code: string;
      readonly lang: string;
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

export interface RenderWorkerResult {
  readonly id: number;
  readonly ok: boolean;
  readonly output?: string | readonly string[];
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

/** Pure task executor shared by the Web Worker and the synchronous fallback (e.g. happy-dom tests). */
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
        // One line of escaped, highlighted HTML per input line (multi-line tokens such as block
        // comments stay correct because the whole hunk is tokenized together).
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

// Worker global entrypoint (guarded so importing `executeRenderWorkerTask` on the main thread is safe).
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
    const results: RenderWorkerResult[] = new Array(req.tasks.length);
    for (let i = 0; i < req.tasks.length; i++) {
      results[i] = executeRenderWorkerTask(req.tasks[i]!);
    }
    workerScope.postMessage?.({ batchId: req.batchId, results });
  });
}
