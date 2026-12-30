/**
 * @primitive KeyedMutex (`packages/engine/src/checkpoints/worktree-mutex.ts`)
 * @invariants
 * - Work for one key runs strictly one after another in call order; different keys never wait for
 *   each other. A rejection reaches its own caller only and never blocks the next in line.
 * - Not re-entrant: work must not wait for the same key again.
 * - A key is forgotten once nothing waits for it, so the map does not grow.
 * @consumers `CheckpointManager` (snapshots and restores per `canonicalWorktreeKey`),
 *   `packages/engine/test/snapshot-capture.test.ts`
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
