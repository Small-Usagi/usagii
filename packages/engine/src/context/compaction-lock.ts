/**
 * @primitive CompactionLock
 * @invariants
 * - One compaction per chat at a time: `run` answers `busy` while another holds the chat.
 * - The check after each reply holds the chat too, but only until it has decided. `run` waits for that decision, so
 *   Compact pressed right after a reply compacts instead of being refused.
 * - Once a check starts compacting, `run` answers `busy` at once and does not wait for the summary.
 * @consumers `BackgroundCompactor`, `packages/engine/test/compaction-lock.test.ts`
 */
export class CompactionLock<T> {
  private readonly held = new Set<string>();
  private readonly checks = new Map<string, Promise<void>>();

  constructor(private readonly busy: T) {}

  /** What the user asked for. */
  async run(threadId: string, work: () => Promise<T>): Promise<T> {
    await this.checks.get(threadId);
    return this.hold(threadId, work);
  }

  /** The automatic check; `work` calls `starting` once it goes on to compact. */
  async check(threadId: string, work: (starting: () => void) => Promise<T>): Promise<T> {
    if (this.held.has(threadId)) return this.busy;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.checks.set(threadId, promise);
    try {
      return await this.hold(threadId, () => work(resolve));
    } finally {
      this.checks.delete(threadId);
      resolve();
    }
  }

  private async hold(threadId: string, work: () => Promise<T>): Promise<T> {
    if (this.held.has(threadId)) return this.busy;
    this.held.add(threadId);
    try {
      return await work();
    } finally {
      this.held.delete(threadId);
    }
  }
}
