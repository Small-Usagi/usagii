import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import type { BrowserOverlayIpc } from '../../lib/engine-ipc/browser-overlay';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { UnstyledButton, type UnstyledButtonProps } from '../../primitives/controls/UnstyledButton';
import { createFormatForDisplay, useOptionalAppHotkeys } from '../../primitives/hotkeys';
import {
  Code,
  Ellipsis,
  ExternalLink,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Search,
  Smartphone,
  Trash2 as Trash,
  ZoomIn,
  ZoomOut,
} from '../../primitives/icon';
import { PositionedMenuPortal } from '../../primitives/overlay/PositionedMenuPortal';
import { POPOVER_SECTION_LABEL_CLASS } from '../../primitives/shared';
import { appHotkeys } from '../../registries/appHotkeys';
import {
  type BrowserOverflowDeviceMenu,
  buildTier1OverflowEntries,
  createBrowserOverflowController,
} from './browser-overflow-items';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

export interface BrowserOverflowLabels {
  readonly menu: string;
  readonly devtools: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly zoomReset: string;
  readonly hardReload: string;
  readonly clearData: string;
  readonly clearDataNote: string;
  readonly find: string;
  readonly theme: string;
  readonly themeLight: string;
  readonly themeDark: string;
  readonly themeSystem: string;
  readonly device: string;
  readonly deviceRotate: string;
  readonly openExternal: string;
}

