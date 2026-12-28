import type { JSX } from '@solidjs/web';
import { createEffect, createSignal } from 'solid-js';
import { cn } from '../../lib/cn';
import { createLayoutMotionGate } from '../motion/animate';

/** Props for {@link FadeTruncate}. */
export interface FadeTruncateProps {
  readonly text: string;
  readonly title?: string;
  readonly class?: string;
}

/**
 * @primitive FadeTruncate
 * @invariants
 * - Single-line text that fades out at its end when it does not fit; text that fits is never faded.
 * - The text stays whole in the DOM, so its natural width sizes content-hugging tabs.
 * - Measuring waits while a layout motion runs and happens once afterwards (`createLayoutMotionGate`).
 * - Domain-free: zero `features/*` or `adapters/*` imports.
 * @consumers `<PaneTabBar />`, `<BrowserTabStrip />`
 */
export function FadeTruncate(props: FadeTruncateProps): JSX.Element {
  const [hostEl, setHostEl] = createSignal<HTMLSpanElement>();
  const [clipped, setClipped] = createSignal(false);

  createEffect(
    () => [hostEl(), props.text] as const,
    ([host]) => {
      if (!host) return;
      const measure = (): void => {
        setClipped(host.scrollWidth > host.clientWidth + 1);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const gate = createLayoutMotionGate(measure);
      const observer = new ResizeObserver(() => gate.request());
      observer.observe(host);
      return () => {
        observer.disconnect();
        gate.dispose();
      };
    },
  );

  return (
    <span
      ref={setHostEl}
      data-clipped={clipped() ? 'true' : undefined}
      title={props.title ?? props.text}
      class={cn('ura-fade-truncate', props.class)}
    >
      {props.text}
    </span>
  );
}
