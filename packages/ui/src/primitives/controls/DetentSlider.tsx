import type { JSX } from '@solidjs/web';
import { createRenderEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { flatPillThumbStyle } from '../motion/flat-pill';

/** One discrete stop on {@link DetentSlider}. */
export interface DetentOption {
  readonly id: string;
  readonly label: string;
  readonly tickLabel?: string;
}

/** Props for {@link DetentSlider}. */
export interface DetentSliderProps {
  readonly ariaLabel: string;
  readonly options: readonly DetentOption[];
  readonly value: number;
  readonly disabled?: boolean;
  readonly sparkles?: boolean;
  readonly hideTicks?: boolean;
  readonly tone?: 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * Names the state where no option is picked (e.g. "Default"). While set, the track shows only its
   * stops, a faint thumb previews the stop under a hovering pointer, and the next click, drag or
   * arrow key picks an option.
   */
  readonly unsetLabel?: string;
  readonly onChange: (index: number) => void;
}

/** Fraction of one step the pointer must travel past a detent before the thumb breaks away. */
export const DETENT_MAGNET_BREAKAWAY = 0.56;
/** Largest offset (fraction of the whole track) the thumb leans toward the pointer. */
export const DETENT_MAGNET_MAX_TUG = 0.046;
/** Largest width relative to the resting thumb diameter. */
export const DETENT_MAGNET_MAX_WIDTH_RATIO = 1.25;

/** Thumb state while dragging across magnetic detents. */
export interface DetentMagneticDragState {
  readonly index: number;
  readonly tug: number;
  readonly widthRatio: number;
  readonly snapped: boolean;
}

/** Clamps any number to a valid integer detent index. */
export function clampDetentIndex(index: number, count: number): number {
  const maxIndex = Math.max(0, count - 1);
  if (!Number.isFinite(index)) return 0;
  return Math.min(maxIndex, Math.max(0, Math.round(index)));
}

/** Converts a pointer clientX coordinate to a 0..1 track fraction. */
export function detentPctFromPointer(
  clientX: number,
  rect: { readonly left: number; readonly width: number },
  inset = 0,
): number {
  const usable = rect.width - inset * 2;
  if (!(usable > 0)) return 0;
  return Math.min(1, Math.max(0, (clientX - rect.left - inset) / usable));
}

/** Nearest detent index to a 0..1 track fraction. */
export function nearestDetentIndex(pct: number, count: number): number {
  const maxIndex = Math.max(0, count - 1);
  return clampDetentIndex(pct * maxIndex, count);
}

/** Computes magnetic breakaway and tug state for a pointer fraction along `count` detents. */
export function computeDetentMagneticDrag(
  currentIndex: number,
  pointerPct: number,
  count: number,
): DetentMagneticDragState {
  const maxIndex = Math.max(1, count - 1);
  const step = 1 / maxIndex;
  const threshold = DETENT_MAGNET_BREAKAWAY * step;
  const pct = Math.min(1, Math.max(0, pointerPct));
  const start = clampDetentIndex(currentIndex, count);
  let index = start;

  for (let guard = 0; guard <= maxIndex; guard += 1) {
    const delta = pct - index * step;
    if (delta >= threshold && index < maxIndex) {
      index += 1;
    } else if (delta <= -threshold && index > 0) {
      index -= 1;
    } else {
      break;
    }
  }

  const delta = pct - index * step;
  const progress = Math.min(1, Math.abs(delta) / threshold);
  const eased = 1 - (1 - progress) * (1 - progress);
  const tug = Math.sign(delta) * eased * DETENT_MAGNET_MAX_TUG;
  const snapped = index !== start;
  return {
    index,
    tug: tug === 0 ? 0 : tug,
    widthRatio: snapped ? 1 : 1 + (DETENT_MAGNET_MAX_WIDTH_RATIO - 1) * eased,
    snapped,
  };
}

const POSITION = '--ura-effort-pct';
const WIDTH_RATIO = '--ura-effort-width-ratio';
const TRACK_HEIGHT = 'var(--ura-cmp-track-height)';
const THUMB_STYLE = flatPillThumbStyle(
  'var(--ura-cmp-thumb-size)',
  `calc(${TRACK_HEIGHT} / 2 + (100% - ${TRACK_HEIGHT}) * var(${POSITION}, 0))`,
  `var(${WIDTH_RATIO}, 1)`,
);

/**
 * @primitive DetentSlider
 * @invariants
 * - Accessible `role="slider"` with keyboard (`Arrow*`, `Home`, `End`) and immediate magnetic tug while dragging.
 * - Pressing anywhere on the track jumps the thumb to the nearest stop and keeps dragging from there.
 * - Magnetic tug changes thumb width and horizontal offset without changing height.
 * - While `unsetLabel` is set the thumb and fill hide; hovering previews a stop without picking it.
 * - The thumb and fill spring to committed values from their current visual state; reduced motion settles instantly.
 * - Generalized for any `options.length >= 1` (one option sits at the far end) with zero domain imports.
 * @consumers Reasoning effort (`Ctrl+T`), temperature/verbosity controls, settings forms
 */
export function DetentSlider(props: DetentSliderProps): JSX.Element {
  const count = () => Math.max(1, props.options.length);
  const maxIndex = () => count() - 1;
  // With one option its stop sits at the far end, so the fill reads as that option taken.
  const fraction = (i: number): number => (maxIndex() > 0 ? i / maxIndex() : 1);
  const index = () => clampDetentIndex(props.value, count());
  const activeOption = () => props.options[index()];
  const [drag, setDrag] = createSignal<DetentMagneticDragState>();
  const [snapping, setSnapping] = createSignal(false);
  // While unset: the stop a hovering pointer would pick. It outlives the hover, so the thumb fades in place.
  const [preview, setPreview] = createSignal(0);
  const [hovering, setHovering] = createSignal(false);
  const unset = () => props.unsetLabel !== undefined;

  let root!: HTMLDivElement;
  let track!: HTMLDivElement;
  let thumb!: HTMLDivElement;
  let pointer: number | undefined;
  // A press already committed its stop, so the click that follows it does nothing more.
  let pressed = false;
  let snapTimer: ReturnType<typeof setTimeout> | undefined;

  const clearSnapLatch = (): void => {
    if (snapTimer !== undefined) {
      clearTimeout(snapTimer);
      snapTimer = undefined;
    }
    setSnapping(false);
  };

  const latchSnapGlide = (): void => {
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    setSnapping(true);
    snapTimer = setTimeout(() => {
      snapTimer = undefined;
      setSnapping(false);
    }, 240);
  };

  const pointerPct = (clientX: number, area: HTMLElement): number =>
    detentPctFromPointer(clientX, area.getBoundingClientRect(), (track?.offsetHeight ?? 0) / 2);

  const commitIndex = (next: number): void => {
    if (props.disabled) return;
    const clamped = clampDetentIndex(next, count());
    if (clamped !== index() || unset()) {
      props.onChange(clamped);
    }
  };

  const handlePointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (props.disabled || event.button !== 0 || pointer !== undefined) return;
    event.currentTarget.focus();
    // The click that ends this press (on the root, which holds the capture) must not pick again.
    pressed = true;
    pointer = event.pointerId;
    event.currentTarget.setPointerCapture?.(pointer);
    clearSnapLatch();
    let start = index();
    if (event.target !== thumb || unset()) {
      start = nearestDetentIndex(pointerPct(event.clientX, event.currentTarget), count());
      latchSnapGlide();
      commitIndex(start);
    }
    setDrag({ index: start, tug: 0, widthRatio: 1, snapped: false });
  };

  const handlePointerMove: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    const state = drag();
    if (!state && unset() && !props.disabled && event.pointerType !== 'touch') {
      setPreview(nearestDetentIndex(pointerPct(event.clientX, event.currentTarget), count()));
      setHovering(true);
    }
    if (!state || pointer !== event.pointerId) return;
    const next = computeDetentMagneticDrag(
      state.index,
      pointerPct(event.clientX, event.currentTarget),
      count(),
    );
    if (next.snapped) {
      latchSnapGlide();
      commitIndex(next.index);
    }
    setDrag(next);
  };

  const handlePointerEnd: JSX.EventHandler<HTMLDivElement, PointerEvent> = (event) => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    clearSnapLatch();
    setDrag(undefined);
  };

  const handleKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
    if (props.disabled) return;
    // From the unpicked state an arrow key lands on the first option.
    const current = unset() ? -1 : index();
    const next = {
      ArrowUp: current + 1,
      ArrowRight: current + 1,
      ArrowDown: current - 1,
      ArrowLeft: current - 1,
      Home: 0,
      End: maxIndex(),
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    commitIndex(next);
  };

  const view = (
    <div class="flex flex-col gap-1">
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
      <div
        ref={root}
        class="ura-effort-slider ura-detent-slider"
        role="slider"
        tabindex={props.disabled ? -1 : 0}
        aria-label={props.ariaLabel}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-valuemin={0}
        aria-valuemax={maxIndex()}
        aria-valuenow={index()}
        aria-valuetext={props.unsetLabel ?? activeOption()?.label ?? String(index())}
        data-unset={unset() ? 'true' : undefined}
        data-preview={unset() && hovering() ? 'true' : undefined}
        data-level={props.tone ?? 'default'}
        data-aurora={props.sparkles ? 'true' : 'false'}
        data-dragging={drag() ? 'true' : 'false'}
        data-snapping={snapping() ? 'true' : undefined}
        onKeyDown={handleKeyDown}
        onClick={(event) => {
          if (pressed) {
            pressed = false;
            return;
          }
          if (!props.disabled && event.target !== thumb) {
            commitIndex(
              nearestDetentIndex(pointerPct(event.clientX, event.currentTarget), count()),
            );
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHovering(false)}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
      >
        <div ref={track} class="ura-effort-track" aria-hidden="true">
          <div class="ura-effort-fill" />
          <For each={props.options}>
            {(_, i) => (
              <span
                class="ura-effort-detent"
                data-passed={i() <= index() && !unset() ? 'true' : 'false'}
                style={{ '--ura-effort-dot': fraction(i()) }}
              />
            )}
          </For>
        </div>
        <div ref={thumb} class="ura-effort-thumb" style={THUMB_STYLE} aria-hidden="true" />
      </div>
      <Show when={!props.hideTicks && props.options.some((opt) => Boolean(opt.tickLabel))}>
        <div class="flex items-center justify-between px-1 text-caption font-ui tabular-nums text-fg-muted select-none">
          <For each={props.options}>
            {(option, i) => (
              <span class={cn(i() === index() && 'text-fg-primary font-label')}>
                {option.tickLabel ?? option.label}
              </span>
            )}
          </For>
        </div>
      </Show>
    </div>
  );

  const position = () => {
    const state = drag();
    return (
      fraction(state?.index ?? (unset() ? preview() : index())) +
      (maxIndex() > 0 ? (state?.tug ?? 0) : 0)
    );
  };
  const widthRatio = () => drag()?.widthRatio ?? 1;

  createRenderEffect(
    () => [position(), widthRatio()] as const,
    ([pos, wr]) => {
      root.style.setProperty(POSITION, String(pos));
      root.style.setProperty(WIDTH_RATIO, String(wr));
    },
  );
  // On unmount only cancel the timer: `snapping` dies with the component, and writing it during
  // disposal is a dev-mode error.
  onCleanup(() => {
    if (snapTimer !== undefined) clearTimeout(snapTimer);
    snapTimer = undefined;
  });

  return view;
}
