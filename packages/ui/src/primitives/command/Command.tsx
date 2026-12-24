import type { JSX } from '@solidjs/web';
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  untrack,
  useContext,
} from 'solid-js';
import { cn } from '../../lib/cn';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';
import { type CommandFilterFn, defaultCommandFilter } from './fuzzy';

/** Registered item record owned by `<CommandRoot />`. */
export interface CommandItemRecord {
  readonly id: string;
  readonly optionId: string;
  readonly value: string;
  readonly groupId: string | null;
  readonly keywords?: readonly string[];
  readonly disabled: boolean;
  readonly order: number;
  readonly onSelect: () => void;
}

/** Imperative controller exposed via `<CommandRoot controllerRef={...} />`. */
export interface CommandController {
  readonly listId: string;
  readonly search: () => string;
  readonly setSearch: (next: string) => void;
  readonly activeValue: () => string | null;
  readonly activeOptionId: () => string | undefined;
  readonly setActiveValue: (id: string | null) => void;
  readonly visibleCount: () => number;
  /**
   * Handles keyboard navigation (`ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, optional `Tab`,
   * and `Escape`). Returns `true` when the key was handled (and prevented).
   */
  readonly handleKeyDown: (event: KeyboardEvent) => boolean;
}

interface CommandContextValue extends CommandController {
  readonly label: () => string | undefined;
  readonly shouldFilter: () => boolean;
  readonly itemScore: (id: string) => number;
  readonly isItemVisible: (id: string) => boolean;
  readonly isGroupVisible: (groupId: string) => boolean;
  readonly registerItem: (record: Omit<CommandItemRecord, 'order'>) => void;
  readonly unregisterItem: (id: string) => void;
  readonly selectItem: (id: string) => void;
}

const CommandContext = createContext<CommandContextValue | null>(null);
const CommandGroupContext = createContext<string | null>(null);

function useCommandContext(): CommandContextValue {
  const ctx = useContext(CommandContext);
  if (!ctx) {
    throw new Error('Command sub-components must be rendered inside <CommandRoot />.');
  }
  return ctx;
}

