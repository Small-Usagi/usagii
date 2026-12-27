import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Search, X } from '../icon';
import { usePrimitiveTranslate } from '../shared';

/** Action entry rendered inside {@link PaneLauncher}. */
export interface PaneLauncherItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly keywords?: readonly string[];
  readonly icon?: () => JSX.Element;
  readonly onSelect: () => void;
}

/** Optional instant action surfaced below the search bar for matching queries (e.g. a URL). */
export interface PaneLauncherQueryAction {
  readonly label: string;
  readonly detail: string;
  readonly icon?: () => JSX.Element;
  readonly onSelect: () => void;
}

/** Props for {@link PaneLauncher}. */
export interface PaneLauncherProps {
  readonly title?: string;
  readonly items: readonly PaneLauncherItem[];
  readonly resolveQueryAction?: (query: string) => PaneLauncherQueryAction | null;
}

/**
 * @primitive PaneLauncher
 * @invariants
 * - Zero `features/*` imports; receives generic launcher items and an optional query-action resolver from the host or registry.
 * - Impeccable Operate layout: optical-center pill omnibox (`rounded-pill`, `--ura-bg-elevated`, hairline `--ura-border-subtle`),
 *   borderless quick-launch squircle dock (`48×48px`, `rounded-control`, `--ura-element-fill-rest`), and a single quiet
 *   live description line beneath the dock showing the hovered or keyboard-selected destination.
 * - Full keyboard flow: typing filters items by label, description, and keywords; `ArrowUp`/`ArrowDown` move the selection, and so do
 *   `ArrowLeft`/`ArrowRight` while the query is empty (otherwise they move the text caret); `Enter` launches the active item or
 *   query action; `Escape` clears the search query. Keys that belong to an IME composition are ignored.
 * - Overflow-safe centering (`min-h-full` with `my-auto`) so short panes scroll cleanly from the top without clipping.
 * @consumers `RightPaneRegistry` `'new-tab'` view (`AppShell.tsx`), Main `'new-tab'` view, future empty pane or plugin workspace slots
 */
