export interface DisplayDelta {
  readonly streamId: string;
  readonly byteStart: number;
  readonly text: string;
}

export interface DisplayBatch {
  readonly batch: number;
  readonly deltas: readonly DisplayDelta[];
}

/** Injectable timer ports; defaults use the real interval/clearInterval. */
export interface SchedulerTimers {
  setInterval(callback: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

export interface DisplayBatchSchedulerOptions {
  /** Batch cadence in ms; blueprint §4 specifies 16 ms. */
  readonly intervalMs?: number;
  /** High-water cap per stream in UTF-8 bytes. */
  readonly maxQueueBytes: number;
  readonly onBatch: (batch: DisplayBatch) => void;
  /** Called when a stream's pending queue exceeds maxQueueBytes and is dropped for reset. */
  readonly onHighWater?: (streamId: string) => void;
  /** Optional timer ports; when omitted the real timers are used (default behavior unchanged). */
  readonly timers?: SchedulerTimers;
}

interface StreamBuffer {
  nextOffset: number;
  pendingStart: number;
  pendingBytes: number;
  chunks: string[];
}

/**
 * @primitive DisplayBatchScheduler
 * @invariants
 * - 16 ms (60Hz) display batch scheduler with per-stream UTF-8 byte offsets and bounded queues (`maxQueueBytes`).
 * - Reuses per-stream chunk arrays (`chunks.length = 0`) and an internal scratch stream list so idle 16 ms ticks allocate zero arrays and single-chunk flushes skip string joins.
 * - Drops stale pending batches on high-water overflow and signals `onHighWater(streamId)` for tail reset.
 * @consumers `DurableChatService`, `packages/engine/test/fake-adapter.integration.test.ts`
 */
export class DisplayBatchScheduler {
  private readonly intervalMs: number;
  private readonly maxQueueBytes: number;
  private readonly onBatch: (batch: DisplayBatch) => void;
  private readonly onHighWater?: (streamId: string) => void;
  private readonly timers: SchedulerTimers;
  private readonly buffers = new Map<string, StreamBuffer>();
  private readonly readyStreamIds: string[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private batchSeq = 0;

  constructor(options: DisplayBatchSchedulerOptions) {
    this.intervalMs = options.intervalMs ?? 16;
    this.maxQueueBytes = options.maxQueueBytes;
    this.onBatch = options.onBatch;
    this.onHighWater = options.onHighWater;
    this.timers = options.timers ?? {
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle),
    };
  }

  push(streamId: string, text: string): void {
    const bytes = Buffer.byteLength(text, 'utf8');
    let buf = this.buffers.get(streamId);
    if (!buf) {
      buf = { nextOffset: 0, pendingStart: 0, pendingBytes: 0, chunks: [] };
      this.buffers.set(streamId, buf);
    }
    if (buf.pendingBytes + bytes > this.maxQueueBytes) {
      buf.chunks.length = 0;
      buf.pendingBytes = 0;
      buf.nextOffset += bytes;
      buf.pendingStart = buf.nextOffset;
      this.onHighWater?.(streamId);
      return;
    }
    if (buf.chunks.length === 0) {
      buf.pendingStart = buf.nextOffset;
    }
    buf.chunks.push(text);
    buf.pendingBytes += bytes;
    buf.nextOffset += bytes;
    this.ensureTimer();
  }

  queuedBytes(streamId: string): number {
    return this.buffers.get(streamId)?.pendingBytes ?? 0;
  }

  flush(): void {
    this.readyStreamIds.length = 0;
    for (const [streamId, buf] of this.buffers) {
      if (buf.chunks.length > 0) {
        this.readyStreamIds.push(streamId);
      }
    }
    const readyCount = this.readyStreamIds.length;
    if (readyCount === 0) return;

    const deltas = new Array<DisplayDelta>(readyCount);
    for (let i = 0; i < readyCount; i++) {
      const streamId = this.readyStreamIds[i]!;
      const buf = this.buffers.get(streamId)!;
      const text = buf.chunks.length === 1 ? buf.chunks[0]! : buf.chunks.join('');
      deltas[i] = {
        streamId,
        byteStart: buf.pendingStart,
        text,
      };
      buf.chunks.length = 0;
      buf.pendingBytes = 0;
    }
    this.readyStreamIds.length = 0;
    this.batchSeq++;
    this.onBatch({ batch: this.batchSeq, deltas });
  }

  stop(): void {
    if (this.timer !== undefined) {
      this.timers.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private ensureTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = this.timers.setInterval(() => this.flush(), this.intervalMs);
  }
}