/** Props for {@link CommandRoot}. */
export interface CommandRootProps {
  readonly id?: string;
  readonly label?: string;
  /** Controlled search string (when omitted, `<CommandRoot />` manages its own search state). */
  readonly search?: string;
  readonly onSearchChange?: (search: string) => void;
  /** Controlled active item id (when omitted, `<CommandRoot />` tracks the active item). */
  readonly value?: string | null;
  readonly onValueChange?: (value: string | null) => void;
  /** Custom fuzzy scorer, or `false` to disable client-side filtering (e.g. pre-filtered registry rows). */
  readonly filter?: CommandFilterFn | false;
  /** Wrap around when navigating past the first/last item (default `true`). */
  readonly loop?: boolean;
  /** Also select the active item on `Tab` (useful for composer trigger popovers; default `false`). */
  readonly selectOnTab?: boolean;
  readonly onEscape?: () => void;
  readonly controllerRef?: (controller: CommandController) => void;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandRoot
 * @invariants
 * - Native Solid 2.0 command-list state & keyboard navigation host (replaces legacy Solid 1.x `cmdk-solid`).
 * - Zero `features/*`, `adapters/*`, or domain schema imports; zero hardcoded hex colors or raw pixel radii.
 * - Exposes `controllerRef` + `handleKeyDown` so both `<CommandInput />` (inside `<ModalHost />`) and
 *   external inputs (like `<ComposerInlineEditor />` inside `<GlassPopover />`) can drive `ArrowUp` /
 *   `ArrowDown` / `Home` / `End` / `Enter` / `Tab` / `Escape` without stealing focus.
 * - Uses `EXTERNAL_STORE_SIGNAL` for item registration so mount/unmount cleanups never trigger Solid 2.0
 *   `REACTIVE_WRITE_IN_OWNED_SCOPE`.
 * @consumers `<CommandPalette />` (`ModalRegistry`), `<ComposerTriggerPopover />`
 */
export function CommandRoot(props: CommandRootProps): JSX.Element {
  const fallbackId = createUniqueId();
  const listId = untrack(() => props.id ?? `ura-cmd-list-${fallbackId}`);
  const [internalSearch, setInternalSearch] = createSignal('');
  const [internalValue, setInternalValue] = createSignal<string | null>(null);
  const [itemsMap, rawSetItemsMap] = createSignal<ReadonlyMap<string, CommandItemRecord>>(
    new Map(),
    EXTERNAL_STORE_SIGNAL,
  );
  const setItemsMap: typeof rawSetItemsMap = (next) => syncFlush(() => rawSetItemsMap(next));
  let orderCounter = 0;

  const search = (): string => (props.search !== undefined ? props.search : internalSearch());
  const setSearch = (next: string): void => {
    if (props.search === undefined) setInternalSearch(next);
    props.onSearchChange?.(next);
  };

  const shouldFilter = (): boolean => props.filter !== false;

  const scoredItems = createMemo(() => {
    const query = search();
    const filterFn = props.filter === false ? null : (props.filter ?? defaultCommandFilter);
    const list = [...itemsMap().values()].sort((a, b) => a.order - b.order);
    const scores = new Map<string, number>();
    const visible: CommandItemRecord[] = [];
    for (const item of list) {
      const score = filterFn ? filterFn(item.value, query, item.keywords) : 1;
      scores.set(item.id, score);
      if (score > 0) visible.push(item);
    }
    if (filterFn && query.trim().length > 0) {
      visible.sort((a, b) => {
        const diff = (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0);
        return diff !== 0 ? diff : a.order - b.order;
      });
    }
    return { scores, visible };
  });

  const visibleItems = (): readonly CommandItemRecord[] => scoredItems().visible;
  const visibleCount = (): number => visibleItems().length;

  const activeValue = createMemo<string | null>(() => {
    const visible = visibleItems();
    if (visible.length === 0) return null;
    const requested = props.value !== undefined ? props.value : internalValue();
    if (requested !== null && visible.some((item) => item.id === requested)) {
      return requested;
    }
    return visible.find((item) => !item.disabled)?.id ?? visible[0]?.id ?? null;
  });

  const setActiveValue = (id: string | null): void => {
    if (props.value === undefined) setInternalValue(id);
    props.onValueChange?.(id);
  };

  const activeOptionId = (): string | undefined => {
    const current = activeValue();
    if (!current) return undefined;
    return itemsMap().get(current)?.optionId;
  };

  const moveSelection = (step: number): void => {
    const visible = visibleItems();
    if (visible.length === 0) return;
    const enabled = visible.filter((item) => !item.disabled);
    const pool = enabled.length > 0 ? enabled : visible;
    const current = activeValue();
    const idx = pool.findIndex((item) => item.id === current);
    const loop = props.loop !== false;
    let nextIdx: number;
    if (idx < 0) {
      nextIdx = step >= 0 ? 0 : pool.length - 1;
    } else if (loop) {
      nextIdx = (idx + step + pool.length) % pool.length;
    } else {
      nextIdx = Math.max(0, Math.min(pool.length - 1, idx + step));
    }
    const target = pool[nextIdx];
    if (target) setActiveValue(target.id);
  };

  const selectItem = (id: string): void => {
    const item = itemsMap().get(id);
    if (!item || item.disabled) return;
    item.onSelect();
  };

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    if (event.key === 'ArrowDown') {
      if (visibleCount() === 0) return false;
      event.preventDefault();
      moveSelection(1);
      return true;
    }
    if (event.key === 'ArrowUp') {
      if (visibleCount() === 0) return false;
      event.preventDefault();
      moveSelection(-1);
      return true;
    }
    if (event.key === 'Home') {
      const first = visibleItems().find((item) => !item.disabled) ?? visibleItems()[0];
      if (!first) return false;
      event.preventDefault();
      setActiveValue(first.id);
      return true;
    }
    if (event.key === 'End') {
      const visible = visibleItems();
      const last = [...visible].reverse().find((item) => !item.disabled) ?? visible.at(-1);
      if (!last) return false;
      event.preventDefault();
      setActiveValue(last.id);
      return true;
    }
    if (event.key === 'Escape') {
      if (!props.onEscape) return false;
      event.preventDefault();
      props.onEscape();
      return true;
    }
    if (
      (event.key === 'Enter' || (props.selectOnTab === true && event.key === 'Tab')) &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const current = activeValue();
      if (!current) return false;
      const item = itemsMap().get(current);
      if (!item) return false;
      event.preventDefault();
      if (!item.disabled) item.onSelect();
      return true;
    }
    return false;
  };

  const registerItem = (record: Omit<CommandItemRecord, 'order'>): void => {
    setItemsMap((prev) => {
      const existing = prev.get(record.id);
      const next = new Map(prev);
      next.set(record.id, { ...record, order: existing ? existing.order : ++orderCounter });
      return next;
    });
  };

