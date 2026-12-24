import { type Accessor, createEffect, createMemo, createSignal, untrack } from 'solid-js';
import type { HydratedActivity } from '../../../lib/chat-session';
import { createPacedText } from '../../../primitives/motion';
import { cutActivityAtThought, joinThoughts, mergeLiveThought } from './thinking-steps';

/**
 * How long finished thinking stays readable before it folds and the reply starts. The last thinking can also arrive
 * just after the first reply text, so this is counted from whichever came last.
 */
const FOLD_DELAY_MS = 350;

export interface TurnPacingSource {
  readonly activity: Accessor<readonly HydratedActivity[]>;
  readonly thoughtText: Accessor<string>;
  readonly replyText: Accessor<string>;
  readonly open: Accessor<boolean>;
  /** Stop pacing and show everything: the user is needed, or the turn was cut short. */
  readonly instant: Accessor<boolean>;
}

export interface TurnPacing {
  /** Activity up to the thinking text shown so far. */
  readonly activity: Accessor<readonly HydratedActivity[]>;
  readonly thoughtText: Accessor<string>;
  /** The reply, empty until the thinking before it has been shown. */
  readonly replyText: Accessor<string>;
}

/** Keeps one turn in reading order: thinking at a steady speed, then the reply. */
export function createTurnPacing(source: TurnPacingSource): TurnPacing {
  const merged = createMemo(() => mergeLiveThought(source.activity(), source.thoughtText()));
  const thought = createMemo(() => joinThoughts(merged()));
  const [replyShown, setReplyShown] = createSignal(untrack(() => source.replyText().length > 0));
  // True until the reply may start; thinking that arrives in that time is still paced.
  const [held, setHeld] = createSignal(untrack(() => source.open() && !source.replyText()));
  const shown = createPacedText(thought, held, {
    ending: () => !source.open() || source.replyText().length > 0,
    instant: () => source.instant() || replyShown(),
  });
  const waiting = createMemo(() => shown() !== thought());
  createEffect(
    () => ({
      release: source.instant() || (source.replyText().length > 0 && !waiting()),
      delay: source.instant() || !thought() ? 0 : FOLD_DELAY_MS,
    }),
    ({ release, delay }) => {
      if (!release) return undefined;
      if (delay === 0) {
        setHeld(false);
        return undefined;
      }
      const timer = setTimeout(() => setHeld(false), delay);
      return () => clearTimeout(timer);
    },
  );
  // Once the reply is on screen, later thinking never hides it again.
  const replyText = createMemo<string>(() =>
    !replyShown() && !source.instant() && (waiting() || held()) ? '' : source.replyText(),
  );
  createEffect(
    () => replyText().length > 0,
    (visible) => {
      setReplyShown(visible);
    },
  );
  return {
    activity: createMemo(() =>
      waiting() ? cutActivityAtThought(merged(), shown().length) : merged(),
    ),
    thoughtText: shown,
    replyText,
  };
}
