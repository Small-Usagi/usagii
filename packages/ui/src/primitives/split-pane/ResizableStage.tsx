import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';

/** Width and height in the content's own pixels, before the stage scales it. */
export interface StageSize {
  readonly width: number;
  readonly height: number;
}

/** Props for {@link ResizableStage}. */
export interface ResizableStageProps {
  /** Size of the content; without it the content fills the stage. */
  readonly size?: StageSize;
  /** Shows the drag handles and keeps room for them around the content. */
  readonly resizable: boolean;
  /** Frame the content draws around itself, in CSS px per side; it never scales. */
  readonly frame?: number;
  readonly min: number;
  readonly max: number;
  readonly widthLabel: string;
  readonly heightLabel: string;
  /** Called for every step of a drag or key press, with whole pixels. */
  readonly onResize: (size: StageSize) => void;
  /** Double-click or Enter on a handle. */
  readonly onReset: () => void;
  readonly children?: JSX.Element;
}

type Axis = 'x' | 'y' | 'both';

const HANDLE_ROOM_PX = 14;
const KEY_STEP_PX = 10;
const KEY_SHIFT_STEP_PX = 50;

const sameSize = (a: StageSize | undefined, b: StageSize | undefined): boolean =>
  a?.width === b?.width && a?.height === b?.height;

/** Largest scale, up to 1, at which `size` fits into `room`. */
export function fitStageScale(size: StageSize, room: StageSize): number {
  return Math.min(1, room.width / size.width, room.height / size.height);
}

/**
 * @primitive ResizableStage
 * @invariants
 * - Shows its content at `size`, scaled down to fit and centred at the top; it never scales content up.
 * - The right edge, bottom edge and corner drag the size. The pointer stays on the edge it grabbed: the scale is
 *   held during a drag and kept until the size or the room changes from outside.
 * - Handles sit beside the content, never on it: a native view would cover them.
 * - One content node for its whole life: changing size, scale or `resizable` never remounts the children.
 * - Edges are focusable separators with arrow keys (`Shift` for larger steps); Enter or a double-click resets.
 * - Before it is measured, the content fills the stage.
 * - Domain-free: zero `features/*` or `adapters/*` imports.
 * @consumers `<BrowserPreviewPanel />` (device emulation)
 */
