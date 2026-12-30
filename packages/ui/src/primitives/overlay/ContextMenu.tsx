import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ownerDocumentOf } from '../../lib/own-window';
import { Check, ChevronRight } from '../icon';
import { swatchesOf } from './context-menu-swatches';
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
  /** The menu element's id; one is made up when left out. */
  readonly id?: string;
  /** ArrowLeft inside the menu: a nested menu closes and gives focus back to its row. */
  readonly onNavigateBack?: () => void;
  /** Layout classes only, as for `<GlassPopover />`. */
  readonly class?: string;
  /**
   * Rows pinned under the list behind a separator (a create action such as New branch…): the list
   * scrolls on its own and the footer stays in view.
   */
  readonly footer?: JSX.Element;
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
 * - With `footer`, only the rows scroll: the footer sits pinned under them behind its own separator.
 * - Keyboard: ArrowUp/ArrowDown move between enabled rows (wrapping), Home/End jump to the ends, Enter and Space
 *   activate natively. While focus is still on the trigger that opened the menu, ArrowDown/Home focus the first row
 *   and ArrowUp/End the last, ArrowRight opens a nested menu and focuses its first row, ArrowLeft closes it again.
 * @consumers `<ThreadRow />`, `<ProjectThreadGroup />`, `<ProjectFolderBlock />`, `<SidebarGroupBlock />`, `<SidebarFooter />`, `<ThreadSidebar />` (sort and filter), `<AddProjectPopover />`, `<ProfileSwitcher />`
 */
export function ContextMenu(props: ContextMenuProps): JSX.Element {
  const fallbackId = createUniqueId();
  const menuId = (): string => props.id ?? fallbackId;

  createEffect(
    () => props.open,
    (open) => {
      if (!open) return undefined;
      const doc = ownerDocumentOf(props.anchorEl?.());
      const onKeyDown = (ev: KeyboardEvent): void => {
        const menu = doc.getElementById(menuId());
        const target = ev.target;
        if (!menu || !(target instanceof Node)) return;
        const inMenu = menu.contains(target);
        // A menu opened from its trigger with Enter or Space leaves focus on the trigger: let the arrow keys move it
        // into the menu. A nested menu's trigger is a row of its parent menu, which handles that key itself.
        const anchor = props.anchorEl?.();
        const onTrigger =
          !inMenu && !!anchor && anchor.contains(target) && !anchor.closest('[role="menu"]');
        if (!inMenu && !onTrigger) return;
        if (ev.key === 'ArrowLeft' && inMenu && props.onNavigateBack) {
          ev.preventDefault();
          props.onNavigateBack();
          return;
        }
        const rows = menuRows(menu);
        if (rows.length === 0) return;
        const at = rows.indexOf(doc.activeElement as HTMLElement);
        let next: number | undefined;
        if (ev.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % rows.length;
        else if (ev.key === 'ArrowUp')
          next = at < 0 ? rows.length - 1 : (at - 1 + rows.length) % rows.length;
        else if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = rows.length - 1;
        if (next === undefined) return;
        ev.preventDefault();
        rows[next]?.focus();
      };
      doc.addEventListener('keydown', onKeyDown);
      return () => doc.removeEventListener('keydown', onKeyDown);
    },
  );

  return (
    <GlassPopover
      open={props.open}
      id={menuId()}
      onClose={() => props.onClose()}
      role="menu"
      ariaLabel={props.ariaLabel}
      placement={props.placement ?? 'down'}
      align={props.align ?? 'end'}
      shadow
      anchorEl={props.anchorEl}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      class={cn('ura-context-menu', props.footer && 'ura-context-menu-has-footer', props.class)}
    >
      <Show when={props.footer} fallback={props.children}>
        <div class="ura-context-menu-body scrollbar-ura smart-scroll">{props.children}</div>
        <ContextMenuSeparator />
        <div class="ura-context-menu-footer">{props.footer}</div>
      </Show>
    </GlassPopover>
  );
}

/** The enabled rows of one menu element, in order. */
function menuRows(menu: HTMLElement): HTMLElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]',
    ),
  ).filter(
    (row) =>
      !row.hasAttribute('disabled') && row.getAttribute('aria-disabled') !== 'true' && isStop(row),
  );
}

