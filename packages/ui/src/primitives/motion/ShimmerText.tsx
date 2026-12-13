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
 */
export function ShimmerText(props: ShimmerTextProps): JSX.Element {
  return (
    <span class="ura-shimmer-text" data-shimmer={props.active ? 'true' : undefined}>
      {props.children}
    </span>
  );
}
