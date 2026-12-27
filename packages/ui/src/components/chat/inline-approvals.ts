import { createContext } from 'solid-js';
import { createSyncedSignal } from '../../lib/sync-signal';
import { ACCORDION_OPEN_DURATION_MS } from '../../primitives/motion';

export interface InlineApprovals {
  /** Whether the request's own card, beside its tool call, has its buttons on screen. */
  readonly onScreen: (requestId: string) => boolean;
  readonly report: (requestId: string, onScreen: boolean) => void;
  readonly dispose: () => void;
}

/**
 * Which approval requests the reader can already answer in the conversation. The rest are docked on the composer.
 * A card counts as gone only after an accordion's length, so one that is opening or redrawn never flashes the dock.
 */
export function createInlineApprovals(): InlineApprovals {
  const [shown, setShown] = createSyncedSignal<ReadonlySet<string>>(new Set());
  const leaving = new Map<string, ReturnType<typeof setTimeout>>();
  const stay = (requestId: string): void => {
    clearTimeout(leaving.get(requestId));
    leaving.delete(requestId);
  };
  return {
    onScreen: (requestId) => shown().has(requestId),
    report(requestId, onScreen) {
      stay(requestId);
      if (onScreen) {
        if (!shown().has(requestId)) setShown((prev) => new Set(prev).add(requestId));
        return;
      }
      leaving.set(
        requestId,
        setTimeout(() => {
          leaving.delete(requestId);
          setShown((prev) => new Set([...prev].filter((id) => id !== requestId)));
        }, ACCORDION_OPEN_DURATION_MS),
      );
    },
    dispose() {
      for (const requestId of [...leaving.keys()]) stay(requestId);
    },
  };
}

export const InlineApprovalsContext = createContext<InlineApprovals | null>(null);
