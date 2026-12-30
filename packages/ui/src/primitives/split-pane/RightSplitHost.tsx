import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import type { PaneKind, PaneRegistry } from '../../registries/paneRegistry';
import { type MotionHandle, motionAnimate } from '../motion/animate';
import { flexPresence, LAYOUT_ENTERING_ATTR, LAYOUT_GROWER_ATTR } from '../motion/presence';
import type { PaneSpawnEntry } from '../tabs/PaneTabBar';
import {
  type PaneColumnState,
  PaneContainer,
  type PaneTabActions,
  type RightPaneColumnState,
  type RightPaneTabState,
} from './PaneContainer';
import { AUXILIARY_PANE_POLICY } from './pane-slot-policy';
import { Splitter } from './Splitter';

/**
 * Maximum concurrent right split columns (`1 Main Chat + up to 2 Right Panes = 3 Total Panes max`).
 */
export const MAX_RIGHT_PANES = 2 as const;

/** Custom splitter configuration for the primary split divider between Main Chat and the first right pane. */
export interface PrimarySplitDividerConfig {
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly shiftStep?: number;
  readonly onChange: (next: number, commit: boolean) => void;
  readonly onReset: () => void;
  readonly resolvePointerValue?: (clientX: number, clientY: number) => number;
}

/** Props for {@link RightSplitHost}. */
export interface RightSplitHostProps {
  readonly panes: readonly PaneColumnState[];
  readonly registry: PaneRegistry;
  /** Panes folded away while another stays open; they keep their slot and mounted views. */
  readonly foldedPaneIds?: ReadonlySet<string>;
  readonly tabActions?: PaneTabActions;
  readonly activePaneId?: string | null;
  readonly contentInert?: boolean;
  readonly overlay?: boolean;
  readonly expanded?: boolean;
  readonly containerFlexGrow?: number;
  readonly paneAriaLabel?: string;
  /**
   * Frame class for the split. Its presence marks a framed split (`data-split-header` on each pane's tab bar):
   * applied per column (separate rounded cards) or, with `fused`, once on the shared group frame.
   */
  readonly paneClass?: string;
  /** With `paneClass`: fuse split columns inside one shared group frame instead of separate cards. Ignored without it. */
  readonly fused?: boolean;
  readonly hideSingleTabKind?: PaneKind;
  readonly primarySplitter?: PrimarySplitDividerConfig;
  readonly resizeLabel?: string;
  readonly addLabel?: string;
  readonly closeTabLabel?: string;
  readonly detachTabLabel?: string;
  readonly detachPaneLabel?: string;
  readonly resolveSpawnEntries?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    defaults: readonly PaneSpawnEntry[],
  ) => readonly PaneSpawnEntry[];
  readonly renderPaneLeading?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    index: number,
    total: number,
  ) => JSX.Element;
  readonly renderPaneTrailing?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    index: number,
    total: number,
  ) => JSX.Element;
  readonly onSelectTab: (paneId: string, tabId: string) => void;
  readonly onCloseTab: (paneId: string, tabId: string) => void;
  readonly onSpawnTab: (paneId: string, kind: PaneKind) => void;
  readonly onDetachTab?: (paneId: string, tabId: string) => void;
  readonly onDetachPane?: (paneId: string) => void;
  readonly onFocusPane?: (paneId: string) => void;
  readonly onTabPointerDown?: (paneId: string, tabId: string, event: PointerEvent) => void;
  readonly onResizePane?: (paneId: string, flexGrow: number, commit: boolean) => void;
  readonly onResetPaneSize?: (paneId: string) => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  /**
   * True while the host slides in/out over its left neighbour. Keep edge content that the host covers when
   * open (e.g. a context panel) mounted while this is true; size it with `max(0, W - var(--ura-right-pane-reveal))`.
   */
  readonly onRevealActiveChange?: (active: boolean) => void;
}

/** Live width of the docked right split host while it slides in/out (`<length>`, non-inherited, 0 at rest). */
export const RIGHT_PANE_REVEAL_VAR = '--ura-right-pane-reveal';

