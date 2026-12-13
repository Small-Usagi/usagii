import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { Check, ChevronRight } from '../icon';
import { GlassPopover } from './GlassPopover';

/** Props for {@link ContextMenu}. */
export interface ContextMenuProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly ariaLabel: string;
  readonly anchorEl?: () => HTMLElement | undefined;
  readonly placement?: 'down' | 'up' | 'left' | 'right';
  readonly align?: 'start' | 'end';
  readonly onPointerEnter?: () => void;
  readonly onPointerLeave?: () => void;
  /** Layout classes only, as for `<GlassPopover />`. */
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive ContextMenu
 * @invariants
 * - A `role="menu"` `<GlassPopover />` for lists of actions on one thing (a session, a project, a group), opened from a
 *   ••• button or a right-click. Popovers that hold settings, forms or pickers stay plain `<GlassPopover />`s.
 * - Tighter than a popover: the model picker's 3px inset (`--ura-cmp-picker-pad`) and 1px between rows, with rows
 *   whose corners are concentric with the surface (`--ura-radius-floating` minus the inset and the hairline).
 * - At least `--ura-context-menu-min-width` (216px) wide, so the longest everyday labels stay on one line.
 * - Rows are `<ContextMenuItem />`, groups are split by `<ContextMenuSeparator />` or headed by `<ContextMenuGroup />`,
 *   and `<ContextMenuSub />` opens a nested menu beside its row.
 * @consumers `<ThreadRow />`, `<ProjectThreadGroup />`, `<SidebarGroupBlock />`, `<SidebarFooter />`, `<ThreadSidebar />` (sort and filter), `<AddProjectPopover />`
 */
export function ContextMenu(props: ContextMenuProps): JSX.Element {
  return (
    <GlassPopover
      open={props.open}
      onClose={() => props.onClose()}
      role="menu"
      ariaLabel={props.ariaLabel}
      placement={props.placement ?? 'down'}
      align={props.align ?? 'end'}
      shadow
      anchorEl={props.anchorEl}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      class={cn('ura-context-menu', props.class)}
    >
      {props.children}
    </GlassPopover>
  );
}

/** Props for {@link ContextMenuItem}. */
export interface ContextMenuItemProps {
  readonly icon?: JSX.Element;
  /** Runs on click; the click does not reach the row behind the menu. */
  readonly onSelect: () => void;
  /** Red row for an action that removes something. */
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** Makes the row a `menuitemradio` (or `menuitemcheckbox` with `kind="checkbox"`) and shows a check when true. */
  readonly checked?: boolean;
  /** With `checked`: `radio` (default) for one choice of a group, `checkbox` for an on/off row. */
  readonly kind?: 'radio' | 'checkbox';
  /** A second, quieter line under the label. */
  readonly description?: string;
  /** A small hint at the row's right end, such as `A-Z`, shown before the check. */
  readonly hint?: string;
  readonly children: JSX.Element;
}

/** One row of a {@link ContextMenu}. */
export function ContextMenuItem(props: ContextMenuItemProps): JSX.Element {
  const select = (ev: MouseEvent): void => {
    ev.stopPropagation();
    props.onSelect();
  };
  const itemClass = (): string => cn('ura-context-menu-item', { 'is-danger': props.danger });
  const content = (): JSX.Element => (
    <>
      {props.icon}
      <Show
        when={props.description}
        fallback={<span class="ura-context-menu-label">{props.children}</span>}
      >
        {(description) => (
          <span class="ura-context-menu-label has-description">
            <span class="ura-context-menu-label-text">{props.children}</span>
            <span class="ura-context-menu-description">{description()}</span>
          </span>
        )}
      </Show>
      <Show when={props.hint}>
        {(hint) => (
          <span class="ura-context-menu-hint" aria-hidden="true">
            {hint()}
          </span>
        )}
      </Show>
    </>
  );
  const checkMark = (): JSX.Element => (
    <span class="ura-context-menu-check" aria-hidden="true">
      <Show when={props.checked}>
        <Check class="stroke-icon w-3.5 h-3.5 shrink-0 text-accent-fg" />
      </Show>
    </span>
  );
  return (
    <Show
      when={props.checked !== undefined}
      fallback={
        <button
          type="button"
          role="menuitem"
          disabled={props.disabled}
          onClick={select}
          class={itemClass()}
        >
          {content()}
        </button>
      }
    >
      <Show
        when={props.kind === 'checkbox'}
        fallback={
          <button
            type="button"
            role="menuitemradio"
            aria-checked={props.checked ? 'true' : 'false'}
            disabled={props.disabled}
            onClick={select}
            class={itemClass()}
          >
            {content()}
            {checkMark()}
          </button>
        }
      >
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={props.checked ? 'true' : 'false'}
          disabled={props.disabled}
          onClick={select}
          class={itemClass()}
        >
          {content()}
          {checkMark()}
        </button>
      </Show>
    </Show>
  );
}

/** Props for {@link ContextMenuGroup}. */
export interface ContextMenuGroupProps {
  /** A small heading over the rows, which also names the group for screen readers. */
  readonly heading: string;
  readonly children: JSX.Element;
}

let groupSeq = 0;

/** Rows under a small heading, such as the choices of how to sort, in a {@link ContextMenu}. */
export function ContextMenuGroup(props: ContextMenuGroupProps): JSX.Element {
  groupSeq += 1;
  const headingId = `ura-context-menu-group-${groupSeq}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of menu rows inside role="menu", not a form fieldset
    <div role="group" aria-labelledby={headingId} class="ura-context-menu-group">
      <div id={headingId} class="ura-context-menu-heading">
        {props.heading}
      </div>
      {props.children}
    </div>
  );
}

/** A thin rule between groups of rows in a {@link ContextMenu}. */
export function ContextMenuSeparator(): JSX.Element {
  return <hr class="ura-context-menu-sep" />;
}

/** Props for {@link ContextMenuSub}. */
export interface ContextMenuSubProps {
  /** Whether the menu holding this row is open; the nested menu closes with it. */
  readonly menuOpen: boolean;
  readonly label: string;
  readonly icon?: JSX.Element;
  readonly children: JSX.Element;
}

const SUB_OPEN_DELAY_MS = 120;
const SUB_CLOSE_DELAY_MS = 200;

/**
 * A row of a {@link ContextMenu} that opens a nested menu beside it ("Move to ▸"). Hovering the row
 * opens it after a short pause; leaving both closes it after a grace period long enough to cross the
 * gap. Click, Enter, Space or ArrowRight open it from the keyboard. It closes with the outer menu.
 */
export function ContextMenuSub(props: ContextMenuSubProps): JSX.Element {
  let anchorEl: HTMLButtonElement | undefined;
  const [open, setOpen] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (next: boolean): void => {
    clearTimer();
    timer = setTimeout(() => setOpen(next), next ? SUB_OPEN_DELAY_MS : SUB_CLOSE_DELAY_MS);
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
        class="ura-context-menu-item ura-context-menu-sub"
      >
        {props.icon}
        <span class="ura-context-menu-label">{props.label}</span>
        <ChevronRight class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      </button>
      <ContextMenu
        open={props.menuOpen && open()}
        onClose={() => setOpen(false)}
        ariaLabel={props.label}
        placement="right"
        align="start"
        anchorEl={() => anchorEl}
        onPointerEnter={() => clearTimer()}
        onPointerLeave={() => schedule(false)}
      >
        {props.children}
      </ContextMenu>
    </>
  );
}
