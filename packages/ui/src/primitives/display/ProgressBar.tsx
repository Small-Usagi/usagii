import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { cn } from '../../lib/cn';
import type { StatusTone } from '../types';

/** Semantic fill tone for {@link ProgressBar}. */
export type ProgressBarTone = StatusTone;

/** Props for {@link ProgressBar}. */
export interface ProgressBarProps {
  /** Progress value on a 0–100 scale (clamped automatically); `undefined` while the end isn't known. */
  readonly value: number | undefined;
  /** Semantic fill tone (defaults to `'info'`). */
  readonly tone?: ProgressBarTone;
  /** Optional accessible label for the progressbar role. */
  readonly ariaLabel?: string;
  /** Optional layout classes merged onto the outer track via `cn()`. */
  readonly class?: string;
}

/**
 * @primitive ProgressBar
 * @invariants
 * - Renders a slim `6px` pill progress track (`9999px` radius) with a clamped `0–100%` fill bar.
 * - Owns the dynamic percentage width CSS custom property (`--ura-progress-pct`) inside the
 *   primitive layer so feature consumers (`GenUiMetricBars`, `PagedPrompt`, etc.) stay free of
 *   inline `style={{ ... }}` under `@shadcn/lint`'s `no-inline-styles`.
 * - `value={undefined}` slides a short fill along the track and leaves out `aria-valuenow`; it stands still with
 *   reduced motion.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiMetricBars`, `GenUiPagedPrompt`, `UsageMeter`, `OpenUiCardComponent`, `InstallStatus`
 */
export function ProgressBar(props: ProgressBarProps): JSX.Element {
  const clamped = (): number => {
    if (props.value === undefined || !Number.isFinite(props.value)) return 0;
    return Math.max(0, Math.min(100, props.value));
  };

  return (
    <div
      role="progressbar"
      aria-label={props.ariaLabel}
      aria-valuenow={props.value === undefined ? undefined : Math.round(clamped())}
      aria-valuemin={0}
      aria-valuemax={100}
      data-progress-bar="true"
      class={cn('ura-progress-track', props.class)}
    >
      <div
        class="ura-progress-fill"
        data-tone={props.tone ?? 'info'}
        data-indeterminate={props.value === undefined ? 'true' : undefined}
        style={{ '--ura-progress-pct': `${clamped()}%` }}
      />
    </div>
  );
}

/** One part of a {@link StackedProgressBar}. */
export interface StackedProgressSegment {
  /** Stable key, also set as the segment's `data-segment`. */
  readonly id: string;
  /** Share of the track on a 0–100 scale; segments past 100 in total are cut at the end. */
  readonly value: number;
  /** Fill colour as a CSS value, usually a token such as `var(--ura-cmp-sky)`. */
  readonly color: string;
}

/** Props for {@link StackedProgressBar}. */
export interface StackedProgressBarProps {
  readonly segments: readonly StackedProgressSegment[];
  readonly ariaLabel?: string;
  /** The total shown as `aria-valuenow`; defaults to the segments' sum. */
  readonly value?: number;
  readonly class?: string;
}

/**
 * @primitive StackedProgressBar
 * @invariants
 * - The same slim pill track as {@link ProgressBar}, filled by several segments in order with a
 *   hairline gap between them; the track's own colour shows for whatever is left.
 * - Segment widths and colours are CSS custom properties set inside the primitive, so callers pass
 *   no inline styles. Widths animate with the track's fill motion; reduced motion turns it off.
 * @consumers `ContextXRayPanel`, `ContextInspectorPane`
 */
export function StackedProgressBar(props: StackedProgressBarProps): JSX.Element {
  const clamp = (value: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  const widths = () => {
    let left = 100;
    return props.segments.map((segment) => {
      const width = Math.min(left, clamp(segment.value));
      left -= width;
      return width;
    });
  };
  const total = () =>
    props.value ?? props.segments.reduce((sum, segment) => sum + clamp(segment.value), 0);
  return (
    <div
      role="progressbar"
      aria-label={props.ariaLabel}
      aria-valuenow={Math.round(clamp(total()))}
      aria-valuemin={0}
      aria-valuemax={100}
      data-progress-bar="stacked"
      class={cn('ura-progress-track ura-progress-stack', props.class)}
    >
      <For each={props.segments} keyed={(segment) => segment.id}>
        {(segment, index) => (
          <div
            class="ura-progress-segment"
            data-segment={segment().id}
            data-empty={(widths()[index()] ?? 0) === 0 ? 'true' : undefined}
            style={{
              '--ura-progress-pct': `${widths()[index()] ?? 0}%`,
              '--ura-progress-color': segment().color,
            }}
          />
        )}
      </For>
    </div>
  );
}