export function ResizableStage(props: ResizableStageProps): JSX.Element {
  const [rootEl, setRootEl] = createSignal<HTMLDivElement>();
  const [area, setArea] = createSignal<StageSize>({ width: 0, height: 0 });
  const [held, setHeld] = createSignal<{ readonly size: StageSize; readonly scale: number }>();
  const [dragging, setDragging] = createSignal<Axis>();
  let detachDrag: (() => void) | undefined;
  onCleanup(() => detachDrag?.());

  createEffect(rootEl, (el) => {
    if (!el) return;
    const measure = (): void => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      setArea((prev) => (sameSize(prev, next) ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  const room = createMemo<StageSize>(() => {
    const around = 2 * ((props.resizable ? HANDLE_ROOM_PX : 0) + (props.frame ?? 0));
    return { width: area().width - around, height: area().height - around };
  });
  const measured = (): boolean => room().width > 0 && room().height > 0;
  const content = createMemo<StageSize>(() => props.size ?? room());
  const scale = createMemo((): number => {
    const fit = fitStageScale(content(), room());
    const kept = held();
    return kept && sameSize(kept.size, props.size) ? Math.min(kept.scale, fit) : fit;
  });
  const box = createMemo(() => {
    if (!measured() || (!props.size && !props.resizable)) return undefined;
    const frame = 2 * (props.frame ?? 0);
    const width = Math.round(content().width * scale()) + frame;
    const height = Math.round(content().height * scale()) + frame;
    return {
      left: Math.max(0, Math.round((area().width - width) / 2)),
      top: props.resizable ? HANDLE_ROOM_PX : 0,
      width,
      height,
    };
  });

  const resizeTo = (width: number, height: number, atScale: number): void => {
    // A drag cannot leave the stage; larger sizes scale down and are entered elsewhere.
    const clamp = (value: number, limit: number, current: number): number =>
      Math.round(
        Math.max(props.min, Math.min(props.max, Math.max(limit / atScale, current), value)),
      );
    const now = content();
    const next = {
      width: clamp(width, room().width, now.width),
      height: clamp(height, room().height, now.height),
    };
    if (sameSize(next, props.size)) return;
    setHeld({ size: next, scale: atScale });
    props.onResize(next);
  };

  const startDrag = (axis: Axis, event: PointerEvent & { currentTarget: HTMLElement }): void => {
    if (event.button !== 0 || !measured()) return;
    event.preventDefault();
    detachDrag?.();
    const target = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    const from = content();
    const atScale = scale();
    try {
      target.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic pointer events may reject capture.
    }
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return;
      // The content is centred, so its right edge moves half as far as its width grows.
      const dx = axis === 'y' ? 0 : ((move.clientX - clientX) * 2) / atScale;
      const dy = axis === 'x' ? 0 : (move.clientY - clientY) / atScale;
      if (dx === 0 && dy === 0) return;
      resizeTo(from.width + dx, from.height + dy, atScale);
    };
    const detach = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      target.removeEventListener('lostpointercapture', onEnd);
      detachDrag = undefined;
    };
    const onEnd = (): void => {
      detach();
      setDragging(undefined);
    };
    detachDrag = detach;
    setDragging(axis);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    target.addEventListener('lostpointercapture', onEnd);
  };

  const onKeyDown = (axis: 'x' | 'y', event: KeyboardEvent): void => {
    const step = event.shiftKey ? KEY_SHIFT_STEP_PX : KEY_STEP_PX;
    const grow = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    const shrink = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    if (event.key === 'Enter') {
      event.preventDefault();
      props.onReset();
      return;
    }
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    const delta = event.key === grow ? step : -step;
    const { width, height } = content();
    if (axis === 'x') resizeTo(width + delta, height, scale());
    else resizeTo(width, height + delta, scale());
  };

  type BoxOf = ReturnType<typeof box>;
  const Edge = (edge: { readonly axis: 'x' | 'y'; readonly at: NonNullable<BoxOf> }) => (
    <hr
      tabindex={0}
      aria-label={edge.axis === 'x' ? props.widthLabel : props.heightLabel}
      aria-orientation={edge.axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={Math.round(edge.axis === 'x' ? content().width : content().height)}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      data-stage-handle={edge.axis}
      data-dragging={dragging() === edge.axis ? 'true' : undefined}
      class="ura-stage-handle"
      style={
        edge.axis === 'x'
          ? {
              left: `${edge.at.left + edge.at.width}px`,
              top: `${edge.at.top}px`,
              width: `${HANDLE_ROOM_PX}px`,
              height: `${edge.at.height}px`,
            }
          : {
              left: `${edge.at.left}px`,
              top: `${edge.at.top + edge.at.height}px`,
              width: `${edge.at.width}px`,
              height: `${HANDLE_ROOM_PX}px`,
            }
      }
      onPointerDown={(event) => startDrag(edge.axis, event)}
      onKeyDown={(event) => onKeyDown(edge.axis, event)}
      onDblClick={() => props.onReset()}
    />
  );

  return (
    <div
      ref={setRootEl}
      data-resizable-stage="true"
      class="relative flex-1 min-h-0 min-w-0 overflow-hidden"
    >
      <div
        data-stage-content="true"
        class="absolute flex flex-col"
        style={
          box()
            ? {
                left: `${box()?.left}px`,
                top: `${box()?.top}px`,
                width: `${box()?.width}px`,
                height: `${box()?.height}px`,
              }
            : { left: '0', top: '0', width: '100%', height: '100%' }
        }
      >
        {props.children}
      </div>
      <Show when={props.resizable && box()}>
        {(at) => (
          <>
            <Edge axis="x" at={at()} />
            <Edge axis="y" at={at()} />
            <div
              aria-hidden="true"
              data-stage-handle="both"
              data-dragging={dragging() === 'both' ? 'true' : undefined}
              class="ura-stage-handle"
              style={{
                left: `${at().left + at().width}px`,
                top: `${at().top + at().height}px`,
                width: `${HANDLE_ROOM_PX}px`,
                height: `${HANDLE_ROOM_PX}px`,
              }}
              onPointerDown={(event) => startDrag('both', event)}
              onDblClick={() => props.onReset()}
            />
          </>
        )}
      </Show>
    </div>
  );
}
