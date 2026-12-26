import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';

/** Props for {@link BounceDots}. */
export interface BounceDotsProps {
  /** Whether the dots actively bounce in place. When false they render calm and static. */
  readonly active?: boolean;
  readonly class?: string;
}

/**
 * Three-dot in-place squash-and-stretch bouncing activity indicator.
 * Each dot compresses on anticipation, stretches vertically on launch, hangs briefly at the apex,
 * and squashes softly on landing without translating horizontally.
 *
 * @primitive BounceDots
 * @invariants
 * - Pure CSS keyframes (`.ura-bounce-dots`, `.ura-bounce-dot`) using `--ura-*` tokens only; zero timers or JS animation frames.
 * - Dots bounce strictly in place (`translateY` + `scaleX`/`scaleY` anchored at `center bottom`) with staggered phase offsets.
 * - Respects `[data-reduced-motion="true"]`, `[data-instant-motion="true"]`, and `prefers-reduced-motion: reduce`, falling back to three calm static dots.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `<LiveStatusPill />`, main chat `<Timeline />`, `<SideChatPane />`, future subagent/background activity pills
 */
export function BounceDots(props: BounceDotsProps): JSX.Element {
  const isActive = (): boolean => props.active !== false;

  return (
    <span
      class={cn('ura-bounce-dots', props.class)}
      data-active={isActive() ? 'true' : 'false'}
      aria-hidden="true"
    >
      <span class="ura-bounce-dot" />
      <span class="ura-bounce-dot" />
      <span class="ura-bounce-dot" />
    </span>
  );
}
