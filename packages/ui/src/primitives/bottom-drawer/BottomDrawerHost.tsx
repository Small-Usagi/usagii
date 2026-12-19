import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show, untrack } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import { isIMECompositionEvent } from '../../lib/ime';
import type { BottomPaneKind, BottomPaneRegistry } from '../../registries/bottomPaneRegistry';
import type { PaneRegistry } from '../../registries/paneRegistry';
import { sizePresence } from '../motion/presence';
import {
  BOTTOM_PANE_POLICY,
  type PaneColumnState,
  PaneContainer,
  type PaneSlotPolicy,
  type PaneTabState,
} from '../split-pane/PaneContainer';
import type { PaneSpawnEntry } from '../tabs/PaneTabBar';

export const BOTTOM_DRAWER_MIN_HEIGHT_PX = 140 as const;
export const BOTTOM_DRAWER_DEFAULT_HEIGHT_PX = 220 as const;
export const BOTTOM_DRAWER_MAX_HEIGHT_PX = 560 as const;
export const BOTTOM_DRAWER_MAX_HEIGHT_RATIO = 0.65 as const;

/** Tab state for one view inside {@link BottomDrawerHost}. */
export type BottomDrawerTabState = PaneTabState;

/** Props for {@link BottomDrawerHost}. */
export interface BottomDrawerHostProps {
  readonly open: boolean;
  readonly paneId?: string;
  readonly tabs: readonly BottomDrawerTabState[];
  readonly activeTabId: string | null;
  readonly heightPx?: number;
  readonly minHeightPx?: number;
  readonly maxHeightPx?: number;
  readonly registry: BottomPaneRegistry;
  readonly ariaLabel?: string;
  readonly resizeLabel?: string;
  readonly addLabel?: string;
  readonly closeTabLabel?: string;
  readonly hideTabBar?: boolean;
  readonly focused?: boolean;
  readonly contentInert?: boolean;
  readonly resolveSpawnEntries?: (
    pane: PaneColumnState,
    activeTab: PaneTabState | undefined,
    defaults: readonly PaneSpawnEntry[],
  ) => readonly PaneSpawnEntry[];
  readonly onSelectTab: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onSpawnTab: (kind: BottomPaneKind) => void;
  readonly onFocusPane?: (paneId: string) => void;
  readonly onTabPointerDown?: (paneId: string, tabId: string, event: PointerEvent) => void;
  readonly onResizeHeight?: (heightPx: number, commit: boolean) => void;
  readonly onResetHeight?: () => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  readonly onToggleShortcut?: () => void;
}

function clampDrawerHeight(px: number | undefined, minPx: number, maxPx: number): number {
  if (px === undefined || !Number.isFinite(px)) return BOTTOM_DRAWER_DEFAULT_HEIGHT_PX;
  return Math.round(Math.min(maxPx, Math.max(minPx, px)));
}

