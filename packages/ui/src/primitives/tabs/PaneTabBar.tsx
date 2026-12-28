import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { FadeTruncate } from '../controls/FadeTruncate';
import { CornerDownLeft, PanelRightClose, Plus, Share05, X } from '../icon';
import { createFlipList } from '../motion';
import { GlassPopover } from '../overlay/GlassPopover';
import { POPOVER_ITEM_BASE_CLASS, usePrimitiveTranslate } from '../shared';
import { PaneTabMenu, type PaneTabMenuActions } from './PaneTabMenu';
import { createTabStripScrollEdges, handleTabStripWheel } from './tabStripScroll';

/** Tab item rendered inside {@link PaneTabBar}. */
export interface PaneTabItem {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly closable?: boolean;
  readonly onPreload?: () => void;
}

/** Registry-driven spawn option surfaced in the `+` menu of {@link PaneTabBar}. */
export interface PaneSpawnEntry {
  readonly kind: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly disabled?: boolean;
  readonly onPreload?: () => void;
}

/** Props for {@link PaneTabBar}. */
export interface PaneTabBarProps {
  readonly ariaLabel: string;
  readonly tabs: readonly PaneTabItem[];
  readonly activeTabId: string | null;
  readonly spawnEntries: readonly PaneSpawnEntry[];
  readonly leadingContent?: JSX.Element;
  readonly onSelectTab: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onSpawn: (kind: string) => void;
  /** Move, close-all and similar rows of the tabs' right-click menu. */
  readonly tabMenu?: PaneTabMenuActions;
  /** Folds the pane away and keeps its tabs. */
  readonly onCollapsePane?: () => void;
  readonly onDetachTab?: (tabId: string) => void;
  readonly onDetachPane?: () => void;
  readonly onReattachWindow?: () => void;
  readonly onTabPointerDown?: (tabId: string, event: PointerEvent) => void;
  readonly canDetach?: boolean;
  readonly isDetached?: boolean;
  readonly addLabel?: string;
  readonly closeTabLabel?: string;
  readonly detachTabLabel?: string;
  readonly detachPaneLabel?: string;
  readonly reattachLabel?: string;
  readonly trailing?: JSX.Element;
  readonly dataSplitHeader?: boolean;
  readonly tauriDragRegion?: boolean;
  readonly hideDivider?: boolean;
  readonly hideSingleTab?: boolean;
}

const ACTION_ICON_BTN_CLASS =
  'ura-pane-bar-btn ura-icon-btn ura-icon-pressable relative inline-flex items-center justify-center rounded-pill border border-solid border-transparent bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover disabled:text-fg-disabled disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

/**
 * @primitive PaneTabBar
 * @invariants
 * - Shared closable tab strip for `<RightSplitHost />` and `<BottomDrawerHost />`, with optional `leadingContent` slot.
 * - Zero-Shift Corner-Pinned Full-Height Tab Strip (`36px` height, `1px solid transparent` resting side borders, `<FadeTruncate />` labels, concentric top corners and outward bottom scoops on active tabs). Fill only: no tab, bar or foot-curve hairline.
 * - The tab list hugs its tabs inside a `flex-1` track so the `+` button follows immediately to the right of the rightmost tab until reaching the trailing controls; on overflow, the strip scrolls horizontally (wheel + scroll) with CSS `mask-image` edge fades (`data-scroll-left` / `data-scroll-right`).
 * - The `+` button is its own FLIP item on the track, so it glides with the tabs as they come and go.
 * - FLIP motion keys tabs by `id`; closable tabs overlay a focusable close button on the icon slot and support middle-click dismissal.
 * - Clicking `+` spawns immediately when `spawnEntries.length === 1`; otherwise opens an origin-blooming `<GlassPopover />` menu. Pointer entry on a tab, an enabled menu row, or the single-entry `+` calls `onPreload`.
 * - Pane-level actions (`Detach`, `Re-attach`, `Collapse`) are trailing icon buttons; right-click on a tab opens `<PaneTabMenu />`.
 * @consumers `<PaneContainer />`, `<RightSplitHost />`, `<BottomDrawerHost />`, detached pane windows
 */
