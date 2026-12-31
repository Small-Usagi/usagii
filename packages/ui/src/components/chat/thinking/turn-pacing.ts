import { type Accessor, createMemo } from 'solid-js';
import type { HydratedActivity } from '../../../lib/chat-session';
import { createPacedText } from '../../../primitives/motion';
import { finishSentences } from './finish-sentences';
import { cutAtText, joinText, splitReply, withLiveText } from './turn-text';

export interface TurnPacingSource {
  readonly activity: Accessor<readonly HydratedActivity[]>;
  readonly thoughtText: Accessor<string>;
  readonly replyText: Accessor<string>;
  readonly open: Accessor<boolean>;
  /** Stop pacing and show everything: the user is needed, or the turn was cut short. */
  readonly instant: Accessor<boolean>;
}

export interface TurnPacing {
  /** What the turn did up to the text shown so far, without the reply. Items that did not change stay the same object. */
  readonly activity: Accessor<readonly HydratedActivity[]>;
  /** The message at the end, empty while the agent is still working towards it. */
  readonly replyText: Accessor<string>;
  /** Still working, or still showing the last of the text. */
  readonly live: Accessor<boolean>;
}

const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b));

/** Copies of the items, out of the store they live in, reusing the copy of an item that did not change. */
function copyItems(
  before: readonly HydratedActivity[],
  items: readonly HydratedActivity[],
): readonly HydratedActivity[] {
  let changed = before.length !== items.length;
  const next = items.map((item, index) => {
    const copy = { ...item };
    const old = before[index];
    if (old && old.id === copy.id) {
      const keys = new Set([...Object.keys(old), ...Object.keys(copy)]) as Set<keyof typeof copy>;
      if ([...keys].every((key) => sameValue(old[key as keyof typeof old], copy[key]))) return old;
    }
    changed = true;
    return copy;
  });
  return changed ? next : before;
}

/** Shows one turn in the order it happened, with all of its text growing at one steady speed. */
export function createTurnPacing(source: TurnPacingSource): TurnPacing {
  const saved = createMemo<readonly HydratedActivity[]>((before) =>
    copyItems(before ?? [], source.activity()),
  );
  const flow = createMemo(() =>
    finishSentences(withLiveText(saved(), source.thoughtText(), source.replyText())),
  );
  const text = createMemo(() => joinText(flow()));
  const shown = createPacedText(text, source.open, {
    // A tool call is waiting behind the text.
    ending: () => flow().at(-1)?.kind === 'tool',
    instant: source.instant,
  });
  const revealing = createMemo(() => shown() !== text());
  const live = createMemo(() => source.open() || revealing());
  const parts = createMemo(() =>
    splitReply(revealing() ? cutAtText(flow(), shown().length) : flow(), !live()),
  );
  const activity = createMemo<readonly HydratedActivity[]>((before) => {
    const { work } = parts();
    return before?.length === work.length && before.every((item, index) => item === work[index])
      ? before
      : work;
  });
  return { activity, replyText: createMemo(() => parts().reply), live };
}
