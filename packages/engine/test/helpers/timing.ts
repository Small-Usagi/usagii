import type { DurableChatService } from '../../src/turns/durable-chat';

export interface WaitForOptions {
  /** Maximum time to wait before throwing, in milliseconds. Defaults to `5_000`. */
  readonly timeoutMs?: number;
  /** Polling interval in milliseconds. Defaults to `10`. */
  readonly intervalMs?: number;
  /** Optional label included in the timeout error message. */
  readonly label?: string;
}

export interface WaitIdleOptions {
  /** Maximum time to wait before throwing, in milliseconds. Defaults to `5_000`. */
  readonly timeoutMs?: number;
  /** Polling interval in milliseconds. Defaults to `10`. */
  readonly intervalMs?: number;
  /** Optional extra sleep in milliseconds after active turns reach 0. */
  readonly settleMs?: number;
}

/** Yields to the macrotask queue (default `0ms`), draining pending microtasks and immediate timers. */
export function settle(ms = 0): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Drains a fixed number of microtask turns without yielding to the macrotask queue. */
export async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

/** Polls a boolean predicate until it returns `true` or throws on timeout. */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  options: number | WaitForOptions = {},
): Promise<void> {
  const {
    timeoutMs = 5_000,
    intervalMs = 10,
    label,
  } = typeof options === 'number' ? { timeoutMs: options } : options;
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(label ? `timed out: ${label}` : 'waitFor timed out');
    }
    await Bun.sleep(intervalMs);
  }
}

/** Polls a probe function until it returns a defined value, or throws on timeout. */
export async function waitForValue<T>(
  probe: () => T | undefined | Promise<T | undefined>,
  options: number | WaitForOptions = {},
): Promise<T> {
  const {
    timeoutMs = 5_000,
    intervalMs = 10,
    label,
  } = typeof options === 'number' ? { timeoutMs: options } : options;
  const start = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error(label ? `timed out: ${label}` : 'waitForValue timed out');
    }
    await Bun.sleep(intervalMs);
  }
}

/** Waits until a `DurableChatService` has zero active turns. */
export async function waitIdle(
  chat: DurableChatService,
  options: number | WaitIdleOptions = {},
): Promise<void> {
  const {
    timeoutMs = 5_000,
    intervalMs = 10,
    settleMs = 0,
  } = typeof options === 'number' ? { timeoutMs: options } : options;
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  await waitFor(() => internals.activeTurns.size === 0, {
    timeoutMs,
    intervalMs,
    label: 'waitIdle',
  });
  if (settleMs > 0) {
    await settle(settleMs);
  }
}
