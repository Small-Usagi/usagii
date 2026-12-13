import type { JSX } from '@solidjs/web';

/** Props for {@link ShimmerText}. */
export interface ShimmerTextProps {
  /** Whether the shimmer runs. When false the text renders in its usual colour. */
  readonly active: boolean;
  readonly children: JSX.Element;
}

/**
 * Text with the app's one "still working" shimmer: a soft highlight that sweeps left to right
 * across muted text while `active` is true. Use it for short live labels such as "Thinking…",
 * a running tool call or "Compacting…", never for body copy. The sweep stops under reduced
 * motion and the text shows in its usual colour.
 *
 * Markup that already has its own span can opt in with `class="ura-shimmer-text"` and
 * `data-shimmer="true"` instead.
 *
 * @primitive ShimmerText
 * @invariants Renders one inline `<span class="ura-shimmer-text">` around its children and sets
 * `data-shimmer="true"` only while `active`; the sweep is CSS only (no timers, no layout change),
 * so turning it on or off never moves the text. Reduced motion (app setting or OS) stops the
 * sweep. No `features/*` imports.
 * @consumers `components/chat/thinking/ThinkingBlock.tsx`, `components/chat/Composer.tsx`,
 * `components/chat/composer/ComposerPlanDock.tsx`, `components/chat/Timeline.tsx` (class opt-in),
 * `features/subagents/SubagentInspectorCard.tsx`, `features/explorer/FileExplorerPane.tsx`,
 * `features/genui/GenUiSkeleton.tsx`
 */
export function ShimmerText(props: ShimmerTextProps): JSX.Element {
  return (
    <span class="ura-shimmer-text" data-shimmer={props.active ? 'true' : undefined}>
      {props.children}
    </span>
  );
}
