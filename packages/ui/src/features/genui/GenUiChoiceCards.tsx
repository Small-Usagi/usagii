import type { JSX } from '@solidjs/web';
import { createUniqueId, For, Show } from 'solid-js';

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
 *   `repeat(auto-fit, minmax(min(100%, 176px), 1fr))`. Each card shows its label with a radio circle on the
 *   right, a description that wraps to three lines, and an optional footer with `meta` on the left and a mono
 *   `tag` on the right.
 * - Checked state is an accent border and a faint accent fill, plus the filled radio dot; forced colours keep a
 *   solid outline. Reduced motion removes transitions.
 * - Roving tabIndex: the checked card is the single tab stop, or the first card when none is checked. Arrow keys
 *   move (wrapping) and select, Home/End jump to the ends, Space and Enter select; click selects.
 * - Controlled: never changes `value` itself, and never calls `onChange` for the checked card or while disabled.
 * @consumers `GenUiChoice` single-select card layout
 */
export function GenUiChoiceCards(props: GenUiChoiceCardsProps): JSX.Element {
  const groupId = createUniqueId();
  const cardRefs: Array<HTMLDivElement | undefined> = [];

  const tabStop = (): number => {
    const checked = props.items.findIndex((item) => item.id === props.value);
    return checked >= 0 ? checked : 0;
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
    cardRefs[next]?.focus();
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
      role="radiogroup"
      aria-label={props.ariaLabel}
      aria-disabled={props.disabled ? 'true' : undefined}
      class="ura-genui-choice-cards"
    >
      <For each={props.items}>
        {(item, i) => {
          const checked = (): boolean => item.id === props.value;
          const descId = (): string => `${groupId}-${i()}-desc`;
          return (
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radio-group card pattern; a card holds a title, description and footer that a native radio input cannot label as one target
            // biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex
            <div
              ref={(el) => {
                cardRefs[i()] = el;
              }}
              role="radio"
              class="ura-genui-choice-card"
              tabindex={tabStop() === i() ? 0 : -1}
              aria-checked={checked() ? 'true' : 'false'}
              aria-disabled={props.disabled ? 'true' : undefined}
              aria-describedby={item.description ? descId() : undefined}
              data-checked={checked() ? 'true' : undefined}
              onClick={() => {
                cardRefs[i()]?.focus();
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
