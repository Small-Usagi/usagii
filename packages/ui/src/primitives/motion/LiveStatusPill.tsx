import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { BounceDots } from './BounceDots';
import { OrbitalIconSpinner } from './OrbitalIconSpinner';
import { ShimmerText } from './ShimmerText';

/** Props for {@link LiveStatusPill}. */
export interface LiveStatusPillProps {
  /** Whether the status indicator is actively animating. */
  readonly active?: boolean;
  /** Short live status label, e.g. "{Model} is chewing on it". */
  readonly label: string;
  /** Drawn inside a turning orbit, such as the provider's logo; bouncing dots without it. */
  readonly icon?: JSX.Element;
  readonly class?: string;
}

/**
 * Compact pill-shaped live activity status row combining {@link BounceDots}, or an icon in an
 * {@link OrbitalIconSpinner}, with {@link ShimmerText}.
 *
 * @primitive LiveStatusPill
 * @invariants
 * - Uses `9999px` pill geometry (`--ura-radius-pill`) on `--ura-element-fill-rest` with an `--ura-edge-container` edge; inside `<ComposerOverlayDock overlay>` matches the composer shell's frosted glass tokens (`--ura-glass-floating-*`, `--ura-border-subtle`).
 * - Announces live status updates politely via `role="status"` and `aria-live="polite"`.
 * - Stops both dot bounce and text shimmer when `active` is `false` or under reduced motion.
 * - Zero `features/*`, `adapters/*`, or domain schema imports.
 * @consumers `ComposerStatus` (main chat and side chat), future subagent and background task status strips
 */
export function LiveStatusPill(props: LiveStatusPillProps): JSX.Element {
  const isActive = (): boolean => props.active !== false;

  return (
    <div
      role="status"
      aria-live="polite"
      data-live-status-pill="true"
      data-active={isActive() ? 'true' : 'false'}
      data-icon={props.icon ? 'true' : undefined}
      class={cn('ura-live-status-pill', props.class)}
    >
      <Show when={props.icon} fallback={<BounceDots active={isActive()} />}>
        <OrbitalIconSpinner active={isActive()}>{props.icon}</OrbitalIconSpinner>
      </Show>
      <span class="ura-live-status-label">
        <ShimmerText active={isActive()}>{props.label}</ShimmerText>
      </span>
    </div>
  );
}
