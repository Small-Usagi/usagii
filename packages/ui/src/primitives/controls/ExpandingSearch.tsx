import type { JSX } from '@solidjs/web';
import { createSignal, flush, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { Search, X } from '../icon';

/** Props for {@link ExpandingSearch}. */
export interface ExpandingSearchProps {
  /** Names the button and the field. */
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly onInput: (value: string) => void;
}

/**
 * @primitive ExpandingSearch
 * @invariants
 * - A 32px search button that opens into a field towards the left. The field lies over its neighbors, so nothing
 *   moves; it stays inside the nearest positioned parent's width only if the caller leaves 240px.
 * - Open while it has focus or text, so a filter is never hidden. Escape clears and closes it without closing the
 *   dialog around it, and focus goes back to the button.
 * - Closed, the field can't be reached by Tab or assistive tech.
 * - Reduced motion opens it at once.
 * @consumers `<SectionTabs tools>` (Keybindings, provider list), Providers, Integrations and harness install headings
 */
export function ExpandingSearch(props: ExpandingSearchProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [active, setActive] = createSignal(false);
  const open = () => active() || props.value !== '';
  let inputEl: HTMLInputElement | undefined;
  let buttonEl: HTMLButtonElement | undefined;

  const show = (): void => {
    setActive(true);
    flush();
    inputEl?.focus();
  };
  const close = (): void => {
    props.onInput('');
    setActive(false);
    flush();
    buttonEl?.focus();
  };

  return (
    <div class="ura-expanding-search" data-open={open() ? 'true' : undefined}>
      <div class="ura-expanding-search-field">
        <button
          ref={(el) => {
            buttonEl = el;
          }}
          type="button"
          class="ura-expanding-search-button"
          aria-label={props.label}
          aria-expanded={open() ? 'true' : 'false'}
          title={open() ? undefined : props.label}
          onClick={show}
        >
          <Search class="stroke-icon w-4 h-4" aria-hidden="true" />
        </button>
        <input
          ref={(el) => {
            inputEl = el;
          }}
          type="text"
          class="ura-expanding-search-input"
          aria-label={props.label}
          aria-hidden={open() ? undefined : 'true'}
          tabindex={open() ? undefined : -1}
          autocomplete="off"
          spellcheck="false"
          placeholder={props.placeholder ?? props.label}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onFocus={() => setActive(true)}
          onBlur={() => setActive(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        />
        <Show when={props.value !== ''}>
          <button
            type="button"
            class="ura-expanding-search-button"
            aria-label={t('primitive.clear')}
            onClick={close}
          >
            <X class="stroke-icon w-3 h-3" aria-hidden="true" />
          </button>
        </Show>
      </div>
    </div>
  );
}
