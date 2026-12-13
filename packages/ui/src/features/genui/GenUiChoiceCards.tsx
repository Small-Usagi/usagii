import type { JSX } from '@solidjs/web';
import { createEffect, createUniqueId, For, Show } from 'solid-js';
import { currentTranslateXY } from '../../primitives/controls/ChoiceCardGrid';
import { isInstantMotion, motionAnimate, stopMotion } from '../../primitives/motion';

/** One tactile card in {@link GenUiChoiceCards}. */
export interface GenUiChoiceCardItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Footer text on the left, such as "2 panes". */
  readonly meta?: string;
  /** Footer tag on the right, such as "Default". */
  readonly tag?: string;
}

/** Props for {@link GenUiChoiceCards}. */
export interface GenUiChoiceCardsProps {
  readonly ariaLabel: string;
  readonly value: string | null;
  readonly onChange: (id: string) => void;
  readonly items: readonly GenUiChoiceCardItem[];
  readonly disabled?: boolean;
}

/**
 * @primitive GenUiChoiceCards
 * @invariants
 * - GenUI-only card layout for `Choice` (`layout: 'cards'`): a radio group of tactile cards on
 *   `repeat(auto-fit, minmax(min(100%, 176px), 1fr))`. Each card is a `--ura-radius-control` (12px) surface with
 *   its label and a radio circle on the right, a muted description that wraps to three lines, and an optional
 *   footer under a hairline with mono `meta` on the left and mono `tag` on the right.
 * - Checked state is one accent ring with a see-through accent fill, laid over the cards so it stays in front while
 *   it slides between them on the `soft` spring, and the radio fills with an accent dot. The slide is
 *   the same motion as `ChoiceCardGrid`. Cards press to `scale(0.985)`. Forced colours keep a solid outline;
 *   reduced or instant motion moves the ring without the slide.
 * - Roving tabIndex: the checked card is the single tab stop, or the first card when none is checked. Arrow keys
 *   move (wrapping) and select, Home/End jump to the ends, Space and Enter select; click selects.
 * - Controlled: never changes `value` itself, and never calls `onChange` for the checked card or while disabled.
 * @consumers `GenUiChoice` single-select card layout
 */
