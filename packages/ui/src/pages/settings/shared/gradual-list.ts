import { type Accessor, createEffect, createSignal } from 'solid-js';

/** Enough to fill the page at once. */
const FIRST = 24;
const STEP = 12;
const PAUSE_MS = 16;

/**
 * The first items at once and the rest a few at a time, so a page with hundreds of cards opens without a stall.
 * Starts over when `key` changes, e.g. on another search.
 */
export function createGradualList<T>(
  items: Accessor<readonly T[]>,
  key: Accessor<unknown>,
): Accessor<readonly T[]> {
  const [shown, setShown] = createSignal({ key: undefined as unknown, count: FIRST });
  const isNew = (): boolean => shown().key !== key();
  const count = (): number => (isNew() ? FIRST : shown().count);
  createEffect(
    () => ({
      key: key(),
      isNew: isNew(),
      count: count(),
      waiting: count() < items().length,
    }),
    (now) => {
      // Kept also when everything fits, or going back to an earlier key would show all of its items at once.
      if (now.isNew) {
        setShown({ key: now.key, count: FIRST });
        return;
      }
      if (!now.waiting) return;
      const timer = setTimeout(() => setShown({ key: now.key, count: now.count + STEP }), PAUSE_MS);
      return () => clearTimeout(timer);
    },
  );
  return () => items().slice(0, count());
}
