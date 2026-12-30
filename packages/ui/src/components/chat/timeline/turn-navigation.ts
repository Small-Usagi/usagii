import { createEffect, createSignal, untrack } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';
import { isInstantMotion } from '../../../primitives/motion';
import type { createVirtualizer } from '../../../primitives/virtual/createVirtualizer';

/** How far under the feed's top edge the reading line is: just past the start of a turn that was jumped to. */
const READING_LINE_PX = 48;

/** Which turn is on screen, for the prompt navigator, and the way to another one (also `jumpToTurn`). */
export function createTurnNavigation(
  virtualizer: ReturnType<typeof createVirtualizer<HTMLElement, HTMLElement>>,
  feed: () => HTMLElement | undefined,
  chat: { readonly session: Partial<Pick<ChatSession, 'turnJump' | 'activeThread'>> },
): {
  readonly current: () => number;
  /** Call on every scroll of the feed. */
  readonly update: () => void;
  readonly jumpTo: (index: number) => void;
} {
  const count = (): number => virtualizer.options.count;
  const [current, setCurrent] = createSignal(-1);
  const find = (last: number): number => {
    const el = feed();
    // At the end the last turn may be too short to reach the reading line.
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight <= 24) return last;
    return virtualizer.getVirtualItemForOffset(el.scrollTop + READING_LINE_PX)?.index ?? last;
  };
  createEffect(
    () => ({ last: count() - 1, size: virtualizer.getTotalSize() }),
    ({ last }) => {
      setCurrent(find(last));
    },
  );
  const jumpTo = (index: number): void =>
    virtualizer.scrollToIndex(index, {
      align: 'start',
      behavior: isInstantMotion() ? 'auto' : 'smooth',
    });
  // A chat that opens later must not follow a jump that is over.
  let seen = untrack(() => chat.session.turnJump?.());
  createEffect(
    () => chat.session.turnJump?.(),
    (jump) => {
      if (!jump || jump === seen) return;
      seen = jump;
      const turns = untrack(() => chat.session.activeThread?.()?.turns) ?? [];
      const index = turns.findIndex((turn) => turn.turnId === jump.turnId);
      if (index >= 0) jumpTo(index);
    },
  );
  return {
    current,
    update: () => setCurrent(find(untrack(count) - 1)),
    jumpTo,
  };
}
