import type { JSX } from '@solidjs/web';
import { createRenderEffect, createSignal, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { motionAnimate, stopMotion } from '../motion/animate';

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
  readonly disabled?: boolean;
  readonly class?: string;
  readonly onChange: (value: number) => void;
}

const POSITION = '--ura-range-pct';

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
 *   fill and a round white thumb ringed in accent that grows slightly while dragged.
 * - Tracks pointer drag at 60fps without lag; animates track clicks and keyboard adjustments with native `cubic-bezier(0.22, 1.25, 0.36, 1)`.
 * - Full keyboard navigation (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`, `PageUp`/`PageDown`, `Home`/`End`) and `data-instant-motion` compliance.
 * @consumers Appearance controls (font size, opacity, zoom), audio/mic gain, future parameter forms
 */
export function RangeSlider(props: RangeSliderProps): JSX.Element {
  const [dragging, setDragging] = createSignal(false);
  let root!: HTMLDivElement;
  let track!: HTMLDivElement;

  const min = (): number => props.min ?? 0;
  const max = (): number => {
    const hi = props.max ?? 100;
    return hi > min() ? hi : min() + 1;
  };
  const step = (): number => props.step ?? 1;
  const normalized = (): number => {
    const clamped = Math.min(max(), Math.max(min(), props.value));
    return (clamped - min()) / (max() - min());
  };

  const emitFromClientX = (clientX: number): void => {
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = clampAndStep(min() + ratio * (max() - min()), min(), max(), step());
    if (next !== props.value) props.onChange(next);
  };

  const handlePointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (props.disabled) return;
    event.preventDefault();
    setDragging(true);
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture failure in synthetic DOM test environments.
      }
    }
    emitFromClientX(event.clientX);
  };

  const handlePointerMove: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (!dragging() || props.disabled) return;
    emitFromClientX(event.clientX);
  };

  const handlePointerUp: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (!dragging()) return;
    setDragging(false);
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
    if (next !== props.value) props.onChange(next);
  };

  const settle = (el: HTMLElement): void => {
    el.style.setProperty(POSITION, String(normalized()));
  };

  const view = (
    <div
      ref={root}
      data-range-slider="true"
      data-dragging={dragging() ? 'true' : undefined}
      data-disabled={props.disabled ? 'true' : undefined}
      class={cn('ura-range', props.disabled && 'opacity-50', props.class)}
    >
      <Show when={props.label !== undefined || props.valueText !== undefined}>
        <div class="ura-range-head">
          <Show when={props.label !== undefined}>
            <span class="ura-range-label">
              {props.label}
              <Show when={props.hint}>
                <span class="ura-range-hint"> ({props.hint})</span>
              </Show>
            </span>
          </Show>
          <Show when={props.valueText !== undefined}>
            <span class="ura-range-value" data-tone={props.valueTone ?? 'accent'}>
              {props.valueText}
            </span>
          </Show>
        </div>
      </Show>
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
        class="ura-range-slider"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        <div class="ura-range-track">
          <div class="ura-range-fill" />
        </div>
        <div class="ura-range-thumb" aria-hidden="true" />
      </div>
    </div>
  );

  let mounted = false;
  createRenderEffect(
    () => [normalized(), dragging()] as const,
    ([target, isDragging]) => {
      if (!mounted || isDragging) {
        mounted = true;
        stopMotion(root);
        settle(root);
        return;
      }
      const from = getComputedStyle(root).getPropertyValue(POSITION).trim() || String(target);
      motionAnimate(
        root,
        { [POSITION]: [from, String(target)] },
        { duration: 0.24, ease: [0.22, 1.25, 0.36, 1], settle },
      );
    },
  );
  onCleanup(() => stopMotion(root));

  return view;
}
