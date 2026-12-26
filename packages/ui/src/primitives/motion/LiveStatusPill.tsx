import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import { BounceDots } from './BounceDots';
import { ShimmerText } from './ShimmerText';

/** Props for {@link LiveStatusPill}. */
export interface LiveStatusPillProps {
  /** Whether the status indicator is actively animating. */
  readonly active?: boolean;
  /** Short live status label, e.g. "{Model} is chewing on it". */
  readonly label: string;
  readonly class?: string;
}

/**
 * Compact pill-shaped live activity status row combining {@link BounceDots} with {@link ShimmerText}.
 *
 * @primitive LiveStatusPill
 * @invariants
 * - Uses `9999px` pill geometry (`--ura-radius-pill`) on `--ura-element-fill-rest` with a hairline `--ura-border-subtle` edge.
 * - Announces live status updates politely via `role="status"` and `aria-live="polite"`.
 * - Stops both dot bounce and text shimmer when `active` is `false` or under reduced motion.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `components/chat/Timeline.tsx`, `components/chat/SideChatPane.tsx`, future subagent and background task status strips
 */
export function LiveStatusPill(props: LiveStatusPillProps): JSX.Element {
  const isActive = (): boolean => props.active !== false;

  return (
    <div
      role="status"
      aria-live="polite"
      data-live-status-pill="true"
      data-active={isActive() ? 'true' : 'false'}
      class={cn('ura-live-status-pill', props.class)}
    >
      <BounceDots active={isActive()} />
      <span class="ura-live-status-label">
        <ShimmerText active={isActive()}>{props.label}</ShimmerText>
      </span>
    </div>
  );
}
