import type { JSX } from '@solidjs/web';
import { For, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { DashedOutline } from '../display/DashedOutline';
import { Plus } from '../icon';
import { createFlipList } from '../motion';
import type { ChoiceCardBadge } from './ChoiceCardGrid';

/** One openable card in an {@link ActionCardGrid}. */
export interface ActionCardItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Small mono status chips at the card's top-right (same chip grammar as `ChoiceCardGrid`). */
  readonly chips?: readonly ChoiceCardBadge[];
  /** Small visual before the label (e.g. a letter mark); decorative, the label names the card. */
  readonly leading?: () => JSX.Element;
  /**
   * Control at the card's top-right, rendered beside the open target and never inside it. Its presence
   * selects the split layout, so the card surface wraps the open target and the control.
   */
  readonly trailing?: () => JSX.Element;
  /**
   * Metadata row below a thin divider, outside the open target. Its presence selects the split layout;
   * interactive controls belong in `trailing`.
   */
  readonly footer?: () => JSX.Element;
  /** The card is a link that opens this address in the browser, instead of calling `onOpen`. */
  readonly href?: string;
  /** Accessible name of the open target when the label alone doesn't say what opens. */
  readonly openLabel?: string;
  readonly disabled?: boolean;
  /** Highlights the card border in safety-error tones when the item needs user attention. */
  readonly error?: boolean;
  /** Optional native tooltip describing the card's status or error. */
  readonly title?: string;
}

/** Optional dashed-outline action card rendered as the first slot in an {@link ActionCardGrid}. */
export interface ActionCardLeadingAction {
  readonly label: string;
  readonly description?: string;
  readonly ariaLabel?: string;
  readonly onClick: () => void;
}

/** Props for {@link ActionCardGrid}. */
export interface ActionCardGridProps {
  readonly ariaLabel: string;
  readonly items: readonly ActionCardItem[];
  /** Left out when the cards are links; a card without `href` then opens nothing. */
  readonly onOpen?: (id: string) => void;
  /** Optional external link handler for cards with `href` (e.g. Tauri `openExternal`). */
  readonly onOpenHref?: (url: string) => void;
  /** Optional dashed-outline "+" card rendered as the first slot in the grid. */
  readonly leadingAction?: ActionCardLeadingAction;
  /** Shown in place of the grid when `items` is empty and no `leadingAction` is supplied. */
  readonly empty?: JSX.Element;
  /** `tall` gives each card the taller height that fits a footer; `default` keeps the one-row height. */
  readonly density?: 'default' | 'tall';
  /**
   * Cards glide to their new place, fade in and fade out when `items` changes. Pass the same item objects between
   * updates (getters for values that change): a card is matched by its item's identity. Read once.
   */
  readonly animated?: boolean;
  readonly class?: string;
}

/**
 * @primitive ActionCardGrid
 * @invariants
 * - A labelled list of button cards on the same grid and card grammar as `<ChoiceCardGrid />`
 *   (`repeat(auto-fill, minmax(min(100%, var(--ura-choice-card-min)), 1fr))`, `12px` cards; one row: optional leading mark,
 *   label and description, then mono status chips pushed to the top-right and wrapping inside half the card),
 *   but each card *opens* something (`onOpen(id)`) instead of being a selected value: no checked state, native
 *   `<button>` semantics, so Tab moves card to card and Enter/Space open.
 * - Two columns when two `--ura-choice-card-min` cards and the gap fit; one column below that width, and never
 *   wider than its container. `data-narrow-columns="1"` marks the single-column count for that width.
 * - Fixed card height: `--ura-action-card-height` by default, `--ura-action-card-tall-height` for `density="tall"`.
 *   Label and description are one line each with an ellipsis.
 * - A card with neither `trailing` nor `footer` is one native button. A card with either is a split surface: the
 *   open target is a button wrapping only the card body, and `trailing` and `footer` are siblings of it inside the
 *   surface, never descendants of it.
 * - A card with `href` is a split surface whose open target is a native link to a new window. Without `href` and
 *   `onOpen` its body is plain text and the surface shows no pointer or hover.
 * - No interactive control is nested in the open target; a `trailing` control is the only place for a button, switch or menu.
 * - Disabled cards stay in the list (`disabled`, never `onOpen`).
 * - Optional `leadingAction` renders a dashed-outline "+" card as the first grid slot sharing the same card height and radius.
 * - `error` marks a card surface with `data-error="true"` (safety-error outline) while keeping the card openable so users can
 *   inspect and fix the issue. `title` is the surface's tooltip. Both land on the split surface for a split card and on the
 *   single button otherwise, so a plain card shows the same error and tooltip as a split one.
 * - `animated` is opt-in motion through `createFlipList`: moves glide, added cards rise in, removed cards leave an inert
 *   ghost. It needs stable item objects; rebuilt ones read as every card leaving and entering. No-op under reduced motion.
 * - Takes plain items only; zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers Settings Providers grid and Add provider catalog (`ProvidersPanel`), Settings Integrations, Browse harnesses
 *   (`BrowseHarnesses`). The Harnesses roster is not a consumer: its rows expand in place.
 */
