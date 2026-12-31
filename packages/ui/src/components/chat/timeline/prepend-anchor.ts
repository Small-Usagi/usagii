import { createEffect } from 'solid-js';
import type { HydratedTurn } from '../../../lib/chat-session';
import type { createVirtualizer } from '../../../primitives/virtual/createVirtualizer';

/**
 * Keeps what the reader is looking at in place when older turns are added above it. A feed that
 * follows its end (`followsTail`) stays there instead.
 */
export function createPrependAnchor(
  virtualizer: ReturnType<typeof createVirtualizer<HTMLElement, HTMLElement>>,
  feed: () => HTMLElement | undefined,
  turns: () => readonly HydratedTurn[],
  followsTail: () => boolean,
): void {
  let firstId: string | undefined;
  let lastSize = 0;
  let pending: { readonly turnId: string; readonly size: number } | undefined;
  createEffect(
    () => ({ ids: turns().map((turn) => turn.turnId), size: virtualizer.getTotalSize() }),
    ({ ids, size }) => {
      if (firstId !== undefined && ids[0] !== firstId) {
        pending = ids.includes(firstId) ? { turnId: firstId, size: lastSize } : undefined;
      }
      firstId = ids[0];
      lastSize = size;
      // The feed can only scroll further down once the taller list is laid out.
      if (!pending || size === pending.size) return;
      const start = virtualizer.measurementsCache[ids.indexOf(pending.turnId)]?.start;
      pending = undefined;
      const el = feed();
      if (el && start !== undefined && !followsTail()) el.scrollTop += start;
    },
  );
}
