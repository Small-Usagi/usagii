import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { ownerWindowOf } from '../../lib/own-window';
import { Plus, Search } from '../icon';
import {
  notifyPopoverGeometryChanged,
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../modal/modal-overlay-bridge';
import { createPopoverBloom, PopoverPortal } from '../overlay/PopoverPortal';
import {
  clampFloatingPopover,
  createPrimitiveId,
  POPOVER_ITEM_BASE_CLASS,
  POPOVER_SECTION_LABEL_CLASS,
  POPOVER_SURFACE_CLASS,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from '../shared';
import { CheckIcon, ChevronDownIcon } from '../shared-icons';

/**
 * Option entry rendered inside {@link Select}.
 */
export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  /** Small glyph before the label, drawn in the list only. */
  readonly icon?: () => JSX.Element;
  readonly group?: string;
  readonly detail?: JSX.Element;
  readonly badge?: JSX.Element;
  readonly disabled?: boolean;
}

/**
 * Props for {@link Select}.
 */
export interface SelectProps<T extends string = string> {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly hideLabel?: boolean;
  readonly value: T;
  readonly displayValue?: string;
  readonly compact?: boolean;
  readonly menuClass?: string;
  /** Minimum width of the listbox in px; for wide menus such as device presets. */
  readonly menuMinWidth?: number;
  readonly options: readonly SelectOption<T>[];
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  /** `icon`: a 32px circular icon-only trigger (design guide: composer/toolbar icon pill); needs `icon`. */
  readonly variant?: 'default' | 'ghost' | 'icon';
  /** Glyph shown by the `icon` variant; the selected label moves to the tooltip. */
  readonly icon?: JSX.Element;
  /** Small mark before the chosen label in the closed control. */
  readonly leading?: JSX.Element;
  readonly placement?: 'down' | 'up';
  readonly align?: 'start' | 'end';
  readonly locale?: SupportedLocale;
  /**
   * Corner mode for the surface's own rows. `'token'` (default) keeps the fixed 8px row radius;
   * `'concentric'` draws each row's corner parallel to the surface's, `outer - inset - border`
   * (`14 - 6 - 1 = 7px`). The radius context is published either way, so a child with
   * `rounded-concentric` is concentric in both modes.
   */
  readonly corners?: 'token' | 'concentric';
  /**
   * Filter field above the options. Typing narrows them by label and group, case-insensitively; arrows, Enter and
   * Escape keep working from the field. On by default once there are {@link SELECT_SEARCH_MIN_OPTIONS} or more
   * options (with the generic "Search" placeholder); pass a config to word it, or `false` to keep it off.
   */
  readonly search?: SelectSearch | false;
  readonly onChange: (value: T) => void;
}

/** Lists this long get the search field without asking for it. */
export const SELECT_SEARCH_MIN_OPTIONS = 10;

/** Value of the "create" row; no real option can hold a NUL character. */
const CREATE_ROW = '\0create';

/** Search field config for {@link Select}. */
export interface SelectSearch {
  readonly placeholder: string;
  /** Accessible name of the field; defaults to `placeholder`. */
  readonly label?: string;
  /** Shown when nothing matches; defaults to the primitive's empty-list text. */
  readonly emptyLabel?: string;
  /** Offers to make what was typed when no option has that label. */
  readonly create?: SelectCreate;
}

/** "Create what I typed" row of a searchable {@link Select}. */
export interface SelectCreate {
  /** Text of the row, e.g. `Create "Git"`. */
  readonly label: (name: string) => string;
  /** Why the typed name can't be used; shown in place of the row. */
  readonly problem?: (name: string) => string | undefined;
  readonly onCreate: (name: string) => void;
}

function findFirstEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  return options.findIndex((option) => !option.disabled);
}

function findLastEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) {
      return i;
    }
  }
  return -1;
}

