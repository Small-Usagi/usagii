import { createSyncedSignal } from './sync-signal';

export interface AsyncEntry<V> {
  readonly status: 'loading' | 'ready' | 'error';
  readonly value?: V;
}

export interface AsyncLru<V> {
  /** Reactive read; never starts a load. */
  readonly read: (key: string) => AsyncEntry<V> | undefined;
  /** Starts the load unless the value is here or on its way; a failed one is tried again. */
  readonly load: (key: string, fetcher: () => Promise<V>) => Promise<void>;
}

/**
 * @primitive createAsyncLru
 * @invariants
 * - One request per key: a hover prefetch and the click after it share the same promise.
 * - Keeps the `max` most recently loaded entries and never evicts one that is still loading.
 * - Only for values that cannot change under their key (Git objects by id); there is no expiry.
 * @consumers `createGitHistoryStore`
 */
export function createAsyncLru<V>(max: number): AsyncLru<V> {
  const entries = new Map<string, { entry: AsyncEntry<V>; promise: Promise<void> }>();
  const [epoch, setEpoch] = createSyncedSignal(0);
  const changed = (): void => {
    setEpoch((n) => n + 1);
  };

  return {
    read(key) {
      epoch();
      return entries.get(key)?.entry;
    },
    load(key, fetcher) {
      const hit = entries.get(key);
      if (hit && hit.entry.status !== 'error') {
        entries.delete(key);
        entries.set(key, hit);
        return hit.promise;
      }
      const slot = { entry: { status: 'loading' } as AsyncEntry<V>, promise: Promise.resolve() };
      entries.delete(key);
      entries.set(key, slot);
      const evict = (): void => {
        for (const [oldKey, old] of entries) {
          if (entries.size <= max) break;
          if (old !== slot && old.entry.status !== 'loading') entries.delete(oldKey);
        }
        changed();
      };
      slot.promise = fetcher().then(
        (value) => {
          slot.entry = { status: 'ready', value };
          evict();
        },
        () => {
          slot.entry = { status: 'error' };
          evict();
        },
      );
      changed();
      return slot.promise;
    },
  };
}
