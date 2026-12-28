import type { JSX } from '@solidjs/web';
import { createRenderEffect, createSignal, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { motionAnimate, stopMotion } from '../motion/animate';
import { computeDetentMagneticDrag, DETENT_MAGNET_MAX_TUG } from './DetentSlider';

/** Props for {@link RangeSlider}. */
export interface RangeSliderProps {
  readonly ariaLabel: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly label?: JSX.Element;
  /** Muted words after the label, such as "continuous"; shown in parentheses. */
  readonly hint?: string;
  readonly valueText?: string;
  /** Tint of the value pill. Defaults to `accent`. */
  readonly valueTone?: 'accent' | 'success' | 'neutral';
  /**
   * Drag motion. `true`: the thumb follows the pointer smoothly. `false`: the thumb is held by each step
   * and snaps on, with the DetentSlider's magnetic lean and stretch. Defaults to `true` above 50 steps.
   */
  readonly continuous?: boolean;
  readonly disabled?: boolean;
  readonly class?: string;
  readonly onChange: (value: number) => void;
}

const POSITION = '--ura-range-pct';
const WIDTH_RATIO = '--ura-range-width-ratio';
/** Above this many steps a slider moves continuously unless `continuous` says otherwise. */
const CONTINUOUS_STEP_COUNT = 50;
/** How long the snap glide's spring transition is latched on after the thumb jumps to a step. */
const SNAP_GLIDE_MS = 240;
/** Smooth ease-out, with no overshoot, for clicks and keys on a continuous slider. */
const CONTINUOUS_EASE = [0.22, 1, 0.36, 1] as const;
/** The DetentSlider's soft spring, for clicks and keys on a stepped slider. */
const MAGNETIC_EASE = [0.22, 1.25, 0.36, 1] as const;

/** Thumb state while dragging: a free 0..1 position, or a step index with the magnetic lean. */
type RangeDrag =
  | { readonly kind: 'continuous'; readonly pct: number }
  | {
      readonly kind: 'magnetic';
      readonly index: number;
      readonly tug: number;
      readonly widthRatio: number;
    };

function clampAndStep(raw: number, min: number, max: number, step: number): number {
  const safeStep = step > 0 ? step : 1;
  const clamped = Math.min(max, Math.max(min, raw));
  const snapped = min + Math.round((clamped - min) / safeStep) * safeStep;
  const frac = String(safeStep).split('.')[1];
  const decimals = frac ? frac.length : 0;
  return Number(Math.min(max, Math.max(min, snapped)).toFixed(decimals));
}

/**
 * @primitive RangeSlider
 * @invariants
 * - Continuous numeric range slider (`role="slider"`) with its own `ura-range-*` styles, separate from `<DetentSlider />`:
 *   a header with the label, an optional muted `(hint)` and a mono value pill, over a thin pill track with an accent
 *   fill and a round white thumb ringed in accent that grows slightly while dragged. Without a `label` (a settings row
 *   names it) there is no header: `valueText` is plain text of a fixed width at the end of the track.
 * - Continuous sliders (over 50 steps, or `continuous`) follow the pointer 1:1 while dragged and ease to clicked or
 *   keyed values with a smooth ease-out. Stepped sliders take only the DetentSlider's motion: each step holds the
 *   thumb, which leans and stretches toward the pointer, then breaks away and glides onto the next step on the soft
 *   spring. Reduced or instant motion settles at once.
 * - Full keyboard navigation (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`, `PageUp`/`PageDown`, `Home`/`End`) and `data-instant-motion` compliance.
 * @consumers `NotificationsPage` (volume), GenUI sliders and forms, future parameter forms
 */
export function RangeSlider(props: RangeSliderProps): JSX.Element {
  const [drag, setDrag] = createSignal<RangeDrag>();
  const [snapping, setSnapping] = createSignal(false);
  let root!: HTMLDivElement;
  let track!: HTMLDivElement;
  let thumb!: HTMLDivElement;
  let pointer: number | undefined;
  let snapTimer: ReturnType<typeof setTimeout> | undefined;

  const min = (): number => props.min ?? 0;
  const max = (): number => {
    const hi = props.max ?? 100;
    return hi > min() ? hi : min() + 1;
  };
  const step = (): number => (props.step && props.step > 0 ? props.step : 1);
  const stepCount = (): number => Math.max(1, Math.round((max() - min()) / step()));
  const continuous = (): boolean => props.continuous ?? stepCount() > CONTINUOUS_STEP_COUNT;
  const normalized = (): number => {
    const clamped = Math.min(max(), Math.max(min(), props.value));
    return (clamped - min()) / (max() - min());
  };
  const indexOf = (value: number): number =>
    Math.min(stepCount(), Math.max(0, Math.round((value - min()) / step())));
  const valueAt = (index: number): number =>
    clampAndStep(min() + index * step(), min(), max(), step());

  const clearSnapLatch = (): void => {
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    snapTimer = undefined;
    setSnapping(false);
  };

  const latchSnapGlide = (): void => {
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    setSnapping(true);
    snapTimer = setTimeout(() => {
      snapTimer = undefined;
      setSnapping(false);
    }, SNAP_GLIDE_MS);
  };

  /** 0..1 position of the thumb's centre under the pointer, inset by half the thumb. */
  const pointerPct = (clientX: number): number => {
    const rect = track.getBoundingClientRect();
    const inset = (thumb?.offsetHeight ?? 0) / 2;
    const usable = rect.width - inset * 2;
    if (!(usable > 0)) return rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
    return Math.min(1, Math.max(0, (clientX - rect.left - inset) / usable));
  };

  const commit = (next: number): void => {
    if (next !== props.value) props.onChange(next);
  };

  /** Caps the lean so it never reaches past half a step on dense sliders. */
  const maxTug = (): number => Math.min(DETENT_MAGNET_MAX_TUG, 0.45 / stepCount());

  const handlePointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (props.disabled || event.button !== 0 || pointer !== undefined) return;
    event.preventDefault();
    event.currentTarget.focus();
    pointer = event.pointerId;
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture failure in synthetic DOM test environments.
      }
    }
    const pct = pointerPct(event.clientX);
    // The thumb ignores pointer events in CSS, so hit-test it by geometry: a press on the thumb grabs it in place.
    const box = thumb.getBoundingClientRect();
    const onThumb = box.width > 0 && event.clientX >= box.left && event.clientX <= box.right;
    if (continuous()) {
      if (!onThumb) latchSnapGlide();
      setDrag({ kind: 'continuous', pct });
      commit(clampAndStep(min() + pct * (max() - min()), min(), max(), step()));
      return;
    }
    const index = onThumb ? indexOf(props.value) : Math.round(pct * stepCount());
    if (!onThumb) latchSnapGlide();
    setDrag({ kind: 'magnetic', index, tug: 0, widthRatio: 1 });
    commit(valueAt(index));
  };

  const handlePointerMove: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    const state = drag();
    if (!state || pointer !== event.pointerId || props.disabled) return;
    const pct = pointerPct(event.clientX);
    if (state.kind === 'continuous') {
      setDrag({ kind: 'continuous', pct });
      commit(clampAndStep(min() + pct * (max() - min()), min(), max(), step()));
      return;
    }
    const next = computeDetentMagneticDrag(state.index, pct, stepCount() + 1);
    if (next.snapped) {
      latchSnapGlide();
      commit(valueAt(next.index));
    }
    const scale = maxTug() / DETENT_MAGNET_MAX_TUG;
    setDrag({
      kind: 'magnetic',
      index: next.index,
      tug: next.tug * scale,
      widthRatio: next.widthRatio,
    });
  };

  const handlePointerUp: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    clearSnapLatch();
    setDrag(undefined);
    if (typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors when pointer was not captured.
      }
    }
  };

  const handleKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
    if (props.disabled) return;
    const pageStep = step() * 10;
    let next: number | null = null;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = clampAndStep(props.value - step(), min(), max(), step());
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        next = clampAndStep(props.value + step(), min(), max(), step());
        break;
      case 'PageDown':
        next = clampAndStep(props.value - pageStep, min(), max(), step());
        break;
      case 'PageUp':
        next = clampAndStep(props.value + pageStep, min(), max(), step());
        break;
      case 'Home':
        next = min();
        break;
      case 'End':
        next = max();
        break;
      default:
        return;
    }
    event.preventDefault();
    commit(next);
  };

  const settle = (el: HTMLElement): void => {
    el.style.setProperty(POSITION, String(normalized()));
  };

  const view = (
    <div
      ref={root}
      data-range-slider="true"
      data-motion={continuous() ? 'continuous' : 'magnetic'}
      data-dragging={drag() ? 'true' : undefined}
      data-snapping={snapping() ? 'true' : undefined}
      data-disabled={props.disabled ? 'true' : undefined}
      class={cn('ura-range', props.disabled && 'opacity-50', props.class)}
    >
      <Show when={props.label !== undefined}>
        <div class="ura-range-head">
          <span class="ura-range-label">
            {props.label}
            <Show when={props.hint}>
              <span class="ura-range-hint"> ({props.hint})</span>
            </Show>
          </span>
          <Show when={props.valueText !== undefined}>
            <span class="ura-range-value" data-tone={props.valueTone ?? 'accent'}>
              {props.valueText}
            </span>
          </Show>
        </div>
      </Show>
      <div class="flex items-center gap-3">
        {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
        <div
          ref={track}
          role="slider"
          tabindex={props.disabled ? -1 : 0}
          aria-label={props.ariaLabel}
          aria-valuemin={min()}
          aria-valuemax={max()}
          aria-valuenow={props.value}
          aria-valuetext={props.valueText ?? String(props.value)}
          aria-disabled={props.disabled ? 'true' : undefined}
          class="ura-range-slider min-w-0 flex-1"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
        >
          <div class="ura-range-track">
            <div class="ura-range-fill" />
          </div>
          <div ref={thumb} class="ura-range-thumb" aria-hidden="true" />
        </div>
        <Show when={props.label === undefined && props.valueText !== undefined}>
          <span
            class="min-w-10 shrink-0 whitespace-nowrap text-end text-body tabular-nums text-fg-primary"
            aria-hidden="true"
          >
            {props.valueText}
          </span>
        </Show>
      </div>
    </div>
  );

  /** Where the thumb sits: under the pointer, on a step with its lean, or on the committed value. */
  const visual = (): number => {
    const state = drag();
    if (!state) return normalized();
    if (state.kind === 'continuous') return state.pct;
    // Place the detent by its value, so a last step shorter than `step` still lands on the track's end.
    const span = max() - min();
    const base = span > 0 ? (valueAt(state.index) - min()) / span : 0;
    return base + state.tug;
  };
  const widthRatio = (): number => {
    const state = drag();
    return state?.kind === 'magnetic' ? state.widthRatio : 1;
  };

  let mounted = false;
  createRenderEffect(
    () => [visual(), widthRatio(), drag() !== undefined] as const,
    ([target, ratio, isDragging]) => {
      root.style.setProperty(WIDTH_RATIO, String(ratio));
      // While dragged, CSS transitions on the thumb carry the lean, the snap glide and the 1:1 follow.
      if (!mounted || isDragging) {
        mounted = true;
        stopMotion(root);
        root.style.setProperty(POSITION, String(target));
        return;
      }
      const from = getComputedStyle(root).getPropertyValue(POSITION).trim() || String(target);
      motionAnimate(
        root,
        { [POSITION]: [from, String(target)] },
        { duration: 0.24, ease: continuous() ? CONTINUOUS_EASE : MAGNETIC_EASE, settle },
      );
    },
  );
  onCleanup(() => {
    stopMotion(root);
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    snapTimer = undefined;
  });

  return view;
}