/**
 * @primitive RightSplitHost
 * @invariants
 * - Strictly 1D horizontal column layout enforcing the 3-pane workspace cap (`MAX_RIGHT_PANES = 2` concurrent
 *   horizontal right columns beside Main Chat = 3 columns max), governed proportionally by `columnWeights`.
 * - Automatically collapses any pane whose last tab closes (empty panes are never rendered).
 * - Pane slots are keyed by pane id: closing a pane removes that pane's own slot (and plays its exit
 *   there); surviving panes keep their DOM and mounted views.
 * - The host stays mounted (hidden at rest) when `visiblePanes()` drops to `0`, preserving each
 *   `<PaneContainer />`'s keep-alive views across collapse/reopen while passing `hidden` so native
 *   WebView2 views park instead of clipping or staying visible.
 * - While collapsed, closing, parked, or mid-enter (`!isOpen() || restCollapsed() || enterAnimating()`)
 *   `containerStyle()` returns `{ 'flex-grow': 0 }`: Solid never re-applies a non-zero `flex-grow` (such as
 *   `containerFlexGrow` or `expanded`'s `1`) on top of `flexPresence`'s `flex: 0 0 ...` slide/park, so the
 *   exit never freezes at a share width and the hidden host never claims row space. `displayExpanded()`
 *   stays frozen while closing so `<Splitter>` and `pl-2` do not pop in mid-exit.
 * - Docked open/close slides the host in from / out to the right edge (`edge: 'end'`, content pinned to the
 *   moving edge) above its left neighbour (`LAYOUT_GROWER_ATTR` marks the host while visible): `flex-basis`
 *   animates on the host, a paired non-inherited `--ura-right-pane-reveal` animation drives the growing
 *   canvas sibling, and only the mounted `.ura-inspector-reveal` receives the same paired var
 *   (DESIGN_SYSTEM Rule 7), reporting `onRevealActiveChange`; overlay mode fades.
 * - Competing host `flexGrow` share-change springs are tracked and cancelled whenever closing, entering,
 *   expanding, switching to overlay, resizing, or disposing; `interruptEnter` stops an in-flight enter slide
 *   if `expanded` takes over.
 * - `foldedPaneIds` columns shrink away beside an open sibling but keep their slot, DOM and mounted views; a host
 *   whose panes are all folded or gone counts as closed.
 * - Framing has one source, `framing()` derived from `paneClass`: absent = `'none'` (unframed columns, gutter
 *   splitters); present = `'cards'`, a framed split (`data-split-header` on every pane's `<PaneTabBar />`) as separate
 *   per-column cards with `8px` `<Splitter gutter />` gaps (primary divider and between columns), or with `fused` =
 *   `'fused'`, one shared group frame with zero-width `<Splitter seam />` hairline seams. `fused` without `paneClass`
 *   is ignored.
 * - Docked and expanded, the host insets its left edge (`pl-2`) instead of overlapping its neighbour's border.
 * - Zero `features/*` imports; all views resolve via `PaneRegistry` / `RightPaneRegistry`.
 * @consumers `<WorkspaceShell />`, `AppShell.tsx`, `RightPaneRegistry` views (`Browser`, `Git`, `Parallel`, `Terminal`, `Side Chat`, `File Explorer`, `Context Inspector`)
 */