export function PaneTabBar(props: PaneTabBarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const flipRef = createFlipList({
    spring: 'popover',
    enterFrom: 'translateY(100%)',
    exitTo: 'translateY(100%)',
    fade: false,
  });
  const trackFlipRef = createFlipList({ spring: 'popover' });
  const [tabListEl, setTabListEl] = createSignal<HTMLDivElement | undefined>(undefined);
  const { edges: scrollEdges, refresh: refreshScrollEdges } = createTabStripScrollEdges(
    tabListEl,
    () => props.tabs.map((tab) => tab.id).join('\n'),
  );
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [tabMenuState, setTabMenuState] = createSignal<{
    readonly tabId: string;
    readonly anchorEl: HTMLElement;
  } | null>(null);
  let addBtnEl: HTMLButtonElement | undefined;

  const showTabList = (): boolean => !(props.hideSingleTab && props.tabs.length <= 1);
  const canShowDetachPane = (): boolean => Boolean(props.canDetach && props.onDetachPane);
  const canShowDetachTab = (): boolean => Boolean(props.canDetach && props.onDetachTab);
  const canShowReattach = (): boolean => Boolean(props.isDetached && props.onReattachWindow);
  const hasTabMenu = (tab: PaneTabItem): boolean =>
    tab.closable !== false ||
    canShowDetachTab() ||
    Boolean(props.tabMenu?.onMoveTab && props.tabMenu.moveTarget?.(tab.id) !== undefined) ||
    Boolean(props.tabMenu?.onCloseAllTabs);

  const handleAddClick = (): void => {
    const enabledEntries = props.spawnEntries.filter((entry) => !entry.disabled);
    if (props.spawnEntries.length === 1) {
      const only = props.spawnEntries[0];
      if (only && !only.disabled) {
        props.onSpawn(only.kind);
      }
      return;
    }
    if (enabledEntries.length === 0 && props.spawnEntries.length === 0) {
      return;
    }
    setMenuOpen((prev) => !prev);
  };

  return (
    <header
      data-pane-tab-bar="true"
      data-split-header={props.dataSplitHeader ? 'true' : undefined}
      data-tauri-drag-region={props.tauriDragRegion ? true : undefined}
      class={cn(
        'ura-pane-tab-bar pr-1.5 flex items-center justify-between gap-1 shrink-0 select-none',
        !props.hideDivider && 'ura-divider-b',
      )}
    >
      <div
        ref={trackFlipRef}
        data-tauri-drag-region={props.tauriDragRegion ? true : undefined}
        class="ura-pane-tab-track relative flex-1 min-w-0 h-full flex items-center gap-1"
      >
        <Show
          when={props.leadingContent}
          fallback={
            <Show when={showTabList()}>
              <div
                ref={(el) => {
                  setTabListEl(el);
                  flipRef(el);
                }}
                role="tablist"
                aria-label={props.ariaLabel}
                data-scroll-left={scrollEdges().left ? 'true' : undefined}
                data-scroll-right={scrollEdges().right ? 'true' : undefined}
                onScroll={refreshScrollEdges}
                onWheel={(event) => handleTabStripWheel(event, event.currentTarget)}
                class="ura-pane-tab-list relative shrink min-w-0 h-full flex items-end gap-1 overflow-x-auto scrollbar-none"
              >
                <For each={props.tabs} keyed={(item) => item.id}>
                  {(tab) => {
                    const isActive = () => tab().id === props.activeTabId;
                    const closable = () => tab().closable !== false;
                    const openMenu = (event: MouseEvent & { currentTarget: HTMLElement }): void => {
                      if (!hasTabMenu(tab())) return;
                      event.preventDefault();
                      setMenuOpen(false);
                      setTabMenuState({ tabId: tab().id, anchorEl: event.currentTarget });
                    };
                    return (
                      <div
                        data-flip-item
                        data-pane-tab={tab().id}
                        data-active={isActive() ? 'true' : 'false'}
                        class={cn(
                          'ura-strip-tab flex min-w-control-height max-w-sidebar shrink-0 items-center',
                          isActive()
                            ? 'text-fg-primary'
                            : 'text-fg-secondary hover:text-fg-primary',
                        )}
                        onAuxClick={(event) => {
                          if (event.button !== 1 || !closable()) return;
                          event.preventDefault();
                          props.onCloseTab(tab().id);
                        }}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive() ? 'true' : 'false'}
                          onPointerEnter={() => tab().onPreload?.()}
                          onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            props.onTabPointerDown?.(tab().id, event);
                          }}
                          onContextMenu={openMenu}
                          onClick={() => props.onSelectTab(tab().id)}
                          class="ura-tab-select flex h-full min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent text-caption font-label leading-none text-inherit cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                        >
                          <Show when={closable() || tab().icon}>
                            <span aria-hidden="true" class="ura-tab-icon-slot">
                              <Show when={tab().icon}>{(renderIcon) => renderIcon()()}</Show>
                            </span>
                          </Show>
                          <FadeTruncate text={tab().label} class="min-w-0 flex-1" />
                        </button>
                        <Show when={closable()}>
                          <button
                            type="button"
                            aria-label={
                              props.tabs.length === 1
                                ? (props.closeTabLabel ?? 'Close')
                                : `${props.closeTabLabel ?? 'Close'} ${tab().label}`
                            }
                            title={
                              props.tabs.length === 1
                                ? (props.closeTabLabel ?? 'Close')
                                : `${props.closeTabLabel ?? 'Close'} ${tab().label}`
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onCloseTab(tab().id);
                            }}
                            onContextMenu={openMenu}
                            data-press-mode="glyph"
                            data-icon-size="12"
                            class="ura-tab-close ura-icon-btn ura-icon-pressable border border-solid border-transparent bg-transparent text-fg-muted hover:text-fg-primary hover:bg-element-fill-hover cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                          >
                            <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
                          </button>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </div>
            </Show>
          }
        >
          {(slot) => <div class="min-w-0 shrink h-full flex items-stretch">{slot()}</div>}
        </Show>

        <Show when={props.spawnEntries.length > 0}>
          <div data-flip-item class="relative inline-flex items-center shrink-0">
            <button
              ref={(el) => {
                addBtnEl = el;
              }}
              type="button"
              data-pane-add-trigger="true"
              data-press-mode="glyph"
              data-icon-size="16"
              aria-label={props.addLabel ?? 'New tab'}
              aria-haspopup={props.spawnEntries.length > 1 ? 'menu' : undefined}
              aria-expanded={
                props.spawnEntries.length > 1 ? (menuOpen() ? 'true' : 'false') : undefined
              }
              title={props.addLabel ?? 'New tab'}
              onPointerEnter={() => {
                const only = props.spawnEntries.length === 1 ? props.spawnEntries[0] : undefined;
                if (only && !only.disabled) only.onPreload?.();
              }}
              onClick={handleAddClick}
              class={ACTION_ICON_BTN_CLASS}
            >
              <Plus class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
            </button>

            <Show when={props.spawnEntries.length > 1}>
              <GlassPopover
                open={menuOpen()}
                onClose={() => setMenuOpen(false)}
                role="menu"
                ariaLabel={props.addLabel ?? 'New tab'}
                placement="down"
                align="end"
                originBloom
                anchorEl={() => addBtnEl}
              >
                <For each={props.spawnEntries}>
                  {(entry) => (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={entry.disabled}
                      aria-disabled={entry.disabled ? 'true' : undefined}
                      onPointerEnter={() => {
                        if (!entry.disabled) entry.onPreload?.();
                      }}
                      onClick={() => {
                        if (entry.disabled) return;
                        props.onSpawn(entry.kind);
                        setMenuOpen(false);
                      }}
                      class={cn(
                        'ura-cascade-row',
                        POPOVER_ITEM_BASE_CLASS,
                        !entry.disabled
                          ? 'text-fg-primary bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected'
                          : 'text-fg-disabled bg-transparent cursor-not-allowed',
                      )}
                    >
                      <span class="inline-flex items-center gap-2 min-w-0">
                        <Show when={entry.icon}>{(renderIcon) => renderIcon()()}</Show>
                        <span class="truncate">{entry.label}</span>
                      </span>
                    </button>
                  )}
                </For>
              </GlassPopover>
            </Show>
          </div>
        </Show>
      </div>

      <div class="flex items-center gap-1 shrink-0">
        {props.trailing}

        <Show when={canShowReattach()}>
          <button
            type="button"
            data-reattach-window-trigger="true"
            data-press-mode="glyph"
            data-icon-size="16"
            aria-label={props.reattachLabel ?? 'Re-attach to Main Window'}
            title={props.reattachLabel ?? 'Re-attach to Main Window'}
            onClick={() => props.onReattachWindow?.()}
            class={ACTION_ICON_BTN_CLASS}
          >
            <CornerDownLeft class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
          </button>
        </Show>

        <Show when={canShowDetachPane()}>
          <button
            type="button"
            data-detach-pane-trigger="true"
            data-press-mode="glyph"
            data-icon-size="16"
            aria-label={props.detachPaneLabel ?? t('shell.split.detachPane')}
            title={props.detachPaneLabel ?? t('shell.split.detachPane')}
            onClick={() => props.onDetachPane?.()}
            class={ACTION_ICON_BTN_CLASS}
          >
            <Share05 class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
          </button>
        </Show>

        <Show when={props.onCollapsePane}>
          <button
            type="button"
            data-collapse-pane-trigger="true"
            data-press-mode="glyph"
            data-icon-size="16"
            aria-label={t('shell.split.collapsePane')}
            title={t('shell.split.collapsePane')}
            onClick={() => props.onCollapsePane?.()}
            class={ACTION_ICON_BTN_CLASS}
          >
            <PanelRightClose class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
          </button>
        </Show>
      </div>

      <Show when={tabMenuState()}>
        {(state) => {
          const targetTab = () => props.tabs.find((item) => item.id === state().tabId);
          return (
            <PaneTabMenu
              tabId={state().tabId}
              anchorEl={state().anchorEl}
              label={targetTab()?.label ?? props.ariaLabel}
              closable={targetTab()?.closable !== false}
              closeLabel={props.closeTabLabel}
              detachLabel={props.detachTabLabel}
              actions={props.tabMenu}
              onDetachTab={canShowDetachTab() ? props.onDetachTab : undefined}
              onCloseTab={props.onCloseTab}
              onDismiss={() => setTabMenuState(null)}
            />
          );
        }}
      </Show>
    </header>
  );
}