/** Secondary browser controls routed across the 3-tier adaptive overlay architecture. */
export function BrowserOverflowMenu(props: {
  readonly session: PreviewTabSession;
  readonly labels: BrowserOverflowLabels;
  readonly narrow: boolean;
  readonly surfaceId?: string;
  readonly overlayIpc?: BrowserOverlayIpc;
  readonly onBeforeOpen?: () => void;
  readonly onOpenFind: () => void;
  readonly device?: BrowserOverflowDeviceMenu;
}): JSX.Element {
  const menuId = createUniqueId();
  const [activeItem, setActiveItem] = createSignal<HTMLButtonElement>();
  const [menuEl, setMenuEl] = createSignal<HTMLDivElement>();
  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;

  const items = () =>
    Array.from(
      menuEl()?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled)',
      ) ?? [],
    );

  const effectiveHotkeys = useOptionalAppHotkeys();
  const formatForDisplay = createFormatForDisplay();
  const manifestShortcut = (id: 'browser.find' | 'browser.hardReload'): string | undefined => {
    const entry = effectiveHotkeys()?.[id] ?? appHotkeys[id];
    return entry && entry.hotkey !== null ? formatForDisplay(entry.hotkey) : undefined;
  };

  function setZoom(delta?: number): void {
    const tab = props.session.activeTab();
    if (!tab) return;
    const zoom = delta === undefined ? 1 : Math.min(2, Math.max(0.5, tab.zoom + delta));
    void props.session.setZoom(tab.tabId, zoom);
  }

  function openExternal(): void {
    const tab = props.session.activeTab();
    if (tab) void props.session.openExternal(tab.url);
  }

  function runActionById(itemId: string): void {
    switch (itemId) {
      case 'openExternal':
        openExternal();
        return;
      case 'devtools': {
        const tabId = props.session.activeTabId();
        if (tabId) void props.session.openDevtools(tabId);
        return;
      }
      case 'zoomIn':
        setZoom(0.1);
        return;
      case 'zoomOut':
        setZoom(-0.1);
        return;
      case 'zoomReset':
        setZoom();
        return;
      case 'hardReload': {
        const tabId = props.session.activeTabId();
        if (tabId) void props.session.hardReload(tabId);
        return;
      }
      case 'find':
        props.onOpenFind();
        return;
      case 'clearData':
        void props.session.clearData();
        return;
      case 'device:rotate':
        props.device?.onRotate();
        return;
      default:
        if (itemId.startsWith('device:')) {
          props.device?.onSelect(itemId.slice('device:'.length));
        }
    }
  }

  const ctrl = createBrowserOverflowController({
    session: () => props.session,
    surfaceId: () => props.surfaceId,
    overlayIpc: () => props.overlayIpc,
    labels: () => props.labels,
    device: () => props.device,
    onBeforeOpen: () => props.onBeforeOpen,
    buildTier1Entries: () =>
      buildTier1OverflowEntries({
        labels: props.labels,
        narrow: props.narrow,
        device: props.device,
        shortcuts: {
          openExternal: formatForDisplay('Mod+Enter'),
          devtools: formatForDisplay('F12'),
          zoomIn: formatForDisplay('Mod+='),
          zoomOut: formatForDisplay('Mod+-'),
          zoomReset: formatForDisplay('Mod+0'),
          hardReload: manifestShortcut('browser.hardReload'),
          find: manifestShortcut('browser.find'),
        },
      }),
    runActionById,
    getTriggerEl: () => triggerEl,
    getRootEl: () => rootEl,
    getMenuEl: () => menuEl(),
    getItems: items,
    setActiveItem,
  });

  function handleTriggerKeyDown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
      case 'Enter':
      case ' ':
        event.preventDefault();
        ctrl.openMenu('first');
        break;
      case 'ArrowUp':
        event.preventDefault();
        ctrl.openMenu('last');
        break;
      case 'Escape':
        if (ctrl.isOpen()) {
          event.preventDefault();
          event.stopPropagation();
          ctrl.closeMenu(true);
        }
        break;
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent): void {
    if (!ctrl.isSolidMenuOpen()) return;
    const buttons = items();
    const current = activeItem();
    const index = current ? buttons.indexOf(current) : -1;
    let target: HTMLButtonElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        target = buttons[(index + 1) % buttons.length];
        break;
      case 'ArrowUp':
        target = buttons[index <= 0 ? buttons.length - 1 : index - 1];
        break;
      case 'Home':
        target = buttons[0];
        break;
      case 'End':
        target = buttons.at(-1);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        ctrl.closeMenu(true);
        return;
      default:
        return;
    }
    event.preventDefault();
    target?.focus();
  }

  function Item(item: {
    readonly label: string;
    readonly icon?: JSX.Element;
    readonly shortcut?: string;
    readonly danger?: boolean;
    readonly checked?: boolean;
    readonly disabled?: boolean;
    readonly onSelect: () => void;
  }): JSX.Element {
    let button: HTMLButtonElement | undefined;

    function select(): void {
      if (!ctrl.isSolidMenuOpen()) return;
      ctrl.closeMenu(true);
      item.onSelect();
    }

    const content = (
      <span class="inline-flex items-center gap-2 min-w-0">
        <Show when={item.icon}>
          <span
            aria-hidden="true"
            class={cn('inline-flex shrink-0', {
              'text-fg-secondary': !item.danger,
              'text-safety-error-fg': Boolean(item.danger),
            })}
          >
            {item.icon}
          </span>
        </Show>
        <span class="truncate">{item.label}</span>
      </span>
    );

    const buttonProps = {
      get tabindex() {
        return button === activeItem() && button !== undefined ? 0 : -1;
      },
      'aria-label': item.label,
      disabled: item.disabled,
      get classList() {
        return {
          'text-fg-primary': !item.danger,
          'ura-danger-item text-safety-error-fg': Boolean(item.danger),
          'bg-element-fill-selected': item.checked === true,
          'bg-transparent': item.checked !== true,
        };
      },
      onFocus: (event) => {
        if (ctrl.isSolidMenuOpen()) setActiveItem(event.currentTarget);
      },
      onClick: select,
      onKeyDown: (event) => {
        if (ctrl.isSolidMenuOpen() && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          select();
        }
      },
    } satisfies UnstyledButtonProps;

    return (
      <Show
        when={item.checked === undefined}
        fallback={
          <UnstyledButton
            ref={(el) => {
              button = el;
            }}
            type="button"
            role="menuitemradio"
            aria-checked={item.checked ? 'true' : 'false'}
            variant="cascade-menu-item"
            {...buttonProps}
          >
            {content}
            <Show when={item.checked}>
              <span aria-hidden="true">✓</span>
            </Show>
          </UnstyledButton>
        }
      >
        <UnstyledButton
          ref={(el) => {
            button = el;
          }}
          type="button"
          role="menuitem"
          variant="cascade-menu-item"
          {...buttonProps}
        >
          {content}
          <Show when={item.shortcut}>
            {(shortcut) => (
              <span aria-hidden="true" class="ura-menu-shortcut font-code text-fg-muted shrink-0">
                {shortcut()}
              </span>
            )}
          </Show>
        </UnstyledButton>
      </Show>
    );
  }

  return (
    <div ref={rootEl} class="relative inline-flex flex-col items-start gap-2 font-ui">
      <UnstyledButton
        ref={(el) => {
          triggerEl = el;
        }}
        type="button"
        aria-label={props.labels.menu}
        title={props.labels.menu}
        aria-haspopup="menu"
        aria-expanded={ctrl.isOpen() ? 'true' : 'false'}
        aria-controls={ctrl.isSolidMenuOpen() ? menuId : undefined}
        variant="toolbar-menu-trigger"
        onPointerDown={ctrl.pressTrigger}
        onClick={ctrl.clickTrigger}
        onKeyDown={handleTriggerKeyDown}
      >
        <Ellipsis aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
      </UnstyledButton>
      <PositionedMenuPortal
        open={ctrl.isSolidMenuOpen()}
        rect={ctrl.solidRect()}
        anchorEl={() => triggerEl}
        maxHeightPx={ctrl.solidMaxHeight()}
        id={menuId}
        ariaLabel={props.labels.menu}
        panelRef={(el) => setMenuEl(el)}
        onKeyDown={handleMenuKeyDown}
      >
        <Item
          label={props.labels.openExternal}
          shortcut={formatForDisplay('Mod+Enter')}
          icon={<ExternalLink aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={openExternal}
        />
        <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
        <Item
          label={props.labels.devtools}
          shortcut={formatForDisplay('F12')}
          icon={<Code aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => runActionById('devtools')}
        />
        <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
        <Item
          label={props.labels.zoomIn}
          shortcut={formatForDisplay('Mod+=')}
          icon={<ZoomIn aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => setZoom(0.1)}
        />
        <Item
          label={props.labels.zoomOut}
          shortcut={formatForDisplay('Mod+-')}
          icon={<ZoomOut aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => setZoom(-0.1)}
        />
        <Item
          label={props.labels.zoomReset}
          shortcut={formatForDisplay('Mod+0')}
          icon={<Maximize2 aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => setZoom()}
        />
        <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
        <Item
          label={props.labels.hardReload}
          shortcut={manifestShortcut('browser.hardReload')}
          icon={<RefreshCw aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => runActionById('hardReload')}
        />
        <Item
          label={props.labels.find}
          shortcut={manifestShortcut('browser.find')}
          icon={<Search aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => props.onOpenFind()}
        />
        <Item
          label={props.labels.clearData}
          danger
          icon={<Trash aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
          onSelect={() => runActionById('clearData')}
        />
        <Show when={props.narrow ? props.device : undefined}>
          {(device) => (
            <fieldset class="m-0 flex min-w-0 flex-col gap-0 border-0 p-0 pb-1 ura-divider-b">
              <legend class={POPOVER_SECTION_LABEL_CLASS}>{props.labels.device}</legend>
              <For each={device().options}>
                {(option) => (
                  <Item
                    label={option.label}
                    icon={<Smartphone aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
                    checked={device().value === option.id}
                    onSelect={() => device().onSelect(option.id)}
                  />
                )}
              </For>
              <Item
                label={props.labels.deviceRotate}
                disabled={device().canRotate === false}
                icon={<RotateCcw aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
                onSelect={() => device().onRotate()}
              />
            </fieldset>
          )}
        </Show>
      </PositionedMenuPortal>
    </div>
  );
}