/**
 * @primitive BottomDrawerHost
 * @invariants
 * - Dedicated terminal/utility bottom tray docked strictly inside the Main Chat column (`min-h: 140px`,
 *   `max-h: 65%`, `Ctrl+\``), inset `px-2` + `mb-2` with its own `rounded-panel` bordered card
 *   (`[data-bottom-drawer-host="true"]`: `bg-bg-surface`, `border-border-subtle`, `shadow-floating`) so it
 *   never touches canvas edges or spans underneath Right Split Panes; `sizePresence` attaches directly to
 *   `[data-bottom-drawer-frame="true"]` inside Main Chat.
 * - Backed by the unified `<PaneContainer />` (`role: 'bottom'`, `canSplit: false`, `canDetach: false`,
 *   `collapseWhenEmpty: true`) and the isolated `BottomPaneRegistry` (`'terminal'`, future `'verify-output'` /
 *   `'code-mode'`) so general workspace tabs (`'chat'`, `'browser'`, `'git'`, `'file-explorer'`, etc.) cannot
 *   be opened in or dropped into `<BottomDrawerHost />`.
 * - Single persisted pixel height updated normally via its top `<Splitter />` handle; top Terminal button /
 *   `Ctrl+\`` toggles open/closed while keeping terminal tabs warm in keep-alive.
 * - Its `<PaneTabBar />` header is `bg-bg-subtle`; the card sets `--ura-tab-active-bg: var(--ura-bg-surface)`
 *   so the active bottom-flush tab merges into the drawer body. Clicking `+` spawns directly when `'terminal'`
 *   is the only registered bottom entry, and hides when nothing can spawn.
 * - Auto-collapses whenever `open === false` or `tabs.length === 0`; lazily mounts on first open (`hasOpened`)
 *   and stays warm in keep-alive (`sizePresence({ axis: 'height', spring: 'pane', active })` parking at
 *   `height: 0px`, `visibility: hidden`, `inert`, views parked via `<PaneContainer hidden={restCollapsed()} />`),
 *   retaining the last non-empty `tabs`/`activeTabId` snapshot while `!restCollapsed()` so closing the last tab
 *   slides its content out and disposes it once parked at rest; the `<Splitter />` and any `floatingAccessory`
 *   render only while visible.
 * - The active view's `headerActions` render in the tab bar's trailing slot and optional `floatingAccessory`
 *   floats above the drawer's top-right edge; intra-bar tab reordering stays confined to the bottom tray.
 * @consumers Main Chat column (`AppShell.tsx`), `BottomPaneRegistry` views (`Terminal`, future `Auto-Verify Logs`, `Code Mode Playground`)
 */
