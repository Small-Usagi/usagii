import { createSyncedSignal } from '../../../lib/sync-signal';
import { spawnToast } from '../../../primitives/shared';

const [leaving, setLeaving] = createSyncedSignal<ReadonlySet<string>>(new Set());

/** Removed a moment ago: off the page, but Undo can still bring it back. Reactive. */
export const isBeingRemoved = (id: string): boolean => leaving().has(id);

/**
 * Takes a harness off the page with Undo in a toast, and removes it for real once that toast is gone, also when the
 * page was left by then. Closing the app before that removes nothing.
 */
export function removeWithUndo(options: {
  readonly id: string;
  readonly removed: string;
  readonly undo: string;
  readonly failed: string;
  readonly remove: () => Promise<void>;
}): void {
  const { id } = options;
  if (leaving().has(id)) return;
  const back = (): void => {
    setLeaving((prev) => new Set([...prev].filter((other) => other !== id)));
  };
  let undone = false;
  setLeaving((prev) => new Set(prev).add(id));
  spawnToast(
    'action',
    options.removed,
    options.undo,
    () => {
      undone = true;
      back();
    },
    () => {
      if (undone) return;
      void options
        .remove()
        .catch(() => spawnToast('error', options.failed))
        .finally(back);
    },
  );
}
