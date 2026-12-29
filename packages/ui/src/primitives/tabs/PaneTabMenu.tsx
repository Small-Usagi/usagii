import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { CopyX, CornerDownLeft, PanelLeftDashed, PanelRightDashed, Share05, X } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';
import { POPOVER_ITEM_BASE_CLASS, usePrimitiveTranslate } from '../shared';

/** Where a tab would go when it moves to the neighbouring pane. */
export interface PaneTabMoveTarget {
  readonly direction: 'left' | 'right';
  /** The move is shown but cannot be done now. */
  readonly disabled?: boolean;
}

/** Pane-aware actions a tab strip offers in its tabs' right-click menu. */
export interface PaneTabMenuActions {
  /** `undefined`: the tab never moves between panes, so the row is left out. */
  readonly moveTarget?: (tabId: string) => PaneTabMoveTarget | undefined;
  readonly onMoveTab?: (tabId: string) => void;
  /** `false` leaves the tab's detach row out; without it every tab can be detached. */
  readonly canDetachTab?: (tabId: string) => boolean;
  readonly onCloseAllTabs?: () => void;
}

/** Props for {@link PaneTabMenu}. */
export interface PaneTabMenuProps {
  readonly tabId: string;
  /** The tab's own name; it names the menu. */
  readonly label: string;
  readonly anchorEl: HTMLElement;
  readonly closable: boolean;
  readonly closeLabel?: string;
  readonly detachLabel?: string;
  readonly actions?: PaneTabMenuActions;
  readonly onDetachTab?: (tabId: string) => void;
  /** Only in a separate window: sends the tab back to the main one. */
  readonly onReattachTab?: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onDismiss: () => void;
}

const ICON_CLASS = 'w-4 h-4 stroke-icon shrink-0';

/**
 * @primitive PaneTabMenu
 * @invariants
 * - The one right-click menu for workspace tabs: move to the neighbouring pane, detach, close, close all.
 * - Rows without a handler are left out; a move that is impossible right now stays visible but disabled.
 * - The menu dismisses itself before an action runs, because the action may unmount the anchoring tab.
 * - Zero `features/*` imports; hosts pass pane-aware behaviour through {@link PaneTabMenuActions}.
 * @consumers `<PaneTabBar />`, `<BrowserTabStrip />`
 */
export function PaneTabMenu(props: PaneTabMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const move = (): PaneTabMoveTarget | undefined =>
    props.actions?.onMoveTab ? props.actions.moveTarget?.(props.tabId) : undefined;

  const run = (action: (tabId: string) => void): void => {
    const tabId = props.tabId;
    props.onDismiss();
    action(tabId);
  };

  const row = (options: {
    readonly action: string;
    readonly icon: () => JSX.Element;
    readonly label: () => string;
    readonly disabled?: () => boolean;
    readonly danger?: boolean;
    readonly onSelect: (tabId: string) => void;
  }): JSX.Element => (
    <button
      type="button"
      role="menuitem"
      data-tab-action={options.action}
      disabled={options.disabled?.() ?? false}
      onClick={() => run(options.onSelect)}
      class={cn(
        'ura-cascade-row',
        POPOVER_ITEM_BASE_CLASS,
        'bg-transparent',
        options.disabled?.()
          ? 'text-fg-disabled cursor-not-allowed'
          : options.danger
            ? 'ura-danger-item text-safety-error-fg hover:bg-element-fill-hover'
            : 'text-fg-primary hover:bg-element-fill-hover active:bg-element-fill-selected',
      )}
    >
      <span class="inline-flex items-center gap-2 min-w-0">
        {options.icon()}
        <span class="truncate">{options.label()}</span>
      </span>
    </button>
  );

  return (
    <GlassPopover
      open
      onClose={props.onDismiss}
      role="menu"
      ariaLabel={props.label}
      placement="down"
      align="start"
      originBloom
      anchorEl={() => props.anchorEl}
    >
      <Show when={move()}>
        {(target) =>
          row({
            action: 'move',
            icon: () => (
              <Show
                when={target().direction === 'left'}
                fallback={<PanelRightDashed class={ICON_CLASS} aria-hidden="true" />}
              >
                <PanelLeftDashed class={ICON_CLASS} aria-hidden="true" />
              </Show>
            ),
            label: () =>
              t(
                target().direction === 'left'
                  ? 'shell.split.moveTabLeft'
                  : 'shell.split.moveTabRight',
              ),
            disabled: () => target().disabled === true,
            onSelect: (tabId) => props.actions?.onMoveTab?.(tabId),
          })
        }
      </Show>
      <Show when={props.onDetachTab}>
        {row({
          action: 'detach',
          icon: () => <Share05 class={ICON_CLASS} aria-hidden="true" />,
          label: () => props.detachLabel ?? t('shell.split.detachTab'),
          onSelect: (tabId) => props.onDetachTab?.(tabId),
        })}
      </Show>
      <Show when={props.onReattachTab}>
        {row({
          action: 'reattach',
          icon: () => <CornerDownLeft class={ICON_CLASS} aria-hidden="true" />,
          label: () => t('shell.split.reattach'),
          onSelect: (tabId) => props.onReattachTab?.(tabId),
        })}
      </Show>
      <Show
        when={
          (move() || props.onDetachTab || props.onReattachTab) &&
          (props.closable || props.actions?.onCloseAllTabs)
        }
      >
        <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
      </Show>
      <Show when={props.closable}>
        {row({
          action: 'close',
          icon: () => <X class={ICON_CLASS} aria-hidden="true" />,
          label: () => props.closeLabel ?? t('primitive.close'),
          onSelect: (tabId) => props.onCloseTab(tabId),
        })}
      </Show>
      <Show when={props.actions?.onCloseAllTabs}>
        {row({
          action: 'close-all',
          icon: () => <CopyX class={ICON_CLASS} aria-hidden="true" />,
          label: () => t('shell.split.closeAllTabs'),
          danger: true,
          onSelect: () => props.actions?.onCloseAllTabs?.(),
        })}
      </Show>
    </GlassPopover>
  );
}