export function ActionCardGrid(props: ActionCardGridProps): JSX.Element {
  const flip = untrack(() => props.animated) ? createFlipList({ spring: 'soft' }) : undefined;
  const classes = () =>
    cn(
      'ura-choice-grid ura-action-grid',
      props.density === 'tall' && 'ura-action-grid-tall',
      props.class,
    );

  const opens = (item: ActionCardItem): boolean =>
    item.href !== undefined || props.onOpen !== undefined;
  const isSplit = (item: ActionCardItem): boolean =>
    item.trailing !== undefined ||
    item.footer !== undefined ||
    item.href !== undefined ||
    !opens(item);

  const body = (item: ActionCardItem) => (
    <span class="ura-action-card-head">
      <Show when={item.leading}>
        {(leading) => (
          <span class="ura-action-card-leading" aria-hidden="true">
            {leading()()}
          </span>
        )}
      </Show>
      <span class="ura-choice-card-text">
        <span class="ura-action-card-title-row">
          <span class="ura-choice-card-label">{item.label}</span>
          <Show when={item.chips !== undefined && item.chips.length > 0}>
            <span class="ura-choice-card-badges ura-action-card-chips">
              <For each={item.chips}>
                {(chip) => (
                  <span class="ura-choice-card-chip" data-tone={chip.tone ?? 'neutral'}>
                    {chip.label}
                  </span>
                )}
              </For>
            </span>
          </Show>
        </span>
        <Show when={item.description}>
          <span class="ura-choice-card-description">{item.description}</span>
        </Show>
      </span>
    </span>
  );

  const openTarget = (item: ActionCardItem, split: boolean) => (
    <Show
      when={item.href}
      fallback={
        <Show
          when={opens(item)}
          fallback={<div class="ura-action-card ura-action-card-open">{body(item)}</div>}
        >
          <button
            type="button"
            class={
              split ? 'ura-action-card ura-action-card-open' : 'ura-choice-card ura-action-card'
            }
            disabled={item.disabled}
            aria-label={item.openLabel}
            data-error={!split && item.error ? 'true' : undefined}
            title={split ? undefined : item.title}
            onClick={() => props.onOpen?.(item.id)}
          >
            {body(item)}
          </button>
        </Show>
      }
    >
      {(href) => (
        <a
          class="ura-action-card ura-action-card-open"
          href={href()}
          target="_blank"
          rel="noreferrer"
          aria-label={item.openLabel}
          onClick={(event) => {
            if (!props.onOpenHref) return;
            event.preventDefault();
            props.onOpenHref(href());
          }}
        >
          {body(item)}
        </a>
      )}
    </Show>
  );

  return (
    <Show when={props.items.length > 0 || props.leadingAction !== undefined} fallback={props.empty}>
      <ul
        ref={(element) => flip?.(element)}
        aria-label={props.ariaLabel}
        class={classes()}
        data-narrow-columns="1"
      >
        <Show when={props.leadingAction}>
          {(action) => (
            <li class="ura-action-grid-item">
              <button
                type="button"
                class="ura-action-card-add"
                aria-label={action().ariaLabel ?? action().label}
                onClick={() => action().onClick()}
              >
                <DashedOutline />
                <span class="ura-action-card-add-icon" aria-hidden="true">
                  <Plus class="stroke-icon w-4 h-4" aria-hidden="true" />
                </span>
                <span class="ura-action-card-add-body">
                  <span class="ura-action-card-add-label">{action().label}</span>
                  <Show when={action().description}>
                    {(desc) => <span class="ura-action-card-add-desc">{desc()}</span>}
                  </Show>
                </span>
              </button>
            </li>
          )}
        </Show>
        <For each={props.items}>
          {(item) => (
            <li class="ura-action-grid-item" data-flip-item={flip ? '' : undefined}>
              <Show when={isSplit(item)} fallback={openTarget(item, false)}>
                <div
                  class="ura-action-card-split"
                  data-disabled={item.disabled ? 'true' : undefined}
                  data-static={opens(item) ? undefined : 'true'}
                  data-error={item.error ? 'true' : undefined}
                  title={item.title}
                >
                  {openTarget(item, true)}
                  <Show when={item.trailing}>
                    {(trailing) => <span class="ura-action-card-trailing">{trailing()()}</span>}
                  </Show>
                  <Show when={item.footer}>
                    {(footer) => <span class="ura-action-card-footer">{footer()()}</span>}
                  </Show>
                </div>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
