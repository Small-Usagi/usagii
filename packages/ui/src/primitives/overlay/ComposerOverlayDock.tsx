import type { JSX } from '@solidjs/web';
import { createEffect, createSignal } from 'solid-js';

export interface ComposerOverlayDockProps {
  /** Floats over the feed. A blank session keeps it in the normal flow, centred. */
  readonly overlay: boolean;
  /** The dock's height, so the feed can keep that much clear at the tail. */
  readonly onHeight: (px: number) => void;
  readonly children: JSX.Element;
}

/**
 * @primitive ComposerOverlayDock
 * @invariants
 * - Reports its own height. The feed reserves that much at the tail, so the last line stays above the composer.
 * - With `overlay`, it floats at the bottom of the chat and lets pointer events through, except on `.ura-chat-composer > *` and `.ura-chat-jump-btn`, and never establishes a Chromium backdrop-filter root.
 * - A blank session (`overlay` false) stays in normal flow. Blur is never animated.
 * @consumers `ChatWorkspace`
 */
export function ComposerOverlayDock(props: ComposerOverlayDockProps): JSX.Element {
  const [el, setEl] = createSignal<HTMLDivElement>();
  createEffect(
    () => ({ node: el(), onHeight: props.onHeight }),
    ({ node, onHeight }) => {
      if (!node || typeof ResizeObserver !== 'function') return undefined;
      const report = () => onHeight(Math.ceil(node.getBoundingClientRect().height));
      report();
      const observer = new ResizeObserver(report);
      observer.observe(node);
      return () => observer.disconnect();
    },
  );
  return (
    <div
      ref={setEl}
      class="ura-composer-overlay"
      data-chat-composer-slot="true"
      data-overlay={props.overlay ? 'true' : 'false'}
    >
      {props.children}
    </div>
  );
}
