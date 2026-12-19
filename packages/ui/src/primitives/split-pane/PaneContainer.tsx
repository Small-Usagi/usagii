import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { isIMECompositionEvent } from '../../lib/ime';
import type { PaneKind, PaneRegistry } from '../../registries/paneRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import { type MotionHandle, motionAnimate } from '../motion/animate';
import {
  createDeferredAfterLayoutMotion,
  flexPresence,
  LAYOUT_ENTERING_ATTR,
  liveSiblingCount,
} from '../motion/presence';
import { type PaneSpawnEntry, PaneTabBar, type PaneTabItem } from '../tabs/PaneTabBar';

/** Maximum number of opened tabs kept mounted in memory per `<PaneContainer />` LRU cache. */
export const PANE_KEEP_ALIVE_MAX = 4 as const;

/** Structural role of a {@link PaneContainer} slot in the workspace. */
export type PaneSlotRole = 'primary' | 'auxiliary' | 'bottom' | 'detached';

/** Asymmetric slot policy governing tab-bar visibility, empty-state lifecycle, splitting, and detaching. */
export interface PaneSlotPolicy {
  readonly role: PaneSlotRole;
  readonly hideTabBarWhenSingle: boolean;
  readonly collapseWhenEmpty: boolean;
  readonly canSplit: boolean;
  readonly canDetach: boolean;
}

export const PRIMARY_PANE_POLICY: PaneSlotPolicy = {
  role: 'primary',
  hideTabBarWhenSingle: true,
  collapseWhenEmpty: false,
  canSplit: true,
  canDetach: true,
};

export const AUXILIARY_PANE_POLICY: PaneSlotPolicy = {
  role: 'auxiliary',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canSplit: true,
  canDetach: true,
};

export const BOTTOM_PANE_POLICY: PaneSlotPolicy = {
  role: 'bottom',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canSplit: false,
  canDetach: false,
};

export const DETACHED_PANE_POLICY: PaneSlotPolicy = {
  role: 'detached',
  hideTabBarWhenSingle: false,
  collapseWhenEmpty: true,
  canSplit: false,
  canDetach: false,
};

