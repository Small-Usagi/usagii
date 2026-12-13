import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { ChevronLeft, ChevronRight } from '../../../primitives/icon';
import { createFlipList } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';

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
  let strip!: HTMLDivElement;
  const sync = () =>
    setOverflow(getHarnessOverflow(strip.scrollLeft, strip.clientWidth, strip.scrollWidth));

  function reveal(tab: HTMLButtonElement) {
    const outer = strip.getBoundingClientRect();
    const inner = tab.getBoundingClientRect();
    if (inner.left < outer.left) strip.scrollLeft += inner.left - outer.left;
    if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right;
    sync();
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
        strip.scrollLeft += raw * unit;
        sync();
      };
      const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sync);
      observer?.observe(strip);
      strip.addEventListener('wheel', wheel, { passive: false });
      return () => {
        observer?.disconnect();
        strip.removeEventListener('wheel', wheel);
      };
    },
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

  function nudge(direction: -1 | 1) {
    strip.scrollLeft += direction * slotWidth();
    sync();
    const edges = overflow();
    if (direction === -1 ? !edges.start : !edges.end) {
      strip
        .querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
    }
  }

  return (
    <div class="ura-cmp-strip-wrap">
      <div
        ref={(el) => {
          strip = el;
          flipRef(el);
        }}
        class="ura-cmp-strip relative"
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
      <Show when={overflow().start}>
        <button
          type="button"
          class="ura-cmp-chevron"
          data-side="start"
          aria-label={t('chat.composer.model.previousHarnesses')}
          onClick={() => nudge(-1)}
        >
          <ChevronLeft class="ura-cmp-icon-sm" aria-hidden="true" />
        </button>
      </Show>
      <Show when={overflow().end}>
        <button
          type="button"
          class="ura-cmp-chevron"
          data-side="end"
          aria-label={t('chat.composer.model.nextHarnesses')}
          onClick={() => nudge(1)}
        >
          <ChevronRight class="ura-cmp-icon-sm" aria-hidden="true" />
        </button>
      </Show>
    </div>
  );
}