export function PaneLauncher(props: PaneLauncherProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const [selectedIndex, setSelectedIndex] = createSignal(-1);
  const [hoveredId, setHoveredId] = createSignal<string | null>(null);
  let inputEl: HTMLInputElement | undefined;

  const trimmedQuery = createMemo(() => query().trim());

  const filteredItems = createMemo(() => {
    const q = trimmedQuery().toLowerCase();
    if (!q) return props.items;
    return props.items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords?.some((kw) => kw.toLowerCase().includes(q)),
    );
  });

  const queryAction = createMemo<PaneLauncherQueryAction | null>(() => {
    const q = trimmedQuery();
    if (!q || !props.resolveQueryAction) return null;
    return props.resolveQueryAction(q);
  });

  const activeIndex = createMemo(() => {
    const items = filteredItems();
    if (items.length === 0) return -1;
    const raw = selectedIndex();
    if (trimmedQuery() && raw < 0) return 0;
    if (raw >= items.length) return 0;
    return raw;
  });

  const activeCaption = createMemo(() => {
    const items = filteredItems();
    const hovered = hoveredId();
    if (hovered) {
      const found = items.find((item) => item.id === hovered);
      if (found) return found.description;
    }
    const idx = activeIndex();
    return idx >= 0 ? (items[idx]?.description ?? '') : '';
  });

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    const items = filteredItems();
    const action = queryAction();
    const caretKeysFree = query().length === 0;
    if (event.key === 'ArrowDown' || (event.key === 'ArrowRight' && caretKeysFree)) {
      if (items.length === 0) return;
      event.preventDefault();
      const curr = activeIndex();
      setSelectedIndex(curr < 0 ? 0 : (curr + 1) % items.length);
      return;
    }
    if (event.key === 'ArrowUp' || (event.key === 'ArrowLeft' && caretKeysFree)) {
      if (items.length === 0) return;
      event.preventDefault();
      const curr = activeIndex();
      setSelectedIndex(curr <= 0 ? items.length - 1 : curr - 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const qLower = trimmedQuery().toLowerCase();
      const exactLabelMatch = items.some((item) => item.label.toLowerCase() === qLower);
      if (action && (items.length === 0 || !exactLabelMatch)) {
        action.onSelect();
        return;
      }
      const idx = activeIndex();
      if (idx >= 0 && items[idx]) {
        items[idx].onSelect();
      } else if (items.length === 1 && items[0]) {
        items[0].onSelect();
      }
      return;
    }
    if (event.key === 'Escape' && query().length > 0) {
      event.preventDefault();
      setQuery('');
      setSelectedIndex(-1);
    }
  };

  return (
    <div
      data-pane-launcher="true"
      class="ura-pane-launcher-root min-h-full flex justify-center p-6"
    >
      <div class="ura-pane-launcher my-auto flex flex-col items-center">
        <Show when={props.title}>{(title) => <h2 class="sr-only">{title()}</h2>}</Show>

        <div class="ura-pane-launcher-search w-full flex items-center gap-2.5 rounded-pill border border-solid border-border-subtle bg-bg-elevated">
          <span
            aria-hidden="true"
            class="ura-pane-launcher-search-icon inline-flex shrink-0 text-fg-muted"
          >
            <Search class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
          </span>
          <input
            ref={(el) => {
              inputEl = el;
            }}
            type="search"
            data-pane-launcher-search="true"
            aria-label={t('shell.split.launcher.search')}
            placeholder={t(
              props.resolveQueryAction
                ? 'shell.split.launcher.searchOrUrl'
                : 'shell.split.launcher.search',
            )}
            value={query()}
            autocomplete="off"
            onInput={(event) => {
              const next = event.currentTarget.value;
              setQuery(next);
              setSelectedIndex(next.trim().length > 0 ? 0 : -1);
              setHoveredId(null);
            }}
            onKeyDown={handleKeyDown}
            class="ura-pane-launcher-input flex-1 min-w-0 h-full border-0 bg-transparent text-fg-primary placeholder:text-fg-muted focus:outline-none"
          />
          <Show when={query().length > 0}>
            <button
              type="button"
              aria-label={t('shell.split.launcher.clearSearch')}
              onClick={() => {
                setQuery('');
                setSelectedIndex(-1);
                inputEl?.focus();
              }}
              class="ura-pane-launcher-clear inline-flex items-center justify-center rounded-pill border-0 bg-element-fill-rest text-fg-muted hover:bg-element-fill-hover hover:text-fg-primary cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
            >
              <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
            </button>
          </Show>
        </div>

        <Show when={queryAction()}>
          {(action) => (
            <button
              type="button"
              data-pane-launcher-query-action="true"
              data-selected={filteredItems().length === 0 ? 'true' : 'false'}
              onClick={() => action().onSelect()}
              class="ura-pane-launcher-url w-full flex items-center gap-2.5 rounded-control border border-solid border-border-subtle bg-element-fill-rest text-left cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
            >
              <Show when={action().icon}>
                {(renderIcon) => (
                  <span aria-hidden="true" class="inline-flex shrink-0 text-accent-fg">
                    {renderIcon()()}
                  </span>
                )}
              </Show>
              <code class="ura-pane-launcher-url-code min-w-0 truncate font-code text-accent-fg">
                {action().detail}
              </code>
              <span class="ml-auto text-caption font-label text-fg-secondary shrink-0">
                {action().label}
              </span>
            </button>
          )}
        </Show>

        <Show
          when={filteredItems().length > 0}
          fallback={
            <Show when={!queryAction()}>
              <p class="ura-pane-launcher-empty m-0 text-caption text-fg-muted text-center">
                {t('shell.split.launcher.empty')}
              </p>
            </Show>
          }
        >
          <ul class="ura-pane-launcher-dock m-0 p-0 list-none flex flex-wrap justify-center">
            <For each={filteredItems()}>
              {(item, index) => {
                const isSelected = () => index() === activeIndex();
                return (
                  <li>
                    <button
                      type="button"
                      data-pane-launcher-item={item.id}
                      data-selected={isSelected() ? 'true' : 'false'}
                      aria-label={`${item.label} — ${item.description}`}
                      onMouseEnter={() => setHoveredId(item.id)}
                      onMouseLeave={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
                      onFocus={() => setHoveredId(item.id)}
                      onBlur={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
                      onClick={() => item.onSelect()}
                      class="ura-pane-launcher-dock-item flex flex-col items-center border-0 rounded-control bg-transparent text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                    >
                      <Show when={item.icon}>
                        {(renderIcon) => (
                          <span
                            aria-hidden="true"
                            class="ura-pane-launcher-squircle rounded-control bg-element-fill-rest inline-flex items-center justify-center shrink-0"
                          >
                            {renderIcon()()}
                          </span>
                        )}
                      </Show>
                      <span class="ura-pane-launcher-dock-label text-caption font-label whitespace-nowrap">
                        {item.label}
                      </span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
          <p
            aria-live="polite"
            class="ura-pane-launcher-caption m-0 text-caption text-fg-muted text-center"
          >
            {activeCaption()}
          </p>
        </Show>
      </div>
    </div>
  );
}