/** State of one tab inside a {@link PaneContainer}. */
export interface PaneTabState {
  readonly id: string;
  readonly kind: PaneKind;
  readonly title?: string;
  readonly closable?: boolean;
  /**
   * Never evicted from the LRU keep-alive cache once opened (it does not count toward `PANE_KEEP_ALIVE_MAX`), for a
   * view whose mounted state must survive any number of tab switches (e.g. Main's chat workspace).
   */
  readonly keepAlive?: boolean;
  /** Optional per-tab serialized metadata (e.g. `{ threadId }`, `{ url }`, `{ ptyId }`). */
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** Backwards-compatible alias for {@link PaneTabState}. */
export type RightPaneTabState = PaneTabState;

/** State of a single pane container managed by a workspace host. */
export interface PaneColumnState {
  readonly id: string;
  readonly activeTabId: string | null;
  readonly tabs: readonly PaneTabState[];
  readonly flexGrow?: number;
}

/** Backwards-compatible alias for {@link PaneColumnState}. */
export type RightPaneColumnState = PaneColumnState;

/** Props for {@link PaneContainer}. */
export interface PaneContainerProps {
  readonly pane: PaneColumnState;
  readonly registry: PaneRegistry;
  /** Asymmetric slot policy; defaults to `AUXILIARY_PANE_POLICY` modulated by `canSplitRight`. */
  readonly policy?: PaneSlotPolicy;
  readonly canSplitRight?: boolean;
  readonly flexGrow?: number;
  readonly contentInert?: boolean;
  /** Whole pane parked/hidden (e.g. a collapsed split host): hides content and passes `hidden()` to views. */
  readonly hidden?: boolean;
  readonly overlay?: boolean;
  readonly expanded?: boolean;
  readonly fused?: boolean;
  readonly focused?: boolean;
  readonly seamEdge?: 'left';
  readonly dataSplitHeader?: boolean;
  readonly ariaLabel?: string;
  readonly paneClass?: string;
  readonly hideSingleTabKind?: PaneKind;
  readonly hideTabBar?: boolean;
  readonly addLabel?: string;
  readonly splitRightLabel?: string;
  readonly closeTabLabel?: string;
  readonly moreLabel?: string;
  readonly closePaneLabel?: string;
  readonly detachTabLabel?: string;
  readonly detachPaneLabel?: string;
  readonly reattachLabel?: string;
  readonly emptyFallback?: JSX.Element;
  readonly resolveSpawnEntries?: (
    pane: PaneColumnState,
    activeTab: PaneTabState | undefined,
    defaults: readonly PaneSpawnEntry[],
  ) => readonly PaneSpawnEntry[];
  readonly leading?: (pane: PaneColumnState, activeTab: PaneTabState | undefined) => JSX.Element;
  readonly trailing?: (pane: PaneColumnState, activeTab: PaneTabState | undefined) => JSX.Element;
  readonly onSelectTab: (paneId: string, tabId: string) => void;
  readonly onCloseTab: (paneId: string, tabId: string) => void;
  readonly onClosePane?: (paneId: string) => void;
  readonly onSpawnTab: (paneId: string, kind: PaneKind) => void;
  readonly onSplitRight?: (paneId: string) => void;
  readonly onDetachTab?: (paneId: string, tabId: string) => void;
  readonly onDetachPane?: (paneId: string) => void;
  readonly onReattachWindow?: () => void;
  readonly onFocusPane?: (paneId: string) => void;
  readonly onTabPointerDown?: (paneId: string, tabId: string, event: PointerEvent) => void;
}

/**
 * @primitive PaneContainer
 * @invariants
 * - Unified native Solid 2.0 pane container hosting `<PaneTabBar />` and registry-resolved views inside `<ErrorBoundaryCard />`
 *   across all four workspace roles (`primary`, `auxiliary`, `bottom`, `detached`) governed by `PaneSlotPolicy`.
 * - Zero `features/*` imports; passes `pointer-events-none` during splitter drag so native WebView2 overlays do not capture pointers.
 * - `primary`: `hideTabBarWhenSingle: true` hides the 36px `<PaneTabBar />` when only 1 `'chat'` tab is open and reveals it when a 2nd or non-chat tab opens; `collapseWhenEmpty: false` keeps the primary column mounted even if emptied; horizontal `Split right` only.
 * - `bottom`: dedicated bottom utility tray (`canSplit: false`, `canDetach: false`, `collapseWhenEmpty: true`), renders active view's `headerActions` in `<PaneTabBar />` trailing slot and optional `floatingAccessory` above the top-right edge.
 * - `auxiliary`: strictly 1D horizontal column enforcing `MAX_RIGHT_PANES = 2` via `policy.canSplit` / `canSplitRight`, animates split column flex-basis with `flexPresence`, and publishes `concentric-panel` on framed cards.
 * - `detached`: `canSplit: false`, `canDetach: false`, `collapseWhenEmpty: true`, exposes explicit Re-attach action in `<PaneTabBar />`, and supports `Ctrl+W` active tab dismissal.
 * - Gates heavy initial pane-body mounting behind post-slide settlement (`ura:layoutmotionend` + 1 rAF via `createDeferredAfterLayoutMotion`), cancelling pending hydration if closed mid-slide.
 * - Maintains an LRU keep-alive cache (`PANE_KEEP_ALIVE_MAX = 4`) of opened tabs, hiding inactive tabs (`hidden` + `visibility: hidden`) and passing `hidden()` so views suspend background work without unmounting; the `hidden` prop parks the whole pane (failed/closed split host) the same way so native WebView2 views never clip or stay visible.
 * - Column classes come from one reactive `class` string (no `classList`), preserving `ura-right-pane-col` flex sizing on auxiliary columns across position changes.
 * @consumers `<RightSplitHost />`, `<BottomDrawerHost />`, `<WorkspaceShell />` primary slot, detached pane window shell, `AppShell.tsx`
 */
export function PaneContainer(props: PaneContainerProps): JSX.Element {
  const deferred = createDeferredAfterLayoutMotion();

  const policy = createMemo<PaneSlotPolicy>(() => {
    if (props.policy) return props.policy;
    return {
      ...AUXILIARY_PANE_POLICY,
      canSplit: props.canSplitRight !== false,
    };
  });

  const activeTab = createMemo(() => {
    const tabs = props.pane.tabs;
    if (tabs.length === 0) return undefined;
    return tabs.find((tab) => tab.id === props.pane.activeTabId) ?? tabs[0];
  });

  const activeRegistration = createMemo(() => {
    const current = activeTab();
    return current ? props.registry.get(current.kind) : undefined;
  });

  const shouldRenderContainer = (): boolean =>
    !policy().collapseWhenEmpty || props.pane.tabs.length > 0;

  const isHydrationReady = (): boolean => {
    const role = policy().role;
    if (role === 'primary' || role === 'detached') return true;
    const reg = activeRegistration();
    if (reg?.heavy === false) return true;
    return deferred.ready();
  };

  const [aliveTabIds, setAliveTabIds] = createSignal<readonly string[]>([]);
  createEffect(
    () => ({
      ready: isHydrationReady(),
      validIds: new Set(props.pane.tabs.map((tab) => tab.id)),
      pinnedIds: new Set(props.pane.tabs.filter((tab) => tab.keepAlive).map((tab) => tab.id)),
      current: activeTab(),
    }),
    ({ ready, validIds, pinnedIds, current }) => {
      setAliveTabIds((prev) => {
        const pruned = prev.filter((id) => validIds.has(id));
        if (!ready || !current) return pruned;
        const withoutCurrent = pruned.filter((id) => id !== current.id);
        const next = [...withoutCurrent, current.id];
        // Evict the least recently used tabs that are not `keepAlive` until the evictable ones fit the cap.
        let evictable = next.filter((id) => !pinnedIds.has(id)).length;
        if (evictable <= PANE_KEEP_ALIVE_MAX) return next;
        return next.filter((id) => {
          if (pinnedIds.has(id) || evictable <= PANE_KEEP_ALIVE_MAX) return true;
          evictable -= 1;
          return false;
        });
      });
    },
  );

  // Detached windows support Ctrl+W to close the active tab.
  createEffect(
    () => ({ isDetached: policy().role === 'detached', tabId: activeTab()?.id ?? null }),
    ({ isDetached, tabId }) => {
      if (!isDetached || !tabId || typeof document === 'undefined') return;
      const handleKeyDown = (event: KeyboardEvent): void => {
        if (isIMECompositionEvent(event)) return;
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'w'
        ) {
          event.preventDefault();
          props.onCloseTab(props.pane.id, tabId);
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    },
  );

  const tabItems = createMemo<readonly PaneTabItem[]>(() =>
    props.pane.tabs.map((tab) => {
      const reg = props.registry.get(tab.kind);
      return {
        id: tab.id,
        kind: tab.kind,
        label: tab.title ?? reg?.label ?? tab.kind,
        icon: reg?.icon,
        closable: tab.closable,
        onPreload: reg?.onPreload,
      };
    }),
  );

  const spawnEntries = createMemo<readonly PaneSpawnEntry[]>(() => {
    const openKinds = new Set(props.pane.tabs.map((tab) => tab.kind));
    const defaults: readonly PaneSpawnEntry[] = props.registry.list().map((entry) => ({
      kind: entry.kind,
      label: entry.label,
      icon: entry.icon,
      disabled: !entry.allowMultiple && openKinds.has(entry.kind),
      onPreload: entry.onPreload,
    }));
    return props.resolveSpawnEntries
      ? props.resolveSpawnEntries(props.pane, activeTab(), defaults)
      : defaults;
  });

  const isPrimarySingleChat = (): boolean => {
    const p = policy();
    if (!p.hideTabBarWhenSingle || props.pane.tabs.length !== 1) return false;
    const only = activeTab();
    if (!only) return false;
    return p.role === 'primary' ? only.kind === 'chat' : only.kind === props.hideSingleTabKind;
  };

  const isHiddenSingleTab = (): boolean => {
    const current = activeTab();
    return Boolean(
      props.hideSingleTabKind !== undefined &&
        props.pane.tabs.length === 1 &&
        current?.kind === props.hideSingleTabKind,
    );
  };

  const showTabBar = (): boolean => {
    if (props.hideTabBar) return false;
    if (isPrimarySingleChat()) return false;
    return true;
  };

  const effectiveCanSplitRight = (): boolean => policy().canSplit && props.canSplitRight !== false;

  const effectiveCanDetach = (): boolean => policy().canDetach;

  const leadingSlot = (): JSX.Element | undefined => props.leading?.(props.pane, activeTab());

  const trailingSlot = (): JSX.Element | undefined => {
    const callerTrailing = props.trailing?.(props.pane, activeTab());
    const currentTab = activeTab();
    const Actions = activeRegistration()?.headerActions;
    if (!Actions || !currentTab) return callerTrailing;
    return (
      <>
        <Actions
          paneId={props.pane.id}
          tabId={currentTab.id}
          kind={currentTab.kind}
          meta={currentTab.meta}
          onClose={() => props.onCloseTab(props.pane.id, currentTab.id)}
        />
        {callerTrailing}
      </>
    );
  };

  const columnClass = (): string => {
    const role = policy().role;
    const overlay = Boolean(props.overlay);
    const fused = Boolean(props.fused);
    const classes = ['min-w-0 min-h-0 flex flex-col overflow-hidden'];
    if (role === 'primary' || role === 'detached') {
      classes.push('flex-1');
      if (props.paneClass) classes.push(props.paneClass);
    } else if (role === 'bottom') {
      classes.push('flex-1');
      if (props.paneClass) classes.push(props.paneClass);
    } else if (fused) {
      classes.push('bg-bg-canvas');
      if (props.seamEdge === 'left') classes.push('ura-divider-l');
    } else {
      classes.push(props.paneClass ?? 'bg-bg-canvas ura-divider-l');
      // A card pane (host-supplied radius) publishes its corner for `rounded-concentric` children.
      if (props.paneClass) classes.push('concentric-panel');
    }
    if (overlay && !fused) classes.push('absolute inset-0 z-20');
    if (role === 'auxiliary' && !overlay) classes.push('ura-right-pane-col');
    if (props.focused) classes.push('ura-pane-focused');
    return classes.join(' ');
  };

  const presence = flexPresence({
    skip: (el) =>
      policy().role !== 'auxiliary' ||
      Boolean(props.overlay) ||
      liveSiblingCount(el, '[data-right-pane-id]') <=
        (el.hasAttribute('data-motion-ghost') ? 0 : 1),
    // Enter is a flex-grow spring below (a new second column grows from 0); exit still uses the
    // presence ghost to collapse the closing column in step with the host.
    skipEnter: () => true,
    spring: 'pane',
  });

  const [columnEl, setColumnEl] = createSignal<HTMLElement>();
  let previousColumnFlex: number | undefined;
  let columnGrowHandle: MotionHandle | undefined;
  const cancelColumnGrow = (): void => {
    const handle = columnGrowHandle;
    columnGrowHandle = undefined;
    handle?.stop();
  };
  onCleanup(cancelColumnGrow);

  createEffect(
    () => {
      if (policy().role !== 'auxiliary' || props.overlay) return undefined;
      return {
        el: columnEl(),
        target: props.flexGrow ?? props.pane.flexGrow ?? 1,
      };
    },
    (result) => {
      if (!result) {
        cancelColumnGrow();
        return;
      }
      const { el, target } = result;
      if (!el) {
        cancelColumnGrow();
        return;
      }
      const previous = previousColumnFlex;
      previousColumnFlex = target;
      const hasSibling = liveSiblingCount(el, '[data-right-pane-id]') > 1;
      if (previous === undefined && !hasSibling) {
        cancelColumnGrow();
        el.style.removeProperty('flex-grow');
        return;
      }
      if (previous !== undefined && Math.abs(previous - target) < 1e-4) return;
      if (
        !hasSibling ||
        el.closest('[data-resizing="true"]') ||
        el.closest(`[${LAYOUT_ENTERING_ATTR}]`)
      ) {
        cancelColumnGrow();
        el.style.removeProperty('flex-grow');
        return;
      }
      const from = previous ?? 0;
      cancelColumnGrow();
      let handle: MotionHandle | undefined;
      handle = motionAnimate(
        el,
        { flexGrow: [from, target] },
        {
          spring: 'pane',
          layout: true,
          settle: (node) => {
            if (columnGrowHandle === handle) columnGrowHandle = undefined;
            node.style.removeProperty('flex-grow');
          },
        },
      );
      columnGrowHandle = handle;
    },
  );

  const containerStyle = (): JSX.CSSProperties | undefined => {
    if (policy().role !== 'auxiliary' || props.overlay) return undefined;
    return { '--ura-pane-flex': String(props.flexGrow ?? props.pane.flexGrow ?? 1) };
  };

  return (
    <Show when={shouldRenderContainer()}>
      <aside
        ref={(el) => {
          setColumnEl(el);
          presence(el);
        }}
        data-pane-id={props.pane.id}
        data-pane-role={policy().role}
        data-pane-focused={props.focused ? 'true' : undefined}
        data-right-pane-id={policy().role === 'auxiliary' ? props.pane.id : undefined}
        data-split-tab={activeTab()?.kind}
        aria-label={props.ariaLabel ?? 'Split pane'}
        role={props.overlay ? 'dialog' : undefined}
        style={containerStyle()}
        onPointerDown={() => props.onFocusPane?.(props.pane.id)}
        // One reactive class string (no `classList`): when a pane changes position its seam edge changes, and a
        // rewritten `class` would wipe classes `classList` had added (e.g. `ura-right-pane-col`, its flex sizing).
        class={columnClass()}
      >
        <Show when={showTabBar()}>
          <PaneTabBar
            ariaLabel={props.ariaLabel ?? 'Split pane tabs'}
            tabs={tabItems()}
            activeTabId={activeTab()?.id ?? null}
            spawnEntries={spawnEntries()}
            canSplitRight={effectiveCanSplitRight()}
            canDetach={effectiveCanDetach()}
            isDetached={policy().role === 'detached'}
            addLabel={props.addLabel}
            splitRightLabel={props.splitRightLabel}
            closeTabLabel={props.closeTabLabel}
            moreLabel={props.moreLabel}
            closePaneLabel={props.closePaneLabel}
            detachTabLabel={props.detachTabLabel}
            detachPaneLabel={props.detachPaneLabel}
            reattachLabel={props.reattachLabel}
            dataSplitHeader={props.dataSplitHeader ?? Boolean(props.paneClass)}
            headerClass="bg-bg-subtle"
            tauriDragRegion={policy().role === 'detached'}
            hideSingleTab={isHiddenSingleTab()}
            hideDivider={isHiddenSingleTab() && !leadingSlot()}
            leadingContent={leadingSlot()}
            trailing={trailingSlot()}
            onSelectTab={(tabId) => props.onSelectTab(props.pane.id, tabId)}
            onCloseTab={(tabId) => props.onCloseTab(props.pane.id, tabId)}
            onClosePane={
              policy().collapseWhenEmpty && props.onClosePane
                ? () => props.onClosePane?.(props.pane.id)
                : undefined
            }
            onSpawn={(kind) => props.onSpawnTab(props.pane.id, kind)}
            onSplitRight={
              policy().role !== 'detached' && policy().role !== 'bottom' && props.onSplitRight
                ? () => props.onSplitRight?.(props.pane.id)
                : undefined
            }
            onDetachTab={
              effectiveCanDetach() && props.onDetachTab
                ? (tabId) => props.onDetachTab?.(props.pane.id, tabId)
                : undefined
            }
            onDetachPane={
              effectiveCanDetach() && props.onDetachPane
                ? () => props.onDetachPane?.(props.pane.id)
                : undefined
            }
            onReattachWindow={
              policy().role === 'detached' && props.onReattachWindow
                ? () => props.onReattachWindow?.()
                : undefined
            }
            onTabPointerDown={
              props.onTabPointerDown
                ? (tabId, event) => props.onTabPointerDown?.(props.pane.id, tabId, event)
                : undefined
            }
          />
        </Show>

        <div
          data-pane-body-shell="true"
          style={{ contain: 'layout paint style' }}
          class={cn(
            'flex-1 min-h-0 flex flex-col',
            isHiddenSingleTab() || policy().role === 'primary' || policy().role === 'bottom'
              ? 'overflow-hidden'
              : 'overflow-y-auto scrollbar-ura',
            props.contentInert === true && 'pointer-events-none',
          )}
        >
          <Show
            when={props.pane.tabs.length > 0}
            fallback={
              props.emptyFallback ?? <div class="p-4 text-caption text-fg-muted">No active tab</div>
            }
          >
            <Show when={isHydrationReady()}>
              <div
                ref={(el) => {
                  if (deferred.wasDeferred()) {
                    motionAnimate(el, { opacity: [0, 1] }, { duration: 0.15 });
                  }
                }}
                class="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                <For each={aliveTabIds()}>
                  {(aliveId) => {
                    const tab = () => props.pane.tabs.find((item) => item.id === aliveId);
                    const reg = () => {
                      const item = tab();
                      return item ? props.registry.get(item.kind) : undefined;
                    };
                    const isHidden = () => Boolean(props.hidden) || activeTab()?.id !== aliveId;
                    return (
                      <Show when={tab()}>
                        {(resolvedTab) => (
                          <div
                            data-pane-keepalive-tab={aliveId}
                            data-pane-tab-hidden={isHidden() ? 'true' : 'false'}
                            class={cn(
                              'flex-1 min-h-0 flex flex-col overflow-hidden',
                              isHidden() && 'hidden',
                            )}
                            style={
                              isHidden()
                                ? { visibility: 'hidden', 'pointer-events': 'none' }
                                : undefined
                            }
                          >
                            <Show
                              when={reg()}
                              keyed
                              fallback={
                                <div
                                  data-unknown-pane-kind={resolvedTab().kind}
                                  class="p-4 text-caption text-fg-muted"
                                >
                                  Unregistered pane: {resolvedTab().kind}
                                </div>
                              }
                            >
                              {(resolvedReg) => {
                                const ViewComponent = resolvedReg.component;
                                return (
                                  <ErrorBoundaryCard title={`${resolvedReg.label} crashed`}>
                                    <ViewComponent
                                      paneId={props.pane.id}
                                      tabId={resolvedTab().id}
                                      kind={resolvedTab().kind}
                                      meta={resolvedTab().meta}
                                      hidden={isHidden}
                                      onClose={() => props.onCloseTab(props.pane.id, aliveId)}
                                    />
                                  </ErrorBoundaryCard>
                                );
                              }}
                            </Show>
                          </div>
                        )}
                      </Show>
                    );
                  }}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </aside>
    </Show>
  );
}
