import { terminateProcessTree } from '../acp/transport/process-tree';

/** Combined stdout + stderr ceiling for short-lived helper subprocesses. */
export const MAX_SUBPROCESS_OUTPUT_BYTES = 2 * 1024 * 1024;

/** Thrown when a child writes more than its combined stdout + stderr ceiling. */
export class OutputLimitExceededError extends Error {
  readonly maxBytes: number;

  constructor(label: string, maxBytes: number) {
    super(`${label} exceeded the ${maxBytes}-byte output limit`);
    this.name = 'OutputLimitExceededError';
    this.maxBytes = maxBytes;
  }
}

export interface BoundedCommandOptions {
  /** Complete child environment. Required, so no caller inherits `process.env` by omission. */
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  /** Prefix of the timeout and overflow messages. */
  readonly label: string;
  readonly cwd?: string;
  readonly maxBytes?: number;
}

export interface BoundedCommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * @primitive readBoundedStreams
 * @invariants Drains every stream concurrently (a full pipe never deadlocks the child) and decodes
 * each as UTF-8. All streams share one `maxBytes` budget; the first chunk past it calls
 * `onOverflow` once, cancels every reader and rejects with `OutputLimitExceededError`, so at most
 * `maxBytes` plus one chunk is ever held.
 * @consumers `runBoundedCommand`, `packages/engine/test/bounded-output.test.ts`
 */
export async function readBoundedStreams(
  streams: readonly ReadableStream<Uint8Array>[],
  options: {
    readonly maxBytes: number;
    readonly label: string;
    readonly onOverflow: () => void;
  },
): Promise<string[]> {
  const readers = streams.map((stream) => stream.getReader());
  let total = 0;
  let overflowed = false;
  const drain = async (reader: (typeof readers)[number]): Promise<string> => {
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done || overflowed) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        overflowed = true;
        options.onOverflow();
        for (const other of readers) void other.cancel().catch(() => undefined);
        throw new OutputLimitExceededError(options.label, options.maxBytes);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  };
  return Promise.all(readers.map(drain));
}

/**
 * @primitive runBoundedCommand
 * @invariants Runs argv directly (no shell) with `windowsHide` and exactly the `env` it is given.
 * Kills the process tree and rejects on `timeoutMs` or when stdout + stderr pass `maxBytes`
 * (default `MAX_SUBPROCESS_OUTPUT_BYTES`, 2 MiB). A non-zero exit resolves; callers inspect
 * `exitCode`.
 * @consumers `AgentBrowserDriver` and `ToolManager` (default command runners),
 * `packages/engine/test/bounded-output.test.ts`
 */
export async function runBoundedCommand(
  cmd: readonly string[],
  options: BoundedCommandOptions,
): Promise<BoundedCommandOutput> {
  const proc = Bun.spawn([...cmd], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: options.env,
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  const kill = (): void => {
    void terminateProcessTree(proc.pid).catch(() => undefined);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      kill();
      reject(new Error(`${options.label} timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs);
  });
  const output = readBoundedStreams([proc.stdout, proc.stderr], {
    maxBytes: options.maxBytes ?? MAX_SUBPROCESS_OUTPUT_BYTES,
    label: options.label,
    onOverflow: kill,
  });
  void output.catch(() => undefined);
  try {
    const [exitCode, [stdout = '', stderr = '']] = await Promise.race([
      Promise.all([proc.exited, output]),
      timeout,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
