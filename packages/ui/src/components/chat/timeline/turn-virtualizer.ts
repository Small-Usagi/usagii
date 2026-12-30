import { createMemo } from 'solid-js';
import type { HydratedTurn } from '../../../lib/chat-session';
import { createVirtualizer } from '../../../primitives/virtual';
import {
  observeTimelineElementRect,
  VIRTUAL_ESTIMATED_TURN_HEIGHT,
  VIRTUAL_OVERSCAN,
  VIRTUAL_ROW_GAP,
  VIRTUAL_VIEWPORT_FALLBACK_HEIGHT,
  VIRTUAL_VIEWPORT_FALLBACK_WIDTH,
} from './virtual-viewport';

/** The rows of a chat, one for each turn. A chat that opens while it follows its end builds its newest turns first. */
export function createTurnVirtualizer(chat: {
  readonly turns: () => readonly HydratedTurn[];
  readonly threadId: () => string | null;
  readonly feed: () => HTMLElement | undefined;
  readonly followsEnd: () => boolean;
}) {
  const turnIds = createMemo(() => chat.turns().map((turn) => turn.turnId), {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  // The virtualizer keeps its rows for as long as the count and this function stay the same, so other turns
  // need another function even when there are as many of them.
  const itemKey = createMemo(() => {
    const ids = turnIds();
    return (index: number): string | number => ids[index] ?? index;
  });
  return createVirtualizer<HTMLElement, HTMLElement>({
    get count() {
      return turnIds().length;
    },
    get getItemKey() {
      return itemKey();
    },
    get listKey() {
      return turnIds().length > 0 ? chat.threadId() : null;
    },
    get startAtEnd() {
      return chat.followsEnd();
    },
    getScrollElement: () => chat.feed() ?? null,
    estimateSize: () => VIRTUAL_ESTIMATED_TURN_HEIGHT,
    gap: VIRTUAL_ROW_GAP,
    overscan: VIRTUAL_OVERSCAN,
    initialRect: {
      width: VIRTUAL_VIEWPORT_FALLBACK_WIDTH,
      height: VIRTUAL_VIEWPORT_FALLBACK_HEIGHT,
    },
    measureElement: (element) => {
      const measured = element.getBoundingClientRect().height;
      return measured > 0 ? measured : VIRTUAL_ESTIMATED_TURN_HEIGHT;
    },
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement;
      if (!element) return;
      return observeTimelineElementRect(element, cb);
    },
  });
}