  const unregisterItem = (id: string): void => {
    setItemsMap((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  };

  const itemScore = (id: string): number => scoredItems().scores.get(id) ?? 1;
  const isItemVisible = (id: string): boolean => !shouldFilter() || itemScore(id) > 0;
  const isGroupVisible = (groupId: string): boolean =>
    visibleItems().some((item) => item.groupId === groupId);

  const controller: CommandController = {
    listId,
    search,
    setSearch,
    activeValue,
    activeOptionId,
    setActiveValue,
    visibleCount,
    handleKeyDown,
  };

  createEffect(
    () => props.controllerRef,
    (cb) => {
      cb?.(controller);
    },
  );

  const ctx: CommandContextValue = {
    ...controller,
    label: () => props.label,
    shouldFilter,
    itemScore,
    isItemVisible,
    isGroupVisible,
    registerItem,
    unregisterItem,
    selectItem,
  };

  return (
    <CommandContext value={ctx}>
      <div class={cn('ura-command-root', props.class)} data-command-root="true">
        {props.children}
      </div>
    </CommandContext>
  );
}

/** Props for {@link CommandInput}. */
export interface CommandInputProps {
  /** Shown in the field before the text, such as chips of what is already picked. */
  readonly before?: JSX.Element;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly autoFocus?: boolean;
  readonly readonly?: boolean;
  readonly class?: string;
  readonly inputRef?: (el: HTMLInputElement) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}

/**
 * @primitive CommandInput
 * @invariants
 * - Combobox search input wired to `<CommandRoot />` (`role="combobox"`, `aria-controls`,
 *   `aria-activedescendant`, lowercase HTML attributes) with an inline search SVG (`w-3.5 h-3.5`,
 *   `stroke="currentColor"`, `stroke-width="2"`).
 * - Delegates `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Escape` to `<CommandRoot />` without
 *   interfering with IME composition.
 * - `before` sits in front of the text; the field grows to more lines when a consumer's class lets it wrap.
 * @consumers `<CommandPalette />`, `<GithubAttachWindow />`
 */
export function CommandInput(props: CommandInputProps): JSX.Element {
  const ctx = useCommandContext();
  const [inputEl, setInputEl] = createSignal<HTMLInputElement | undefined>(undefined);

  createEffect(
    () => [props.autoFocus === true, inputEl()] as const,
    ([shouldFocus, el]) => {
      if (shouldFocus && el) {
        el.focus();
      }
    },
  );

  return (
    <div class={cn('ura-command-input-wrap', props.class)} data-command-input-wrap="true">
      <svg
        class="w-3.5 h-3.5 shrink-0 text-fg-muted"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      {props.before}
      <input
        ref={(el) => {
          setInputEl(el);
          props.inputRef?.(el);
        }}
        type="text"
        class="ura-command-input"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={ctx.listId}
        aria-activedescendant={ctx.activeOptionId()}
        aria-label={props.ariaLabel ?? ctx.label() ?? 'Search commands'}
        placeholder={props.placeholder}
        value={ctx.search()}
        readonly={props.readonly}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => ctx.setSearch(event.currentTarget.value)}
        onKeyDown={(event) => {
          props.onKeyDown?.(event);
          if (event.defaultPrevented || event.isComposing) return;
          ctx.handleKeyDown(event);
        }}
      />
    </div>
  );
}

/** Props for {@link CommandList}. */
export interface CommandListProps {
  readonly ariaLabel?: string;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandList
 * @invariants
 * - Scrollable `role="listbox"` container styled with `.smart-scroll` and semantic `--ura-*` tokens.
 * - Zero `features/*` imports; reusable across `<ModalHost />` palettes and `<GlassPopover />` pickers.
 * @consumers `<CommandPalette />`, `<ComposerTriggerPopover />`
 */
export function CommandList(props: CommandListProps): JSX.Element {
  const ctx = useCommandContext();
  return (
    <div
      id={ctx.listId}
      role="listbox"
      aria-label={props.ariaLabel ?? ctx.label() ?? 'Commands'}
      class={cn('ura-command-list smart-scroll', props.class)}
      data-command-list="true"
    >
      {props.children}
    </div>
  );
}

/** Props for {@link CommandGroup}. */
export interface CommandGroupProps {
  readonly heading?: JSX.Element;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandGroup
 * @invariants
 * - Groups related `<CommandItem />` rows under an optional heading and hides automatically when
 *   every item inside the group is filtered out.
 * @consumers `<CommandPalette />`, `<ComposerTriggerPopover />`
 */
export function CommandGroup(props: CommandGroupProps): JSX.Element {
  const ctx = useCommandContext();
  const groupId = createUniqueId();
  const headingId = `ura-cmd-group-${groupId}`;
  const visible = (): boolean => !ctx.shouldFilter() || ctx.isGroupVisible(groupId);

  return (
    <CommandGroupContext value={groupId}>
      {/* biome-ignore lint/a11y/useSemanticElements: WAI-ARIA listbox group container */}
      <div
        role="group"
        aria-labelledby={props.heading ? headingId : undefined}
        class={cn('ura-command-group', props.class)}
        hidden={!visible()}
        data-command-group="true"
      >
        <Show when={props.heading}>
          {(heading) => (
            <div id={headingId} class="ura-command-group-heading" aria-hidden="true">
              {heading()}
            </div>
          )}
        </Show>
        {props.children}
      </div>
    </CommandGroupContext>
  );
}

/** Props for {@link CommandItem}. */
export interface CommandItemProps {
  /** Stable unique identifier for selection & keyboard navigation. */
  readonly id: string;
  /** Primary searchable text value (defaults to `id` if omitted). */
  readonly value?: string;
  /** Additional fuzzy search keywords / aliases. */
  readonly keywords?: readonly string[];
  /** Custom DOM id for `aria-activedescendant` (defaults to `${listId}-opt-${id}`). */
  readonly optionId?: string;
  readonly disabled?: boolean;
  /** For lists that pick several: whether this row is picked. `aria-selected` stays the highlighted row. */
  readonly checked?: boolean;
  /** Optional keyboard shortcut badge(s), e.g. `'Ctrl+K'` or `['Ctrl', 'K']`. */
  readonly shortcut?: string | readonly string[];
  readonly onSelect: () => void;
  readonly onHover?: () => void;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandItem
 * @invariants
 * - Interactive `role="option"` row with `8px` list-row radius (`--ura-radius-row`), `tabindex={-1}`,
 *   string-literal `aria-selected` / `aria-disabled`, and optional `<kbd>` shortcut badges.
 * - Selects on `pointerdown` with `preventDefault()` so clicking never steals focus from an external
 *   composer input when mounted inside `<GlassPopover />`.
 * - Scrolls into view gently when highlighted by keyboard navigation.
 * @consumers `<CommandPalette />`, `<ComposerTriggerPopover />`
 */
export function CommandItem(props: CommandItemProps): JSX.Element {
  const ctx = useCommandContext();
  const groupId = useContext(CommandGroupContext);
  const [itemEl, setItemEl] = createSignal<HTMLDivElement | undefined>(undefined);
  const optionId = (): string => props.optionId ?? `${ctx.listId}-opt-${props.id}`;

  createEffect(
    () => ({
      id: props.id,
      optionId: optionId(),
      value: props.value ?? props.id,
      groupId,
      keywords: props.keywords,
      disabled: props.disabled === true,
      onSelect: props.onSelect,
    }),
    (meta) => {
      ctx.registerItem(meta);
      return () => ctx.unregisterItem(meta.id);
    },
  );

  const visible = (): boolean => ctx.isItemVisible(props.id);
  const selected = (): boolean => ctx.activeValue() === props.id;

  createEffect(
    () => [selected(), itemEl()] as const,
    ([isSel, el]) => {
      if (isSel && el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    },
  );

  const shortcutKeys = (): readonly string[] => {
    const sc = props.shortcut;
    if (!sc) return [];
    return typeof sc === 'string' ? [sc] : sc;
  };

  return (
    <Show when={visible()}>
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex; focus stays on the combobox/composer input */}
      <div
        ref={setItemEl}
        id={optionId()}
        role="option"
        tabindex={-1}
        aria-selected={selected() ? 'true' : 'false'}
        aria-checked={props.checked === undefined ? undefined : props.checked ? 'true' : 'false'}
        aria-disabled={props.disabled ? 'true' : undefined}
        data-command-item={props.id}
        data-selected={selected() ? 'true' : undefined}
        data-disabled={props.disabled ? 'true' : undefined}
        class={cn('ura-command-item', props.class)}
        // A real move only: rows that open or scroll under a resting mouse must not take the highlight,
        // or Enter would pick a row nobody pointed at.
        onPointerMove={() => {
          if (props.disabled || selected()) return;
          ctx.setActiveValue(props.id);
          props.onHover?.();
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          if (!props.disabled) ctx.selectItem(props.id);
        }}
      >
        <div class="ura-command-item-body">{props.children}</div>
        <Show when={shortcutKeys().length > 0}>
          <span class="ura-command-shortcuts" aria-hidden="true">
            <For each={shortcutKeys()}>{(key) => <kbd class="ura-command-kbd">{key}</kbd>}</For>
          </span>
        </Show>
      </div>
    </Show>
  );
}

/** Props for {@link CommandEmpty}. */
export interface CommandEmptyProps {
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandEmpty
 * @invariants
 * - Renders only when `<CommandRoot />` has zero matching visible items.
 * @consumers `<CommandPalette />`
 */
export function CommandEmpty(props: CommandEmptyProps): JSX.Element {
  const ctx = useCommandContext();
  return (
    <Show when={ctx.visibleCount() === 0}>
      <div role="status" class={cn('ura-command-empty', props.class)} data-command-empty="true">
        {props.children}
      </div>
    </Show>
  );
}
