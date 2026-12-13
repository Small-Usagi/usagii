import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  BLOOM_CLOSE_DURATION_MS,
  BLOOM_CLOSE_EASE,
  type MotionHandle,
  motionAnimate,
  Presence,
} from '../motion';

/** Props for {@link StickyActionBar}. */
export interface StickyActionBarProps {
  /** Whether the sticky floating pill bar is shown; toggling it runs the rise-in / sink-out motion. */
  readonly visible: boolean;
  /** Short status copy on the left (e.g. "Unsaved changes" or "2 review comments"). */
  readonly label: string;
  /** Accessible landmark label; defaults to {@link label}. */
  readonly ariaLabel?: string;
  /** Leading accent status dot (defaults to `true`). */
  readonly showDot?: boolean;
  /** Hug content width (`width: fit-content`) instead of filling up to 640px. */
  readonly compact?: boolean;
  /** Trailing action controls (e.g. Discard/Save or Clear/Send pills). */
  readonly actions: JSX.Element;
}

/** Where the bar starts its rise and ends its sink: a little low and a touch small. */
const BAR_REST_TRANSFORM = 'translateY(14px) scale(0.96)';
const BAR_EXIT_TRANSFORM = 'translateY(10px) scale(0.98)';

/** The glass pill itself moves, so its `backdrop-filter` never sits under a fading ancestor. */
function barOf(wrap: HTMLElement): HTMLElement {
  return wrap.querySelector<HTMLElement>('.ura-sticky-save-bar') ?? wrap;
}

/** Rise-in on the `popover` spring: the same crisp overshoot as popovers, from the bar's dock edge. */
function riseIn(wrap: HTMLElement): MotionHandle {
  return motionAnimate(
    barOf(wrap),
    { opacity: [0, 1], transform: [BAR_REST_TRANSFORM, 'translateY(0px) scale(1)'] },
    { spring: 'popover', interruptFromCurrent: true },
  );
}

/** Sink-out on the bloom close curve (225ms accelerate), kept until the retained root unmounts. */
function sinkOut(wrap: HTMLElement): MotionHandle {
  return motionAnimate(
    barOf(wrap),
    { opacity: [1, 0], transform: ['translateY(0px) scale(1)', BAR_EXIT_TRANSFORM] },
    {
      duration: BLOOM_CLOSE_DURATION_MS / 1000,
      ease: BLOOM_CLOSE_EASE,
      settle: 'keep',
      interruptFromCurrent: true,
    },
  );
}

/**
 * @primitive StickyActionBar
 * @invariants
 * - Sticky bottom frosted pill bar inside a scrolling body (`position: sticky`, never
 *   `position: fixed; inset: 0`), so actions stay reachable without stealing viewport layout or
 *   clipping over modals. Callers put their own buttons in `actions` (Discard/Save, Clear/Send).
 * - Uses Usagii glass surface tokens (`--ura-glass-floating-bg`, `--ura-radius-pill`).
 * - Enter and exit run through retained `<Presence />`: the pill rises in on the `popover` spring and
 *   sinks out on the bloom close curve, animating only `opacity` / `transform` on the glass pill (never
 *   `backdrop-filter`). The exiting bar stays mounted, inert and pointer-transparent until its exit
 *   finishes, and reopening mid-exit reverses from the rendered value. Reduced or instant motion settles
 *   at 0ms.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `ProvidersPanel` and `CustomEndpoints` save bars, `<DiffCommentBar />`
 *   (`DiffWalkthroughPane`), planned bulk-action toolbars
 */
export function StickyActionBar(props: StickyActionBarProps): JSX.Element {
  const showDot = (): boolean => props.showDot ?? true;

  return (
    <Presence when={props.visible} enter={riseIn} exit={sinkOut}>
      <section class="ura-sticky-save-wrap" aria-label={props.ariaLabel ?? props.label}>
        <div
          class={
            props.compact ? 'ura-sticky-save-bar ura-sticky-action-compact' : 'ura-sticky-save-bar'
          }
        >
          <span class="ura-sticky-save-status">
            <Show when={showDot()}>
              <span class="ura-sticky-save-dot" aria-hidden="true" />
            </Show>
            <span class="ura-sticky-save-label">{props.label}</span>
          </span>
          <span class="ura-sticky-save-actions">{props.actions}</span>
        </div>
      </section>
    </Presence>
  );
}