export function RightSplitHost(props: RightSplitHostProps): JSX.Element {
  const isFolded = (paneId: string): boolean => props.foldedPaneIds?.has(paneId) ?? false;
  const slotPanes = createMemo(() => {
    const filled = props.panes.filter((pane) => pane.tabs.length > 0).slice(0, MAX_RIGHT_PANES);
    return props.overlay ? filled.filter((pane) => !isFolded(pane.id)).slice(0, 1) : filled;
  });
  const visiblePanes = createMemo(() => slotPanes().filter((pane) => !isFolded(pane.id)));
  // Retain the last non-empty panes while collapsed so keep-alive PaneContainers stay mounted (hidden).
  const [retainedPanes, setRetainedPanes] = createSignal<readonly PaneColumnState[]>([]);
  createEffect(
    () => (visiblePanes().length > 0 ? slotPanes() : undefined),
    (panes) => {
      if (panes) setRetainedPanes(panes);
    },
  );
  // Retain the last open expanded flag while closing so `<Splitter>`, `pl-2`, and the expand icon stay
  // frozen through the exit slide instead of popping back in mid-flight.
  const [retainedExpanded, setRetainedExpanded] = createSignal(false);
  createEffect(
    () => (visiblePanes().length > 0 ? Boolean(props.expanded) : undefined),
    (exp) => {
      if (exp !== undefined) setRetainedExpanded(exp);
    },
  );
  const displayPanes = (): readonly PaneColumnState[] =>
    visiblePanes().length > 0 ? slotPanes() : retainedPanes();
  // Stable string keys: `<For>` over ids keeps slot identity even when pane objects are recreated (e.g. resize).
  const visiblePaneIds = createMemo(() => displayPanes().map((pane) => pane.id));
  const isOpen = (): boolean => visiblePanes().length > 0;
  const displayExpanded = (): boolean => (isOpen() ? Boolean(props.expanded) : retainedExpanded());

  // Single source for framing: the split-header marker and fused framing both derive from `paneClass`,
  // so they cannot drift (fused is only a sub-mode of a framed split).
  const framing = (): 'none' | 'cards' | 'fused' =>
    !props.paneClass ? 'none' : props.fused ? 'fused' : 'cards';
  const fused = (): boolean => framing() === 'fused';
  let groupRef: HTMLDivElement | undefined;
  const [dragging, setDragging] = createSignal(false);
  const handleDragStateChange = (next: boolean): void => {
    setDragging(next);
    props.onDragStateChange?.(next);
  };

  const splitFlexAtPointer = (clientX: number, fallback: number): number => {
    const rect = groupRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return fallback;
    const pos = (clientX - rect.left) / rect.width;
    return Math.min(1.7, Math.max(0.3, (1 - pos) * 2));
  };

  const normalizedFlexGrow = (paneId: string): number => {
    const panes = visiblePanes();
    if (panes.length <= 1) return 1;
    const weights = panes.map((col) => Math.max(0.2, col.flexGrow ?? 1));
    const total = weights.reduce((acc, w) => acc + w, 0);
    const weight = weights[panes.findIndex((pane) => pane.id === paneId)] ?? 1;
    return total > 0 ? (weight / total) * panes.length : 1;
  };

  const [restCollapsed, setRestCollapsed] = createSignal(false);
  const [enterAnimating, setEnterAnimating] = createSignal(false);
  const openFlexGrow = (): number | undefined => {
    if (props.overlay) return undefined;
    if (props.expanded) return 1;
    return props.containerFlexGrow;
  };
  const containerStyle = (): JSX.CSSProperties | undefined => {
    // Closing, parked, or mid-enter: agree with `flexPresence`'s `flex: 0 0 ...` slide/park. Re-applying
    // a non-zero `flex-grow` here (e.g. when `expanded` clears on flush 2 or a share updates mid-slide)
    // overrides the shorthand's grow component and freezes the pane at a share width mid-exit.
    if (!isOpen() || restCollapsed() || enterAnimating()) return { 'flex-grow': 0 };
    const grow = openFlexGrow();
    return grow === undefined ? undefined : { 'flex-grow': grow };
  };

  let revealActive = false;
  const handleRestChange = (resting: boolean): void => {
    setRestCollapsed(resting);
  };
  const hostPresence = flexPresence({
    active: () => visiblePanes().length > 0,
    fade: () => Boolean(props.overlay),
    edge: 'end',
    inlineGrow: openFlexGrow,
    spring: 'pane',
    onEnterChange: setEnterAnimating,
    interruptEnter: () => Boolean(props.expanded),
    reveal: {
      varName: RIGHT_PANE_REVEAL_VAR,
      syncSelector: '.ura-inspector-reveal',
      onActiveChange: (active) => {
        revealActive = active;
        const el = hostEl();
        if (el) {
          if (active && visiblePanes().length > 0) {
            markEntering(el);
          } else if (!active) {
            el.removeAttribute(LAYOUT_ENTERING_ATTR);
          }
        }
        props.onRevealActiveChange?.(active);
      },
    },
    onRestChange: handleRestChange,
  });
  // A freshly mounted or reopened host is "entering" until its slide settles (or the next frame when
  // nothing slides): the second-pane springs in PaneContainer and WorkspaceShell stand down meanwhile.
  const markEntering = (el: HTMLElement): void => {
    el.setAttribute(LAYOUT_ENTERING_ATTR, 'true');
    const clear = (): void => {
      if (!revealActive) el.removeAttribute(LAYOUT_ENTERING_ATTR);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(clear);
    else queueMicrotask(clear);
  };
  const [hostEl, setHostEl] = createSignal<HTMLElement>();
  let previousHostGrow: number | undefined;
  let previousHostCount = 0;
  let hostGrowHandle: MotionHandle | undefined;
  const cancelHostGrow = (): boolean => {
    const handle = hostGrowHandle;
    hostGrowHandle = undefined;
    if (!handle) return false;
    handle.stop();
    return true;
  };
  onCleanup(() => {
    cancelHostGrow();
  });

  // Adding/removing the second split column changes the right group's share: spring it in step with
  // the canvas (WorkspaceShell) and the column springs so nothing snaps. First open / last close are
  // the host presence's slide instead.
  createEffect(
    () => {
      const count = visiblePanes().length;
      if (props.overlay || props.expanded || props.containerFlexGrow === undefined) {
        return { el: undefined, grow: undefined, count };
      }
      return { el: hostEl(), grow: Number(props.containerFlexGrow), count };
    },
    ({ el, grow, count }) => {
      if (!el || grow === undefined) {
        if (cancelHostGrow()) {
          // `stop()` commits the mid-flight computed `flex-grow` inline; remove it so expanded /
          // overlay / unowned layouts never inherit a stale spring share.
          hostEl()?.style.removeProperty('flex-grow');
        }
        // Expanded/overlay (or no share): drop the stale spring baseline so un-expanding after a pane
        // count change never fires a `flexGrow` spring on top of the shell's split-focus push.
        previousHostGrow = undefined;
        if (count === 0) previousHostCount = 0;
        return;
      }
      const prevCount = previousHostCount;
      const prevGrow = previousHostGrow;
      previousHostCount = count;
      previousHostGrow = grow;
      if (count === 0 || prevCount === 0 || prevGrow === undefined) {
        if (cancelHostGrow()) el.style.flexGrow = String(grow);
        return;
      }
      if (Math.abs(prevGrow - grow) < 1e-4) return;
      if (el.hasAttribute(LAYOUT_ENTERING_ATTR)) {
        if (cancelHostGrow()) el.style.flexGrow = String(grow);
        return;
      }
      if (el.closest('[data-resizing="true"]')) {
        cancelHostGrow();
        el.style.flexGrow = String(grow);
        return;
      }
      cancelHostGrow();
      let handle: MotionHandle | undefined;
      handle = motionAnimate(
        el,
        { flexGrow: [prevGrow, grow] },
        {
          spring: 'pane',
          layout: true,
          settle: (node) => {
            if (hostGrowHandle === handle) hostGrowHandle = undefined;
            node.style.flexGrow = String(grow);
          },
        },
      );
      hostGrowHandle = handle;
    },
  );

  return (
    <Show when={displayPanes().length > 0}>
      <div
        ref={(el) => {
          markEntering(el);
          setHostEl(el);
          hostPresence(el);
        }}
        data-right-split-host={isOpen() || !restCollapsed() ? 'true' : undefined}
        {...{ [LAYOUT_GROWER_ATTR]: isOpen() || !restCollapsed() ? 'true' : undefined }}
        data-pane-count={isOpen() ? visiblePanes().length : 0}
        data-resizing={dragging() ? 'true' : undefined}
        aria-hidden={!isOpen() ? 'true' : undefined}
        inert={restCollapsed()}
        style={containerStyle()}
        class={cn(
          'min-w-0 min-h-0 flex',
          !props.overlay && 'flex-1 basis-0 overflow-hidden',
          !props.overlay && displayExpanded() && (isOpen() || !restCollapsed()) && 'pl-2',
          !isOpen() && !restCollapsed() && 'pointer-events-none',
        )}
      >
        <Show when={!props.overlay && !displayExpanded() && props.primarySplitter}>
          {(cfg) => (
            <Splitter
              gutter={!fused()}
              seam={fused()}
              orientation="vertical"
              ariaLabel={cfg().ariaLabel}
              value={cfg().value}
              min={cfg().min}
              max={cfg().max}
              step={cfg().step}
              shiftStep={cfg().shiftStep}
              onChange={cfg().onChange}
              onReset={cfg().onReset}
              onDragStateChange={handleDragStateChange}
              resolvePointerValue={cfg().resolvePointerValue}
            />
          )}
        </Show>
        <div
          ref={groupRef}
          data-right-pane-group="true"
          data-resizing={dragging() ? 'true' : undefined}
          class={cn(
            'flex-1 min-w-0 min-h-0 flex flex-row overflow-hidden',
            fused() && props.paneClass,
            Boolean(props.overlay) && 'absolute inset-0 z-20',
          )}
        >
          <For each={visiblePaneIds()}>
            {(paneId, indexAccessor) => {
              // Each slot belongs to one pane id for its lifetime, so closing a pane removes (and animates out)
              // that pane's own slot instead of shifting later panes' content into earlier slots.
              let lastPane = displayPanes().find(
                (col) => col.id === paneId,
              ) as RightPaneColumnState;
              const pane = createMemo(() => {
                const found = displayPanes().find((col) => col.id === paneId);
                if (found) lastPane = found;
                return lastPane;
              });
              const index = (): number => indexAccessor();
              const isPrimary = () => index() === 0;
              const seamEdge = () => (fused() && index() > 0 ? 'left' : undefined);
              return (
                <>
                  <Show when={!props.overlay && index() > 0 && visiblePanes().length > 1}>
                    <Splitter
                      gutter={!fused()}
                      seam={fused()}
                      orientation="vertical"
                      ariaLabel={props.resizeLabel ?? 'Resize split pane'}
                      value={pane().flexGrow ?? 1}
                      min={0.3}
                      max={1.7}
                      step={0.05}
                      shiftStep={0.15}
                      onChange={(next, commit) => props.onResizePane?.(pane().id, next, commit)}
                      onReset={() => props.onResetPaneSize?.(pane().id)}
                      onDragStateChange={handleDragStateChange}
                      resolvePointerValue={(cx) => splitFlexAtPointer(cx, pane().flexGrow ?? 1)}
                    />
                  </Show>
                  <PaneContainer
                    pane={pane()}
                    registry={props.registry}
                    policy={{
                      ...AUXILIARY_PANE_POLICY,
                      canDetach: Boolean(props.onDetachTab || props.onDetachPane),
                    }}
                    tabActions={props.tabActions}
                    folded={isFolded(pane().id)}
                    flexGrow={normalizedFlexGrow(pane().id)}
                    focused={props.activePaneId === pane().id}
                    contentInert={props.contentInert}
                    hidden={restCollapsed()}
                    overlay={props.overlay}
                    expanded={isPrimary() ? displayExpanded() : false}
                    fused={fused()}
                    seamEdge={seamEdge()}
                    dataSplitHeader={framing() !== 'none'}
                    ariaLabel={props.paneAriaLabel}
                    paneClass={props.paneClass}
                    hideSingleTabKind={isPrimary() ? props.hideSingleTabKind : undefined}
                    addLabel={props.addLabel}
                    closeTabLabel={props.closeTabLabel}
                    detachTabLabel={props.detachTabLabel}
                    detachPaneLabel={props.detachPaneLabel}
                    resolveSpawnEntries={props.resolveSpawnEntries}
                    leading={
                      props.renderPaneLeading
                        ? (col, tab) =>
                            props.renderPaneLeading?.(col, tab, index(), visiblePanes().length)
                        : undefined
                    }
                    trailing={
                      props.renderPaneTrailing
                        ? (col, tab) =>
                            props.renderPaneTrailing?.(col, tab, index(), visiblePanes().length)
                        : undefined
                    }
                    onSelectTab={props.onSelectTab}
                    onCloseTab={props.onCloseTab}
                    onSpawnTab={props.onSpawnTab}
                    onDetachTab={props.onDetachTab}
                    onDetachPane={props.onDetachPane}
                    onFocusPane={props.onFocusPane}
                    onTabPointerDown={props.onTabPointerDown}
                  />
                </>
              );
            }}
          </For>
        </div>
      </div>
    </Show>
  );
}
