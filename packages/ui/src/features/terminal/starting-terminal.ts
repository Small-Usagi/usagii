import { createSyncedSignal } from '../../lib/sync-signal';

type Opening = Promise<string | null>;

/** Each project's own terminal while it starts, so that whoever asks for one there meanwhile gets the same one. */
export function createStartingTerminal() {
  const [starting, setStarting] = createSyncedSignal<ReadonlyMap<string | null, Opening>>(
    new Map(),
  );
  return {
    /** The one starting in `root`, if any. Reactive. */
    in: (root: string | null): Opening | null => starting().get(root) ?? null,
    track(root: string | null, opening: Opening): Opening {
      const mine: Opening = opening.finally(() => {
        if (starting().get(root) !== mine) return;
        setStarting((prev) => new Map([...prev].filter(([key]) => key !== root)));
      });
      setStarting((prev) => new Map([...prev, [root, mine]]));
      return mine;
    },
  };
}
