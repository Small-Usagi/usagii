import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';

/** Segments on the dial: one per level above `default` (low, medium, high, xhigh, max). */
const SEGMENTS = 5;
/** The dial sweeps 240°, open at the bottom like a gauge, so it never reads as the context ring. */
const SWEEP = 240;
const GAP = 14;
const START = 90 + (360 - SWEEP) / 2;
const RADIUS = 6;
const CENTER = 8;

function point(angle: number): string {
  const rad = (angle * Math.PI) / 180;
  return `${(CENTER + RADIUS * Math.cos(rad)).toFixed(3)} ${(CENTER + RADIUS * Math.sin(rad)).toFixed(3)}`;
}

/** One arc segment of the dial, as an SVG path, `index` counted from the low end. */
function segmentPath(index: number): string {
  const span = (SWEEP - GAP * (SEGMENTS - 1)) / SEGMENTS;
  const from = START + index * (span + GAP);
  const to = from + span;
  return `M ${point(from)} A ${RADIUS} ${RADIUS} 0 0 1 ${point(to)}`;
}

/** Props for {@link EffortDial}. */
export interface EffortDialProps {
  /** Effort level index, 0 (`default`) to 5 (`max`), as `EFFORT_LEVEL_IDS` orders them. */
  readonly level: number;
}

/**
 * @feature EffortDial
 * @invariants
 * - The composer's short effort mark: a 16px dial of five rounded arc segments over a 240° sweep, open at
 *   the bottom like a gauge. Each level above `default` lights one more segment in the level's own tone
 *   (`currentColor`, set by the caller's tone class); unlit segments stay a quiet track.
 * - `default` lights none and shows a small centre dot, which reads as "the model decides".
 * - Segmented and open-bottomed on purpose, so it never looks like the context ring (a full, continuous
 *   circle). Decorative (`aria-hidden`): the trigger's label carries the level.
 * @consumers `ModelEffortCapsule` (narrow composer, in place of the effort label)
 */
export function EffortDial(props: EffortDialProps): JSX.Element {
  const lit = (): number => Math.max(0, Math.min(SEGMENTS, Math.round(props.level)));
  return (
    <svg
      class="ura-effort-dial"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      data-level={lit()}
    >
      <For each={Array.from({ length: SEGMENTS }, (_, i) => i)}>
        {(index) => (
          <path
            class="ura-effort-dial-seg"
            data-lit={index < lit() ? 'true' : 'false'}
            style={{ '--ura-dial-i': index }}
            d={segmentPath(index)}
          />
        )}
      </For>
      <circle
        class="ura-effort-dial-core"
        data-default={lit() === 0 ? 'true' : 'false'}
        cx={CENTER}
        cy={CENTER}
        r="1.6"
      />
    </svg>
  );
}