export function BottomDrawerHost(props: BottomDrawerHostProps): JSX.Element {
  const paneId = (): string => props.paneId ?? 'bottom';
  const minHeight = (): number => props.minHeightPx ?? BOTTOM_DRAWER_MIN_HEIGHT_PX;
  const maxHeight = (): number => props.maxHeightPx ?? BOTTOM_DRAWER_MAX_HEIGHT_PX;
  const resolvedHeight = (): number => clampDrawerHeight(props.heightPx, minHeight(), maxHeight());
  const isVisible = (): boolean => props.open && props.tabs.length > 0;
  const [hasOpened, setHasOpened] = createSignal(untrack(isVisible));
  const [restCollapsed, setRestCollapsed] = createSignal(untrack(() => !isVisible()));
  const [retainedSnapshot, setRetainedSnapshot] = createSignal<{
    readonly tabs: readonly BottomDrawerTabState[];
    readonly activeTabId: string | null;
  }>(
    untrack(() =>
      props.tabs.length > 0
        ? { tabs: props.tabs, activeTabId: props.activeTabId }
        : { tabs: [], activeTabId: null },
    ),
  );
  createEffect(isVisible, (visible) => {
    if (visible) setHasOpened(true);
  });
  createEffect(
    () => ({
      tabs: props.tabs,
      activeTabId: props.activeTabId,
      collapsed: restCollapsed(),
    }),
    ({ tabs, activeTabId, collapsed }) => {
      if (tabs.length > 0) {
        setRetainedSnapshot((prev) =>
          prev.tabs === tabs && prev.activeTabId === activeTabId ? prev : { tabs, activeTabId },
        );
      } else if (collapsed) {
        setRetainedSnapshot((prev) =>
          prev.tabs.length === 0 && prev.activeTabId === null
            ? prev
            : { tabs: [], activeTabId: null },
        );
      }
    },
  );
  const presence = sizePresence({
    axis: 'height',
    edge: 'end',
    spring: 'pane',
    active: isVisible,
    onRestChange: setRestCollapsed,
  });

  const activeTab = createMemo(() => {
    if (props.tabs.length === 0) return undefined;
    return props.tabs.find((tab) => tab.id === props.activeTabId) ?? props.tabs[0];
  });

  const activeRegistration = createMemo(() => {
    const current = activeTab();
    return current ? props.registry.get(current.kind) : undefined;
  });

  const paneColumn = createMemo<PaneColumnState>(() => {
    if (props.tabs.length > 0) {
      return {
        id: paneId(),
        activeTabId: props.activeTabId,
        tabs: props.tabs,
      };
    }
    const retained = retainedSnapshot();
    return {
      id: paneId(),
      activeTabId: !restCollapsed() ? retained.activeTabId : null,
      tabs: !restCollapsed() ? retained.tabs : [],
    };
  });

  const drawerPolicy = createMemo<PaneSlotPolicy>(() => BOTTOM_PANE_POLICY);

  createEffect(
    () => undefined,
    () => {
      if (typeof document === 'undefined' || !props.onToggleShortcut) return;
      const handleKeyDown = (event: KeyboardEvent): void => {
        if (isIMECompositionEvent(event)) return;
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key === '`'
        ) {
          event.preventDefault();
          props.onToggleShortcut?.();
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('keydown', handleKeyDown);
      };
    },
  );

  return (
    <>
      <Show when={isVisible()}>
        <Show when={activeTab()} keyed>
          {(currentTab) => (
            <Show when={activeRegistration()?.floatingAccessory} keyed>
              {(Floating) => (
                <div class="relative h-0 shrink-0 z-20 px-2">
                  <div data-bottom-drawer-floating="true" class="ura-bottom-drawer-floating">
                    <Floating
                      paneId={paneId()}
                      tabId={currentTab.id}
                      kind={currentTab.kind}
                      meta={currentTab.meta}
                      onClose={() => props.onCloseTab(currentTab.id)}
                    />
                  </div>
                </div>
              )}
            </Show>
          )}
        </Show>
      </Show>
      <Show when={isVisible()}>
        <Splitter
          seam
          orientation="horizontal"
          ariaLabel={props.resizeLabel ?? 'Resize bottom drawer'}
          value={resolvedHeight()}
          min={minHeight()}
          max={maxHeight()}
          step={16}
          shiftStep={64}
          onChange={(next, commit) => props.onResizeHeight?.(next, commit)}
          onReset={() => props.onResetHeight?.()}
          onDragStateChange={props.onDragStateChange}
        />
      </Show>
      <Show when={hasOpened()}>
        <div
          ref={presence}
          data-bottom-drawer-frame="true"
          aria-hidden={!isVisible() ? 'true' : undefined}
          inert={restCollapsed()}
          style={{ '--ura-drawer-height-px': String(resolvedHeight()) }}
          class="ura-bottom-drawer shrink-0 min-h-0 flex flex-col px-2 overflow-hidden"
        >
          <section
            data-bottom-drawer-host="true"
            aria-label={props.ariaLabel ?? 'Bottom drawer'}
            class="flex-1 min-h-0 mb-2 flex flex-col rounded-panel border border-solid border-border-subtle bg-bg-surface shadow-floating overflow-hidden"
          >
            <PaneContainer
              pane={paneColumn()}
              registry={props.registry as PaneRegistry}
              policy={drawerPolicy()}
              ariaLabel={props.ariaLabel ?? 'Bottom drawer tabs'}
              addLabel={props.addLabel}
              closeTabLabel={props.closeTabLabel}
              hideTabBar={props.hideTabBar}
              focused={props.focused}
              contentInert={props.contentInert}
              hidden={restCollapsed()}
              resolveSpawnEntries={(pane, tab, defaults) => {
                const resolved = props.resolveSpawnEntries
                  ? props.resolveSpawnEntries(pane, tab, defaults)
                  : defaults;
                // Nothing left to spawn: drop the `+` entirely instead of showing a dead button.
                return resolved.some((entry) => !entry.disabled) ? resolved : [];
              }}
              onSelectTab={(_pid, tabId) => props.onSelectTab(tabId)}
              onCloseTab={(_pid, tabId) => props.onCloseTab(tabId)}
              onSpawnTab={(_pid, kind) => props.onSpawnTab(kind)}
              onFocusPane={props.onFocusPane}
              onTabPointerDown={props.onTabPointerDown}
            />
          </section>
        </div>
      </Show>
    </>
  );
}
