import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import { cn } from '../../lib/cn';
import type { PaneKind, PaneRegistry } from '../../registries/paneRegistry';
import { motionAnimate } from '../motion/animate';
import { flexPresence, LAYOUT_ENTERING_ATTR } from '../motion/presence';
import type { PaneSpawnEntry } from '../tabs/PaneTabBar';
import {
  AUXILIARY_PANE_POLICY,
  type PaneColumnState,
  PaneContainer,
  type RightPaneColumnState,
  type RightPaneTabState,
} from './PaneContainer';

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
  readonly splitRightLabel?: string;
  readonly closeTabLabel?: string;
  readonly moreLabel?: string;
  readonly closePaneLabel?: string;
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
  readonly onClosePane?: (paneId: string) => void;
  readonly onSpawnTab: (paneId: string, kind: PaneKind) => void;
  readonly onSplitRight?: (fromPaneId: string) => void;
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
 * - While collapsed (closing or parked) `containerStyle()` keeps the last open `flex-grow` share instead of
 *   `containerFlexGrow`: Solid never re-applies the 1-pane `splitRatio` under a running exit or on top of the
 *   parked `flex: 0 0 0px`, so the exit slides out from the full open width and the hidden host never claims row
 *   space. The next open adopts the current share again.
 * - Docked open/close slides the host in from / out to the right edge (content pinned to that edge) above its
 *   left neighbour: `flex-basis` animates on the host, a paired non-inherited `--ura-right-pane-reveal`
 *   animation drives the growing canvas sibling, and only the mounted `.ura-inspector-reveal` receives the
 *   same paired var (DESIGN_SYSTEM Rule 7), reporting `onRevealActiveChange`; overlay mode fades.
 * - Disables `Split Right` on `<PaneTabBar />` once `MAX_RIGHT_PANES` columns are open.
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
  const visiblePanes = createMemo(() => {
    const active = props.panes.filter((pane) => pane.tabs.length > 0).slice(0, MAX_RIGHT_PANES);
    return props.overlay ? active.slice(0, 1) : active;
  });
  // Retain the last non-empty panes while collapsed so keep-alive PaneContainers stay mounted (hidden).
  const [retainedPanes, setRetainedPanes] = createSignal<readonly PaneColumnState[]>([]);
  createEffect(
    () => visiblePanes(),
    (panes) => {
      if (panes.length > 0) setRetainedPanes(panes);
    },
  );
  // Retain the last open flex share alongside them: while collapsed (closing or parked) the host must not adopt
  // the 1-pane `splitRatio` AppShell passes for zero panes. Solid would otherwise re-apply it synchronously on
  // close and the exit would start from, and pin its content at, that crushed width. Released on the next open.
  const [retainedFlexGrow, setRetainedFlexGrow] = createSignal<number>();
  createEffect(
    () => (visiblePanes().length > 0 ? props.containerFlexGrow : undefined),
    (grow) => {
      if (grow !== undefined) setRetainedFlexGrow(grow);
    },
  );
  const displayPanes = (): readonly PaneColumnState[] =>
    visiblePanes().length > 0 ? visiblePanes() : retainedPanes();
  // Stable string keys: `<For>` over ids keeps slot identity even when pane objects are recreated (e.g. resize).
  const visiblePaneIds = createMemo(() => displayPanes().map((pane) => pane.id));
  const isOpen = (): boolean => visiblePanes().length > 0;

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

  const canSplitRight = (): boolean => !props.overlay && visiblePanes().length < MAX_RIGHT_PANES;

  const splitFlexAtPointer = (clientX: number, fallback: number): number => {
    const rect = groupRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return fallback;
    const pos = (clientX - rect.left) / rect.width;
    return Math.min(1.7, Math.max(0.3, (1 - pos) * 2));
  };

  const normalizedFlexGrow = (index: number): number => {
    const panes = visiblePanes();
    if (panes.length <= 1) return 1;
    const weights = panes.map((col) => Math.max(0.2, col.flexGrow ?? 1));
    const total = weights.reduce((acc, w) => acc + w, 0);
    const weight = weights[index] ?? 1;
    return total > 0 ? (weight / total) * panes.length : 1;
  };

  const [restCollapsed, setRestCollapsed] = createSignal(false);
  const containerStyle = (): JSX.CSSProperties | undefined => {
    // Parked: agree with `flexPresence`'s imperative `flex: 0 0 0px` park. Re-applying the retained
    // (or expanded) grow here would override the shorthand's grow component, resurrecting the host
    // box at share width for a frame after settle (closing-pane flash + canvas snap).
    if (restCollapsed()) return { 'flex-grow': 0 };
    if (props.overlay) return undefined;
    if (props.expanded) return { 'flex-grow': 1 };
    const grow = isOpen() ? props.containerFlexGrow : retainedFlexGrow();
    return grow === undefined ? undefined : { 'flex-grow': grow };
  };

  let revealActive = false;
  const handleRestChange = (resting: boolean): void => {
    setRestCollapsed(resting);
  };
  const hostPresence = flexPresence({
    active: () => visiblePanes().length > 0,
    fade: () => Boolean(props.overlay),
    inlineGrow: () => {
      const grow = containerStyle()?.['flex-grow'];
      return grow === undefined ? undefined : Number(grow);
    },
    spring: 'pane',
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
      if (count === 0 || prevCount === 0 || prevGrow === undefined) return;
      if (Math.abs(prevGrow - grow) < 1e-4) return;
      if (el.hasAttribute(LAYOUT_ENTERING_ATTR)) return;
      if (el.closest('[data-resizing="true"]')) {
        el.style.flexGrow = String(grow);
        return;
      }
      motionAnimate(
        el,
        { flexGrow: [prevGrow, grow] },
        {
          spring: 'pane',
          layout: true,
          settle: (node) => {
            node.style.flexGrow = String(grow);
          },
        },
      );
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
        data-pane-count={isOpen() ? visiblePanes().length : 0}
        data-resizing={dragging() ? 'true' : undefined}
        aria-hidden={!isOpen() ? 'true' : undefined}
        inert={restCollapsed()}
        style={containerStyle()}
        class={cn(
          'min-w-0 min-h-0 flex',
          !props.overlay && 'flex-1 basis-0 overflow-hidden',
          !props.overlay && props.expanded === true && (isOpen() || !restCollapsed()) && 'pl-2',
          !isOpen() && !restCollapsed() && 'pointer-events-none',
        )}
      >
        <Show when={!props.overlay && !props.expanded && props.primarySplitter}>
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
                  <Show when={!props.overlay && index() > 0}>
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
                      canSplit: canSplitRight(),
                      canDetach: Boolean(props.onDetachTab || props.onDetachPane),
                    }}
                    canSplitRight={canSplitRight()}
                    flexGrow={normalizedFlexGrow(index())}
                    focused={props.activePaneId === pane().id}
                    contentInert={props.contentInert}
                    hidden={restCollapsed()}
                    overlay={props.overlay}
                    expanded={isPrimary() ? props.expanded : false}
                    fused={fused()}
                    seamEdge={seamEdge()}
                    dataSplitHeader={framing() !== 'none'}
                    ariaLabel={props.paneAriaLabel}
                    paneClass={props.paneClass}
                    hideSingleTabKind={isPrimary() ? props.hideSingleTabKind : undefined}
                    addLabel={props.addLabel}
                    splitRightLabel={props.splitRightLabel}
                    closeTabLabel={props.closeTabLabel}
                    moreLabel={props.moreLabel}
                    closePaneLabel={props.closePaneLabel}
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
                    onClosePane={props.onClosePane}
                    onSpawnTab={props.onSpawnTab}
                    onSplitRight={props.onSplitRight}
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
