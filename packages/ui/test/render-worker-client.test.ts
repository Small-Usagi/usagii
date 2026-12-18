import { describe, expect, test } from 'bun:test';
import {
  createRenderWorkerClient,
  executeRenderWorkerTask,
  type RenderWorkerBatchRequest,
  type RenderWorkerBatchResponse,
  type RenderWorkerLike,
} from '../src/primitives/worker';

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
});