/** A line of swatches is one stop: the focused swatch, else the one Tab goes to. */
function isStop(row: HTMLElement): boolean {
  const line = swatchesOf(row);
  if (!line) return true;
  const focused = row.ownerDocument.activeElement;
  return swatchesOf(focused) === line ? row === focused : row.tabIndex === 0;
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

/**
 * @primitive ContextMenuItem
 * @invariants
 * - One native `<button type="button">` row: `role="menuitem"`, or `menuitemradio` / `menuitemcheckbox` (with
 *   `aria-checked` and a trailing check) once `checked` is set. Enter and Space activate it natively.
 * - The click stops propagating, so the row behind the menu never sees it. Selecting does not close the menu: the
 *   caller owns the open state and closes it in `onSelect` when the action is done.
 * - `disabled` rows are skipped by the menu's arrow-key navigation.
 * @consumers `<ThreadRow />`, `<ProjectThreadGroup />`, `<ProjectFolderBlock />`, `<SidebarGroupBlock />`, `<SidebarFooter />`, `<ThreadSidebar />`, `<AddProjectPopover />`, `<ProfileSwitcher />`
 */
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

/**
 * @primitive ContextMenuGroup
 * @invariants
 * - A `role="group"` of rows under a small visible heading, which also names the group (`aria-labelledby`).
 * - Holds no selection state: radio rows inside it get `checked` from the caller, who decides what is chosen.
 * @consumers `<ThreadSidebar />` (sort and filter menu)
 */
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

/**
 * @primitive ContextMenuSeparator
 * @invariants
 * - A plain `<hr>` hairline between groups of rows; it holds no state and is never focusable.
 * @consumers `<ThreadRow />`, `<ProjectThreadGroup />`, `<ProjectFolderBlock />`, `<SidebarGroupBlock />`, `<ThreadSidebar />`, `<AddProjectPopover />`, `<ProfileSwitcher />`
 */
export function ContextMenuSeparator(): JSX.Element {
  return <hr class="ura-context-menu-sep" />;
}

/** Props for {@link ContextMenuSub}. */
export interface ContextMenuSubProps {
  /** Whether the menu holding this row is open; the nested menu closes with it. */
  readonly menuOpen: boolean;
  readonly label: string;
  readonly icon?: JSX.Element;
  /** The value set inside the nested menu, at the row's right end before the arrow. */
  readonly hint?: string;
  readonly children: JSX.Element;
}

const SUB_OPEN_DELAY_MS = 120;
const SUB_CLOSE_DELAY_MS = 200;
/** Frames to keep trying to focus a keyboard-opened nested menu's first row. */
const SUB_FOCUS_FRAMES = 30;

/**
 * @primitive ContextMenuSub
 * @invariants
 * - A row of a {@link ContextMenu} that opens a nested menu beside it ("Move to ▸"); it owns only the nested menu's
 *   open state, and that menu closes whenever `menuOpen` (the outer menu) closes.
 * - Rows inside the nested menu follow the same rule as `<ContextMenuItem />`: the caller closes the outer menu in
 *   their `onSelect`.
 * @consumers `<ThreadRow />`, `<ProjectThreadGroup />`, `<SidebarSettingsMenu />`
 *
 * Hovering the row
 * opens it after a short pause; leaving both closes it after a grace period long enough to cross the
 * gap. Click, Enter, Space or ArrowRight open it; from the keyboard focus moves to its first row, and ArrowLeft
 * closes it and returns focus to this row. It closes with the outer menu.
 */
export function ContextMenuSub(props: ContextMenuSubProps): JSX.Element {
  let anchorEl: HTMLButtonElement | undefined;
  const subId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let focusOnOpen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (next: boolean): void => {
    clearTimer();
    timer = setTimeout(
      () => {
        timer = undefined;
        // The pointer leaving must not pull the menu out from under keyboard focus inside it.
        if (
          !next &&
          ownerDocumentOf(anchorEl)
            .getElementById(subId)
            ?.contains(ownerDocumentOf(anchorEl).activeElement)
        )
          return;
        setOpen(next);
      },
      next ? SUB_OPEN_DELAY_MS : SUB_CLOSE_DELAY_MS,
    );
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

  const focusFirstRow = (): void => {
    const menu = ownerDocumentOf(anchorEl).getElementById(subId);
    if (menu) menuRows(menu)[0]?.focus();
  };

  // Opened from the keyboard: once the nested menu is on screen, focus its first enabled row.
  createEffect(
    () => props.menuOpen && open(),
    (shown) => {
      if (!shown) {
        // A focus request never outlives the menu it was for.
        focusOnOpen = false;
        return undefined;
      }
      if (!focusOnOpen || typeof requestAnimationFrame === 'undefined') return undefined;
      focusOnOpen = false;
      // The panel can stay hidden for a few frames (a WebView2 handoff keeps it invisible until the
      // native surface yields), so keep trying until the row takes focus, for about half a second.
      let frame = 0;
      let tries = 0;
      const attempt = (): void => {
        // The user moved on (ArrowDown to another row, say): leave their focus where it is.
        if (ownerDocumentOf(anchorEl).activeElement !== anchorEl) return;
        const menu = ownerDocumentOf(anchorEl).getElementById(subId);
        const row = menu ? menuRows(menu)[0] : undefined;
        row?.focus();
        tries += 1;
        if ((row && ownerDocumentOf(anchorEl).activeElement === row) || tries >= SUB_FOCUS_FRAMES)
          return;
        frame = requestAnimationFrame(attempt);
      };
      frame = requestAnimationFrame(attempt);
      return () => cancelAnimationFrame(frame);
    },
  );

  const openFromKeyboard = (): void => {
    clearTimer();
    // Already open (hover got there first): the focus effect will not rerun, so focus now.
    if (props.menuOpen && open()) {
      focusOnOpen = false;
      focusFirstRow();
      return;
    }
    focusOnOpen = true;
    setOpen(true);
  };
  const closeToRow = (): void => {
    clearTimer();
    setOpen(false);
    anchorEl?.focus();
  };

  return (
    <>
      <button
        ref={anchorEl}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-controls={open() ? subId : undefined}
        aria-expanded={open() ? 'true' : 'false'}
        data-open={open() ? 'true' : undefined}
        onPointerEnter={() => schedule(true)}
        onPointerLeave={() => schedule(false)}
        onClick={(ev) => {
          ev.stopPropagation();
          // Enter and Space click with detail 0: open and move focus in, as ArrowRight does.
          if (ev.detail === 0 && !open()) {
            openFromKeyboard();
            return;
          }
          clearTimer();
          setOpen((value) => !value);
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            openFromKeyboard();
          }
        }}
        class="ura-context-menu-item ura-context-menu-sub"
      >
        {props.icon}
        <span class="ura-context-menu-label">{props.label}</span>
        <Show when={props.hint}>
          {(hint) => <span class="ura-context-menu-hint">{hint()}</span>}
        </Show>
        <ChevronRight class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      </button>
      <ContextMenu
        open={props.menuOpen && open()}
        onClose={() => setOpen(false)}
        onNavigateBack={closeToRow}
        id={subId}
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