export function GenUiChoiceCards(props: GenUiChoiceCardsProps): JSX.Element {
  const groupId = createUniqueId();
  /** Cards by item id, so a reordered list still finds the right card. */
  const cardRefs = new Map<string, HTMLDivElement>();
  const cardAt = (index: number): HTMLDivElement | undefined => {
    const item = props.items[index];
    return item === undefined ? undefined : cardRefs.get(item.id);
  };
  let gridEl: HTMLDivElement | undefined;
  let highlightEl: HTMLSpanElement | undefined;
  let prevPos: { x: number; y: number } | null = null;
  let hasInitialized = false;

  /** Moves the shared accent ring onto the checked card, sliding when it changes cards. */
  const placeHighlight = (animate: boolean): void => {
    if (!highlightEl) return;
    const active = cardRefs.get(props.value ?? '');
    if (!active || active.offsetWidth <= 0 || active.offsetHeight <= 0) {
      highlightEl.style.visibility = 'hidden';
      prevPos = null;
      return;
    }
    const left = active.offsetLeft;
    const top = active.offsetTop;
    const current = prevPos === null ? { x: left, y: top } : currentTranslateXY(highlightEl);
    highlightEl.style.visibility = 'visible';
    highlightEl.style.width = `${active.offsetWidth}px`;
    highlightEl.style.height = `${active.offsetHeight}px`;
    prevPos = { x: left, y: top };
    const moved = Math.abs(current.x - left) >= 0.5 || Math.abs(current.y - top) >= 0.5;
    if (!animate || !moved || isInstantMotion()) {
      // Stop a glide in flight first, or it would overwrite this direct placement.
      stopMotion(highlightEl);
      highlightEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      return;
    }
    void motionAnimate(
      highlightEl,
      {
        transform: [
          `translate3d(${current.x}px, ${current.y}px, 0)`,
          `translate3d(${left}px, ${top}px, 0)`,
        ],
      },
      { spring: 'soft', settle: 'keep' },
    );
  };

  createEffect(
    () => ({ value: props.value, ids: props.items.map((item) => item.id).join('|') }),
    () => {
      // Forget cards whose items left the list. Read whole ids, since an id may itself contain "|".
      const live = new Set(props.items.map((item) => item.id));
      for (const id of cardRefs.keys()) if (!live.has(id)) cardRefs.delete(id);
      const shouldAnimate = hasInitialized;
      hasInitialized = true;
      placeHighlight(shouldAnimate);
    },
  );

  createEffect(
    () => undefined,
    () => {
      placeHighlight(false);
      if (!gridEl || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => placeHighlight(false));
      ro.observe(gridEl);
      return () => {
        ro.disconnect();
        if (highlightEl) stopMotion(highlightEl);
      };
    },
  );

  const tabStop = (): number => {
    const checked = props.items.findIndex((item) => item.id === props.value);
    return Math.max(checked, 0);
  };

  const select = (index: number): void => {
    if (props.disabled) return;
    const item = props.items[index];
    if (item === undefined || item.id === props.value) return;
    props.onChange(item.id);
  };

  const moveTo = (index: number): void => {
    const count = props.items.length;
    if (count === 0) return;
    const next = ((index % count) + count) % count;
    cardAt(next)?.focus();
    select(next);
  };

  const handleKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) return;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        moveTo(index + 1);
        return;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        moveTo(index - 1);
        return;
      case 'Home':
        event.preventDefault();
        moveTo(0);
        return;
      case 'End':
        event.preventDefault();
        moveTo(props.items.length - 1);
        return;
      case ' ':
      case 'Enter':
        event.preventDefault();
        select(index);
        return;
      default:
        return;
    }
  };

  return (
    <div
      ref={(el) => {
        gridEl = el;
      }}
      role="radiogroup"
      aria-label={props.ariaLabel}
      aria-disabled={props.disabled ? 'true' : undefined}
      class="ura-genui-choice-cards"
    >
      <span
        ref={(el) => {
          highlightEl = el;
        }}
        class="ura-genui-choice-card-highlight"
        aria-hidden="true"
      />
      <For each={props.items}>
        {(item, i) => {
          const checked = (): boolean => item.id === props.value;
          const descId = (): string => `${groupId}-${i()}-desc`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radio-group card pattern; a card holds a title, description and footer that a native radio input cannot label as one target
            // biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex
            <div
              ref={(el) => {
                cardRefs.set(item.id, el);
              }}
              role="radio"
              class="ura-genui-choice-card"
              tabindex={tabStop() === i() ? 0 : -1}
              aria-checked={checked() ? 'true' : 'false'}
              aria-disabled={props.disabled ? 'true' : undefined}
              aria-describedby={item.description ? descId() : undefined}
              data-checked={checked() ? 'true' : undefined}
              onClick={() => {
                cardAt(i())?.focus();
                select(i());
              }}
              onKeyDown={(event) => handleKeyDown(i(), event)}
            >
              <div class="ura-genui-choice-card-head">
                <span class="ura-genui-choice-card-label">{item.label}</span>
                <span class="ura-genui-choice-card-radio" aria-hidden="true" />
              </div>
              <Show when={item.description}>
                <p id={descId()} class="ura-genui-choice-card-desc">
                  {item.description}
                </p>
              </Show>
              <Show when={item.meta || item.tag}>
                <div class="ura-genui-choice-card-foot">
                  <span class="ura-genui-choice-card-meta">{item.meta}</span>
                  <Show when={item.tag}>
                    <span class="ura-genui-choice-card-tag">{item.tag}</span>
                  </Show>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
