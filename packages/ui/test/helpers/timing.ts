/**
 * Shared async timing helpers for UI tests.
 */

/** Yields across `ticks` macrotask turns (`setTimeout(..., 0)`). */
export async function flushMacrotasks(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** Yields across `ticks` microtask turns (`Promise.resolve()`). */
export async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

/** Yields one macrotask turn (`setTimeout(..., 0)`). */
export function tick(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Polls `check()` across macrotask ticks until truthy or throws after `tries` attempts. */
export async function waitForCondition(check: () => boolean, tries = 50): Promise<void> {
  for (let i = 0; i < tries; i += 1) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('condition not reached');
}