function findNextEnabledIndex<T extends string>(
  options: readonly SelectOption<T>[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const count = options.length;
  if (count === 0) {
    return -1;
  }
  const start = currentIndex < 0 ? (delta === 1 ? -1 : count) : currentIndex;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (start + delta * step + count * step) % count;
    if (!options[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

/**
 * @primitive Select
 * @invariants
 * - `12px` (`rounded-control`) filled dropdown field (`36px` default / `28px` compact) with a shared rotating chevron and a frosted translucent floating listbox (`rounded-floating`, `8px` list rows, `.smart-scroll`).
 * - `corners="token" | "concentric"` (default `"token"`): concentric options follow the listbox corner, `14 - 6 - 1 = 7px`, instead of the 8px row token.
 * - Uses the retained origin bloom of `<PopoverPortal bloom />` and registers with `OverlayBoundsRegistry` through exit so `<WebView2Surface />` swaps atomically without layout shifts or clipping.
 * - Supports optional `compact` sizing, `displayValue`, and grouped/detailed option items (`group`, `detail`) while preserving full ARIA combobox semantics.
 * - `search`: a filter field heads the surface (it takes focus on open) and only the options scroll beneath it
 *   (`max-height: 320px`); it is outside `role="listbox"`, which then wraps just the options. On automatically at
 *   `SELECT_SEARCH_MIN_OPTIONS` (10) or more options with the catalog's "Search" / "No matches"; `search={false}` opts out.
 * - `search.create`: a last row makes an option of the typed text (trimmed), unless a label already matches it whatever
 *   the case; Enter picks it like any option. `problem` replaces the row with the reason it can't be made.
 * @consumers `AppearancePanel`, `DeviceEmulationBar`, composer/settings option pickers
 */
export function Select<T extends string = string>(props: SelectProps<T>): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const triggerId = createPrimitiveId('select', props.id);
  const listboxId = `${triggerId}-listbox`;
  const errorId = `${triggerId}-error`;
  const statusId = `${triggerId}-status`;
  const optionId = (index: number): string => `${triggerId}-option-${index}`;

  const [open, setOpen] = createSignal(false);
  const bloom = createPopoverBloom(open);
  const [activeIndex, setActiveIndex] = createSignal(-1);
  const [listboxEl, setListboxEl] = createSignal<HTMLDivElement>();
  const [searchEl, setSearchEl] = createSignal<HTMLInputElement>();
  const [query, setQuery] = createSignal('');
  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;

  const search = createMemo((): SelectSearch | undefined => {
    if (props.search === false) return undefined;
    if (props.search) return props.search;
    return props.options.length >= SELECT_SEARCH_MIN_OPTIONS
      ? { placeholder: t('primitive.search'), emptyLabel: t('primitive.noMatches') }
      : undefined;
  });

  // The options on screen: all of them, or those matching the search field.
  const filterOptions = (text: string): readonly SelectOption<T>[] => {
    const needle = search() ? text.trim().toLowerCase() : '';
    if (!needle) return props.options;
    return props.options.filter(
      (option) =>
        option.label.toLowerCase().includes(needle) ||
        (option.group?.toLowerCase().includes(needle) ?? false),
    );
  };
  const typed = (text: string): string => text.trim().replace(/\s+/g, ' ');
  /** The name the typed text would create, or nothing when an option already has it. */
  const newName = (text: string): string | undefined => {
    const name = typed(text);
    if (!search()?.create || name === '') return undefined;
    const known = props.options.some((option) => option.label.toLowerCase() === name.toLowerCase());
    return known ? undefined : name;
  };
  const createProblem = (text: string): string | undefined => {
    const name = newName(text);
    return name === undefined ? undefined : search()?.create?.problem?.(name);
  };
  const rowsFor = (text: string): readonly SelectOption<T>[] => {
    const found = filterOptions(text);
    const name = newName(text);
    if (name === undefined || createProblem(text) !== undefined) return found;
    return [
      ...found,
      {
        value: CREATE_ROW as T,
        label: search()?.create?.label(name) ?? name,
        icon: () => <Plus class="stroke-icon w-4 h-4" aria-hidden="true" />,
      },
    ];
  };
  const visible = createMemo(() => rowsFor(query()));

  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const isIcon = (): boolean => props.variant === 'icon' && props.icon !== undefined;
  const selectedOption = (): SelectOption<T> | undefined =>
    props.options.find((option) => option.value === props.value);
  const triggerLabel = (): string => props.displayValue ?? selectedOption()?.label ?? '';

  const initialActiveIndex = (): number => {
    const currentIdx = visible().findIndex(
      (option) => option.value === props.value && !option.disabled,
    );
    return currentIdx >= 0 ? currentIdx : findFirstEnabledIndex(visible());
  };

  const activeDescendantId = (): string | undefined => {
    const idx = activeIndex();
    return open() && idx >= 0 ? optionId(idx) : undefined;
  };

  const openListbox = (): void => {
    if (props.disabled) {
      return;
    }
    setActiveIndex(initialActiveIndex());
    setOpen(true);
  };

  const closeListbox = (restoreFocus: boolean): void => {
    setOpen(false);
    setActiveIndex(-1);
    setQuery('');
    if (restoreFocus) {
      triggerEl?.focus();
    }
  };

  const commitIndex = (index: number): void => {
    const option = visible()[index];
    if (!open() || !option || option.disabled) {
      return;
    }
    const name = newName(query());
    if (option.value === CREATE_ROW && name !== undefined) search()?.create?.onCreate(name);
    else props.onChange(option.value);
    closeListbox(true);
  };

  const toggleListbox = (): void => {
    if (open()) {
      closeListbox(false);
    } else {
      openListbox();
    }
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (!open()) {
          openListbox();
        } else {
          setActiveIndex(findNextEnabledIndex(visible(), activeIndex(), 1));
        }
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (!open()) {
          openListbox();
        } else {
          setActiveIndex(findNextEnabledIndex(visible(), activeIndex(), -1));
        }
        break;
      }
      case 'Home': {
        if (open()) {
          event.preventDefault();
          setActiveIndex(findFirstEnabledIndex(visible()));
        }
        break;
      }
      case 'End': {
        if (open()) {
          event.preventDefault();
          setActiveIndex(findLastEnabledIndex(visible()));
        }
        break;
      }
      case 'Enter':
      case ' ': {
        if (open()) {
          event.preventDefault();
          commitIndex(activeIndex());
        }
        break;
      }
      case 'Escape': {
        if (open()) {
          event.preventDefault();
          closeListbox(true);
        }
        break;
      }
      default:
        break;
    }
  };

  createEffect(
    () => [bloom.present(), listboxEl()] as const,
    ([isPresent, el]) => {
      if (!isPresent) {
        if (el && !el.isConnected) setListboxEl(undefined);
        return undefined;
      }
      if (!el) return undefined;
      setPopoverOverlayActive(true);
      const unregister = registerPopoverOverlayElement(el);
      const rafId =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => notifyPopoverGeometryChanged())
          : undefined;
      return () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        unregister();
        setPopoverOverlayActive(false);
      };
    },
  );

  createEffect(
    () => open(),
    (openNow) => {
      if (!openNow) {
        return undefined;
      }
      const handlePointerDown = (event: PointerEvent): void => {
        const target = event.target;
        if (target instanceof Node && (rootEl?.contains(target) || listboxEl()?.contains(target))) {
          return;
        }
        closeListbox(false);
      };
      const handleWindowBlur = (): void => closeListbox(false);
      const view = ownerWindowOf(rootEl);
      view.document.addEventListener('pointerdown', handlePointerDown);
      view.addEventListener('blur', handleWindowBlur);
      return () => {
        view.document.removeEventListener('pointerdown', handlePointerDown);
        view.removeEventListener('blur', handleWindowBlur);
      };
    },
  );

  // A searchable list takes focus in its field once it is on screen, so typing filters at once.
  createEffect(
    () => [bloom.present(), searchEl()] as const,
    ([isPresent, el]) => {
      if (!isPresent || !el || typeof requestAnimationFrame !== 'function') return undefined;
      const rafId = requestAnimationFrame(() => el.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(rafId);
    },
  );

  return (
    <div
      ref={(el) => {
        rootEl = el;
      }}
      class={cn(
        'relative flex flex-col font-ui',
        !props.hideLabel && 'gap-2',
        Boolean(props.compact) && 'min-w-0',
      )}
    >
      <label
        for={triggerId}
        class={cn('text-body font-label text-fg-primary', Boolean(props.hideLabel) && 'sr-only')}
      >
        {props.label}
      </label>
      <button
        ref={(el) => {
          triggerEl = el;
        }}
        id={triggerId}
        type="button"
        role="combobox"
        disabled={props.disabled}
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendantId()}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-describedby={hasError() ? errorId : undefined}
        title={
          isIcon() && typeof props.label === 'string'
            ? `${props.label}: ${triggerLabel()}`
            : undefined
        }
        class={cn(
          'border border-solid flex items-center gap-2 font-label focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-element-fill-rest disabled:text-fg-disabled disabled:cursor-not-allowed transition-colors duration-fast ease-motion cursor-pointer',
          !isIcon() && 'w-full justify-between',
          props.variant !== 'ghost' &&
            !isIcon() &&
            'ura-select-trigger rounded-control bg-element-fill-rest min-h-control-height px-control-padding-inline py-control-padding-block text-body text-fg-primary hover:bg-element-fill-hover focus-visible:border-accent-solid',
          Boolean(props.compact) && !isIcon() && 'ura-select-compact',
          props.variant !== 'ghost' && !isIcon() && !hasError() && 'border-edge-container',
          props.variant === 'ghost' &&
            !hasError() &&
            'rounded-pill bg-transparent border-transparent px-3 py-1 text-caption text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary',
          isIcon() &&
            !hasError() &&
            'rounded-pill w-8 h-8 p-0 justify-center bg-transparent border-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-expanded:bg-element-fill-selected aria-expanded:text-fg-primary',
          hasError() && 'border-safety-error-border',
        )}
        onClick={toggleListbox}
        onKeyDown={handleKeyDown}
      >
        <Show
          when={isIcon()}
          fallback={
            <>
              <Show when={props.leading} fallback={<span class="truncate">{triggerLabel()}</span>}>
                <span class="inline-flex items-center gap-2 min-w-0">
                  {props.leading}
                  <span class="truncate">{triggerLabel()}</span>
                </span>
              </Show>
              <span
                class="ura-chevron ura-select-chevron inline-flex shrink-0 text-fg-muted"
                data-open={open() ? 'true' : 'false'}
              >
                <ChevronDownIcon />
              </span>
            </>
          }
        >
          {props.icon}
        </Show>
      </button>
      <PopoverPortal
        open={open()}
        bloom={bloom}
        anchorEl={() => triggerEl}
        panelEl={listboxEl}
        placement={props.placement}
        align={props.align}
        matchAnchorWidth
      >
        <div
          ref={(el) => {
            setListboxEl(el);
            clampFloatingPopover(el);
          }}
          id={search() ? `${listboxId}-surface` : listboxId}
          role={search() ? undefined : 'listbox'}
          data-corners={props.corners === 'concentric' ? 'concentric' : undefined}
          data-searchable={search() ? 'true' : undefined}
          aria-hidden={!open() ? 'true' : undefined}
          class={cn(
            'ura-popover-portal-surface whitespace-nowrap',
            POPOVER_SURFACE_CLASS,
            props.menuClass,
          )}
          style={props.menuMinWidth ? { 'min-width': `${props.menuMinWidth}px` } : undefined}
        >
          <Show when={search()}>
            {(config) => (
              <div class="ura-select-search">
                <Search class="ura-select-search-icon stroke-icon" aria-hidden="true" />
                <input
                  ref={setSearchEl}
                  type="search"
                  class="ura-select-search-input"
                  placeholder={config().placeholder}
                  aria-label={config().label ?? config().placeholder}
                  aria-controls={listboxId}
                  aria-activedescendant={activeDescendantId()}
                  aria-autocomplete="list"
                  spellcheck="false"
                  autocomplete="off"
                  value={query()}
                  onInput={(event) => {
                    const next = event.currentTarget.value;
                    setQuery(next);
                    // The memo settles after this handler; derive the new first match from the text itself.
                    setActiveIndex(findFirstEnabledIndex(rowsFor(next)));
                  }}
                  onKeyDown={(event) => {
                    // The field keeps Space, Home and End for editing text.
                    if (event.key === ' ' || event.key === 'Home' || event.key === 'End') return;
                    handleKeyDown(event);
                  }}
                />
              </div>
            )}
          </Show>
          <Show when={search()} fallback={optionRows()}>
            <div
              id={listboxId}
              role="listbox"
              class="ura-select-search-list scrollbar-ura smart-scroll"
            >
              {optionRows()}
            </div>
          </Show>
        </div>
      </PopoverPortal>
      <Show when={props.loading}>
        <PrimitiveStatusNote id={statusId} loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={errorId} message={message()} />}
      </Show>
    </div>
  );

  function optionRows(): JSX.Element {
    return (
      <Show
        when={visible().length > 0}
        fallback={
          <div class="px-3 py-2 text-caption text-fg-muted whitespace-normal" role="status">
            {createProblem(query()) ?? search()?.emptyLabel ?? t('primitive.emptyList')}
          </div>
        }
      >
        <For each={visible()}>
          {(option, index) => {
            const isSelected = (): boolean => option.value === props.value;
            const isActive = (): boolean => index() === activeIndex();
            const prevGroup = (): string | undefined =>
              index() > 0 ? visible()[index() - 1]?.group : undefined;
            const showGroupHeader = (): boolean =>
              Boolean(option.group && option.group !== prevGroup());
            return (
              <>
                <Show when={showGroupHeader()}>
                  <div
                    role="presentation"
                    class={cn(
                      POPOVER_SECTION_LABEL_CLASS,
                      index() > 0 && 'ura-divider-t mt-1 pt-2',
                    )}
                  >
                    {option.group}
                  </div>
                </Show>
                {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
                <div
                  id={optionId(index())}
                  role="option"
                  tabindex={-1}
                  aria-selected={isSelected() ? 'true' : 'false'}
                  aria-disabled={option.disabled ? 'true' : undefined}
                  style={{ '--ura-row-i': String(index()) }}
                  class={cn(
                    'ura-cascade-row',
                    POPOVER_ITEM_BASE_CLASS,
                    isSelected() && 'bg-element-fill-selected text-fg-primary',
                    !isSelected() && isActive() && 'bg-element-fill-hover text-fg-primary',
                    !isSelected() &&
                      !isActive() &&
                      !option.disabled &&
                      'bg-transparent text-fg-primary hover:bg-element-fill-hover',
                    Boolean(option.disabled) &&
                      'bg-transparent text-fg-disabled cursor-not-allowed',
                  )}
                  onClick={() => commitIndex(index())}
                  onKeyDown={(event) => {
                    if (open()) handleKeyDown(event);
                  }}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <Show when={option.icon}>
                      {(icon) => (
                        <span class="inline-flex shrink-0 text-fg-secondary">{icon()()}</span>
                      )}
                    </Show>
                    <span class="truncate">{option.label}</span>
                    <Show when={option.badge}>{option.badge}</Show>
                  </span>
                  <Show
                    when={option.detail !== undefined}
                    fallback={
                      <Show when={isSelected()}>
                        <span class="inline-flex items-center gap-1 text-caption text-fg-secondary">
                          <CheckIcon />
                          <span>{t('primitive.selected')}</span>
                        </span>
                      </Show>
                    }
                  >
                    <span class="ml-auto font-ui tabular-nums text-caption text-fg-muted shrink-0">
                      {option.detail}
                    </span>
                  </Show>
                </div>
              </>
            );
          }}
        </For>
      </Show>
    );
  }
}
