import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { ChevronLeft, ChevronRight } from '../../../primitives/icon';
import {
  createFlipList,
  createLayoutMotionGate,
  isInstantMotion,
} from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface PickerHarness {
  id: string;
  name: string;
  icon: JSX.Element;
  inUse?: boolean;
  /** When set the in-use tab is visible but cannot be selected. */
  unavailable?: string;
}

interface ModelHarnessStripProps {
  harnesses: readonly PickerHarness[];
  activeHarnessId: string;
  onSelectTab: (id: string) => void;
  panelId: string;
}

export function getHarnessOverflow(scrollLeft: number, clientWidth: number, scrollWidth: number) {
  // CSS lays out fractional slots; ignore subpixel rounding at either edge.
  return {
    start: scrollLeft > 1,
    end: scrollWidth - clientWidth - scrollLeft > 1,
  };
}

export function ModelHarnessStrip(props: ModelHarnessStripProps): JSX.Element {
  const flipRef = createFlipList();
  const t = usePrimitiveTranslate();
  const [overflow, setOverflow] = createSignal({ start: false, end: false });
  const [columns, setColumns] = createSignal<number | undefined>(undefined);
  let wrap!: HTMLDivElement;
  let strip!: HTMLDivElement;
  const sync = () =>
    setOverflow(getHarnessOverflow(strip.scrollLeft, strip.clientWidth, strip.scrollWidth));

  /** Size the strip to whole tabs so the last visible harness is never cut in half. */
  function fit() {
    const tab = strip.querySelector<HTMLElement>('[role="tab"]');
    const styles = getComputedStyle(wrap);
    const space =
      wrap.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
    if (!tab || !space) {
      setColumns(undefined);
      sync();
      return;
    }
    const gap = parseFloat(getComputedStyle(strip).columnGap) || 0;
    const step = tab.offsetWidth + gap;
    const count = props.harnesses.length;
    if (count * step - gap <= space) {
      setColumns(undefined);
    } else {
      const arrow = parseFloat(styles.getPropertyValue('--ura-cmp-chevron-width')) || 0;
      setColumns(Math.max(1, Math.floor((space - 2 * (arrow + gap) + gap) / step)));
    }
    sync();
  }

  /** Scroll by whole tabs with a smooth glide, unless the user asked for reduced motion. */
  function glide(left: number) {
    // The app's own Reduce motion setting counts as well as the system one.
    const reduced = isInstantMotion();
    if (typeof strip.scrollTo === 'function') {
      strip.scrollTo({ left, behavior: reduced ? 'auto' : 'smooth' });
    } else {
      strip.scrollLeft = left;
    }
    sync();
  }

  function reveal(tab: HTMLButtonElement) {
    const outer = strip.getBoundingClientRect();
    const inner = tab.getBoundingClientRect();
    if (inner.left < outer.left) glide(strip.scrollLeft + inner.left - outer.left);
    else if (inner.right > outer.right) glide(strip.scrollLeft + inner.right - outer.right);
    else sync();
  }

  function selectWithKey(event: KeyboardEvent, index: number) {
    const length = props.harnesses.length;
    const direction = event.key === 'ArrowLeft' || event.key === 'End' ? -1 : 1;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const start = event.key === 'Home' ? 0 : event.key === 'End' ? length - 1 : index + direction;
    const tabs = strip.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    for (let offset = 0; offset < length; offset += 1) {
      const next = (start + offset * direction + length) % length;
      const harness = props.harnesses[next];
      const tab = tabs[next];
      if (!harness || !tab || harness.unavailable) continue;
      props.onSelectTab(harness.id);
      tab.focus({ preventScroll: true });
      reveal(tab);
      return;
    }
  }

  createEffect(
    () => undefined,
    () => {
      const wheel = (event: WheelEvent) => {
        if (event.ctrlKey || !strip.clientWidth) return;
        const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (raw === 0) return;
        const directions = getHarnessOverflow(
          strip.scrollLeft,
          strip.clientWidth,
          strip.scrollWidth,
        );
        if (raw < 0 ? !directions.start : !directions.end) return;
        const unit =
          event.deltaMode === 1 ? slotWidth() : event.deltaMode === 2 ? strip.clientWidth : 1;
        event.preventDefault();
        // Gather small trackpad deltas and move a whole tab at a time, so tabs stay aligned.
        wheelDelta += raw * unit;
        if (Math.abs(wheelDelta) < slotWidth() / 2) return;
        nudge(wheelDelta < 0 ? -1 : 1);
        wheelDelta = 0;
      };
      let wheelDelta = 0;
      const gate = createLayoutMotionGate(fit);
      const observer =
        typeof ResizeObserver === 'undefined'
          ? undefined
          : new ResizeObserver(() => gate.request());
      observer?.observe(wrap);
      fit();
      strip.addEventListener('wheel', wheel, { passive: false });
      return () => {
        observer?.disconnect();
        strip.removeEventListener('wheel', wheel);
        gate.dispose();
      };
    },
  );
  createEffect(
    () => props.harnesses.length,
    () => fit(),
  );
  createEffect(
    // Fresh object: re-reveal whenever the harness list or active id changes, even at the same index.
    () => ({
      active: props.harnesses.findIndex((harness) => harness.id === props.activeHarnessId),
    }),
    ({ active }) => {
      const tab = strip.querySelectorAll<HTMLButtonElement>('[role="tab"]')[active];
      if (tab) reveal(tab);
      else sync();
    },
  );

  const activeIndex = () =>
    props.harnesses.findIndex((harness) => harness.id === props.activeHarnessId);

  /** One tab's width, the step for a chevron press or a line of wheel scroll. */
  function slotWidth() {
    return strip.querySelector<HTMLElement>('[role="tab"]')?.offsetWidth || strip.clientWidth / 6;
  }

  /** One tab plus the gap after it: the distance between two tabs' starts. */
  function step() {
    return slotWidth() + (parseFloat(getComputedStyle(strip).columnGap) || 0);
  }

  function nudge(direction: -1 | 1) {
    const stride = step();
    const max = strip.scrollWidth - strip.clientWidth;
    const target = Math.min(
      max,
      Math.max(0, Math.round(strip.scrollLeft / stride + direction) * stride),
    );
    glide(target);
    const edges = getHarnessOverflow(target, strip.clientWidth, strip.scrollWidth);
    if (direction === -1 ? !edges.start : !edges.end) {
      strip
        .querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
    }
  }

  return (
    <div
      ref={wrap}
      class="ura-cmp-strip-wrap"
      data-overflowing={columns() === undefined ? undefined : 'true'}
    >
      <Show when={columns() !== undefined}>
        <button
          type="button"
          class="ura-cmp-chevron"
          data-side="start"
          aria-label={t('chat.composer.model.previousHarnesses')}
          disabled={!overflow().start}
          onClick={() => nudge(-1)}
        >
          <ChevronLeft class="ura-cmp-icon-sm" aria-hidden="true" />
        </button>
      </Show>
      <div
        ref={(el) => {
          strip = el;
          flipRef(el);
        }}
        class="ura-cmp-strip relative"
        style={columns() === undefined ? undefined : { '--ura-cmp-strip-cols': String(columns()) }}
        role="tablist"
        aria-label={t('chat.composer.model.harnesses')}
        onScroll={sync}
      >
        <Show when={activeIndex() >= 0}>
          {/* Slides to the selected tab on the snappy spring, so a pick springs into place. */}
          <span
            class="ura-cmp-strip-indicator"
            aria-hidden="true"
            style={{ '--ura-cmp-tab-index': String(activeIndex()) }}
          />
        </Show>
        <For each={props.harnesses}>
          {(harness, index) => (
            <button
              data-flip-item
              type="button"
              role="tab"
              id={`${props.panelId}-tab-${index()}`}
              class="ura-cmp-slot"
              aria-selected={harness.id === props.activeHarnessId ? 'true' : 'false'}
              aria-controls={harness.id === props.activeHarnessId ? props.panelId : undefined}
              tabindex={
                harness.id === props.activeHarnessId ||
                (index() === 0 &&
                  !props.harnesses.some((item) => item.id === props.activeHarnessId))
                  ? 0
                  : -1
              }
              aria-label={harness.name}
              aria-disabled={harness.unavailable ? 'true' : undefined}
              data-unavailable={harness.unavailable ? 'true' : undefined}
              aria-description={
                harness.unavailable ??
                (harness.inUse && harness.id !== props.activeHarnessId
                  ? t('chat.composer.model.harnessInUse')
                  : undefined)
              }
              title={
                harness.unavailable ? `${harness.name} · ${harness.unavailable}` : harness.name
              }
              onClick={() => {
                if (!harness.unavailable) props.onSelectTab(harness.id);
              }}
              onKeyDown={(event) => selectWithKey(event, index())}
            >
              <span aria-hidden="true" class="ura-cmp-trigger-icon">
                {harness.icon}
              </span>
              <Show when={harness.inUse && harness.id !== props.activeHarnessId}>
                <span class="ura-cmp-live-dot" aria-hidden="true" />
              </Show>
            </button>
          )}
        </For>
      </div>
      <Show when={columns() !== undefined}>
        <button
          type="button"
          class="ura-cmp-chevron"
          data-side="end"
          aria-label={t('chat.composer.model.nextHarnesses')}
          disabled={!overflow().end}
          onClick={() => nudge(1)}
        >
          <ChevronRight class="ura-cmp-icon-sm" aria-hidden="true" />
        </button>
      </Show>
    </div>
  );
}
