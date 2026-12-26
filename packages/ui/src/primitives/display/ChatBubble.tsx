import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';

/** Which side of the transcript the bubble sits on; its tail corner faces that side. */
export type ChatBubbleSide = 'end' | 'start';

/** Props for {@link ChatBubble}. */
export interface ChatBubbleProps {
  /** `end` (default) for the person's own messages, `start` for the other speaker. */
  readonly side?: ChatBubbleSide;
  /**
   * Draws the speech-bubble tail: the bottom corner on `side` is tightened to `--ura-chat-tail-corner`.
   * Default `true`. Turn it off for a bubble whose outline is drawn by `<DashedOutline />`, which
   * needs one radius on every corner.
   */
  readonly tail?: boolean;
  readonly class?: string;
  /** Pass-through for passage selection (`data-passage-message`) and focus targets. */
  readonly 'data-passage-message'?: string;
  readonly tabindex?: number;
  readonly ref?: (el: HTMLDivElement) => void;
  readonly children?: JSX.Element;
}

/**
 * @primitive ChatBubble
 * @invariants
 * - The one message bubble of the transcript (`.ura-chat-bubble`): `--ura-bg-subtle` fill, hairline
 *   `--ura-border-subtle` border, `--ura-chat-corner` (16px) corners, chat body type, wrapping long words.
 * - Speech-bubble tail: with `tail` (default) the bottom corner on `side` drops to `--ura-chat-tail-corner`
 *   (4px), so the bubble points at its speaker; logical corners keep it right in RTL.
 * - Layout (alignment, max width, meta row) stays with the caller; the bubble only owns its surface.
 * - Zero `features/*` imports; class merging through `cn()`.
 * @consumers `UserPromptBubble`, `PendingSteersList` (no tail, dashed outline), `SideChatPane`
 */
export function ChatBubble(props: ChatBubbleProps): JSX.Element {
  return (
    <div
      ref={props.ref}
      data-passage-message={props['data-passage-message']}
      tabindex={props.tabindex}
      data-side={props.side ?? 'end'}
      data-tail={props.tail === false ? 'false' : 'true'}
      class={cn('ura-chat-bubble', props.class)}
    >
      {props.children}
    </div>
  );
}
