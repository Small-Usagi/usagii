import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import { Search, X } from '../../primitives/icon';

export interface SidebarSearchProps {
  /** True while the field is showing. The sidebar keeps it shown while a query is set. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onSearch: (text: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly clearLabel: string;
}

/**
 * The sessions pane's search, in its header: a toolbar icon button that opens a pill field in
 * the title's place, styled like the settings modal's header search. Escape clears the query, then
 * closes the field; leaving an empty field closes it too.
 */
export function SidebarSearch(props: SidebarSearchProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  // Escape gives focus back to the Search button; an outside click leaves focus where it went.
  let refocusButton = false;
  const closeIfEmpty = (): void => {
    if (props.query.length === 0) props.onOpenChange(false);
  };
  return (
    <Show
      when={props.open}
      fallback={
        <ChromeIconButton
          variant="toolbar"
          ariaLabel={props.label}
          title={props.label}
          ariaExpanded={false}
          ref={(el) => {
            if (!refocusButton) return;
            refocusButton = false;
            queueMicrotask(() => el.focus());
          }}
          onClick={() => props.onOpenChange(true)}
          icon={() => <Search class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
        />
      }
    >
      <div
        class="ura-sidebar-hsearch"
        onFocusOut={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          closeIfEmpty();
        }}
      >
        <Search class="ura-sidebar-hsearch-icon" aria-hidden="true" />
        <input
          ref={(el) => {
            input = el;
            queueMicrotask(() => el.focus());
          }}
          id="chat-thread-search"
          type="search"
          class="ura-sidebar-hsearch-input"
          aria-label={props.label}
          placeholder={props.placeholder}
          value={props.query}
          onInput={(event) => props.onSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            if (props.query.length > 0) props.onSearch('');
            else {
              refocusButton = true;
              props.onOpenChange(false);
            }
          }}
        />
        <Show when={props.query.length > 0}>
          <button
            type="button"
            class="ura-sidebar-hsearch-clear"
            aria-label={props.clearLabel}
            onClick={() => {
              props.onSearch('');
              input?.focus();
            }}
          >
            <X class="stroke-icon w-3 h-3" aria-hidden="true" />
          </button>
        </Show>
      </div>
    </Show>
  );
}
