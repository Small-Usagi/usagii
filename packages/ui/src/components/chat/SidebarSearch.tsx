import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import { Search, X } from '../../primitives/icon';
import { canAnimate, motionAnimate } from '../../primitives/motion';

export interface SidebarSearchProps {
  /** True while the field is showing. The sidebar keeps it shown while a query is set. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onSearch: (text: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly clearLabel: string;
  /** The pane's title, whose place the field takes. */
  readonly children?: JSX.Element;
}

/** The Search button's width: the size the field grows from. */
const BUTTON_PX = 28;

/**
 * Grows the field out of the button at its right end, or folds it back in. Its left edge itself moves, so the
 * outline stays whole and the icon rides it from the button's place to the field's.
 */
function slide(field: HTMLElement, open: boolean): Promise<unknown> {
  const small = `${Math.max(0, (field.parentElement?.clientWidth ?? 0) - BUTTON_PX)}px`;
  // On the way back it only fades once it is nearly the button again, so the fold is seen.
  void motionAnimate(
    field,
    { opacity: open ? [0, 1] : [1, 0] },
    { duration: 0.1, delay: open ? 0 : 0.16, settle: 'keep', interruptFromCurrent: true },
  );
  return motionAnimate(
    field,
    { left: open ? [small, '0px'] : ['0px', small] },
    { spring: 'soft', settle: 'keep', interruptFromCurrent: true },
  ).finished;
}

/**
 * The sessions pane's search, in its header: a toolbar icon button that grows into a pill field over
 * the title's place, and folds back into the button on close. Escape clears the query, then closes
 * the field; leaving an empty field closes it too.
 */
export function SidebarSearch(props: SidebarSearchProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  let button: HTMLButtonElement | undefined;
  let field: HTMLDivElement | undefined;
  // The field stays for its way out; the effect below takes it away after.
  const [kept, setKept] = createSignal(false);
  let started = false;
  createEffect(
    () => props.open,
    (open) => {
      const first = !started;
      started = true;
      if (open) {
        setKept(true);
        // Opened again on its way out: the field is still there, so its ref does not focus it.
        if (!first) queueMicrotask(() => input?.focus());
        // A search that was already there when the pane appeared is simply shown.
        if (!first && field && canAnimate(field)) void slide(field, true);
        return undefined;
      }
      let current = true;
      const leave = (): void => {
        if (current) setKept(false);
      };
      if (!first && field && canAnimate(field)) void slide(field, false).then(leave, leave);
      else leave();
      return () => {
        current = false;
      };
    },
  );
  const closeIfEmpty = (): void => {
    if (props.open && props.query.length === 0) props.onOpenChange(false);
  };
  return (
    <div class="ura-sidebar-search" data-open={props.open ? 'true' : undefined}>
      {props.children}
      <span class="ura-sidebar-search-button" inert={props.open}>
        <ChromeIconButton
          variant="toolbar"
          ariaLabel={props.label}
          title={props.label}
          ariaExpanded={false}
          ref={(el) => {
            button = el;
          }}
          onClick={() => props.onOpenChange(true)}
          icon={() => <Search class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
        />
      </span>
      <Show when={props.open || kept()}>
        <div
          class="ura-sidebar-hsearch"
          ref={(el) => {
            field = el;
          }}
          inert={!props.open}
          onFocusOut={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            closeIfEmpty();
          }}
        >
          <span class="ura-sidebar-hsearch-icon" data-search-icon>
            <Search class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
          </span>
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
              if (props.query.length > 0) {
                props.onSearch('');
                return;
              }
              props.onOpenChange(false);
              // Escape gives focus back to the Search button; an outside click leaves focus where it went.
              queueMicrotask(() => button?.focus());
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
    </div>
  );
}
