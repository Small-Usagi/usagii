import { createSyncedSignal } from '../../lib/sync-signal';

/** A project's own terminal while it starts, so that whoever asks for one there meanwhile gets the same one. */
export function createStartingTerminal() {
  const [starting, setStarting] = createSyncedSignal<{
    readonly root: string | null;
    readonly done: Promise<string | null>;
  } | null>(null);
  return {
    /** The one starting in `root`, if any. Reactive. */
    in: (root: string | null): Promise<string | null> | null => {
      const one = starting();
      return one?.root === root ? one.done : null;
    },
    track(root: string | null, opening: Promise<string | null>): Promise<string | null> {
      const mine = {
        root,
        done: opening.finally(() => {
          if (starting() === mine) setStarting(null);
        }),
      };
      setStarting(mine);
      return mine.done;
    },
  };
}
