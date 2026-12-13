import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, onCleanup } from 'solid-js';
import { ChevronRight } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay';

export interface SidebarSubmenuProps {
  /** Whether the menu holding this item is open; the submenu closes with it. */
  readonly menuOpen: boolean;
  readonly label: string;
  readonly icon: JSX.Element;
  readonly children: JSX.Element;
}

const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 200;

/**
 * A menu item in a sessions pane ••• menu that opens a nested menu beside it ("Move to ▸").
 * Hovering the item opens the nested menu after a short pause; leaving both closes it after a
 * grace period long enough to cross the gap. Click, Enter, Space or ArrowRight open it from the
 * keyboard. It closes whenever the outer menu closes.
 */
export function SidebarSubmenu(props: SidebarSubmenuProps): JSX.Element {
  let anchorEl: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (next: boolean): void => {
    clearTimer();
    timer = setTimeout(() => setOpen(next), next ? OPEN_DELAY_MS : CLOSE_DELAY_MS);
  };
  onCleanup(clearTimer);

  createEffect(
    () => props.menuOpen,
    (menuOpen) => {
      if (!menuOpen) {
        clearTimer();
        setOpen(false);
      }
    },
  );

  return (
    <>
      <button
        ref={anchorEl}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        data-open={open() ? 'true' : undefined}
        onPointerEnter={() => schedule(true)}
        onPointerLeave={() => schedule(false)}
        onClick={(ev) => {
          ev.stopPropagation();
          clearTimer();
          setOpen((value) => !value);
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            clearTimer();
            setOpen(true);
          }
        }}
        class="ura-thread-menu-item ura-thread-menu-sub"
      >
        {props.icon}
        <span class="flex-1 min-w-0 truncate">{props.label}</span>
        <ChevronRight class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      </button>
      <GlassPopover
        open={props.menuOpen && open()}
        onClose={() => setOpen(false)}
        role="menu"
        ariaLabel={props.label}
        placement="right"
        shadow
        anchorEl={() => anchorEl}
        onPointerEnter={() => clearTimer()}
        onPointerLeave={() => schedule(false)}
        class="ura-thread-menu p-1 flex flex-col gap-1"
      >
        {props.children}
      </GlassPopover>
    </>
  );
}
