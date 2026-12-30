const LIST_CACHE_MS = 5_000;

/** Keeps the last list `load` gave for a few seconds of typing. Calls that overlap share one load; a failed one is not kept. */
export function cachedList(
  load: () => Promise<readonly string[]>,
): () => Promise<readonly string[]> {
  let cache: { readonly at: number; readonly items: readonly string[] } | null = null;
  let loading: Promise<readonly string[]> | null = null;
  const read = async (): Promise<readonly string[]> => {
    try {
      // Started a moment later, so that even a load that throws at once is cleared after it was stored.
      const items = await Promise.resolve().then(load);
      cache = { at: Date.now(), items };
      return items;
    } finally {
      loading = null;
    }
  };
  return async () => {
    if (cache && Date.now() - cache.at < LIST_CACHE_MS) return cache.items;
    loading ??= read();
    return loading;
  };
}
