import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show, untrack } from 'solid-js';
import type { DrawerId, DrawerRegistry } from '../../registries/drawerRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import { X } from '../icon';
import { sizePresence } from '../motion/presence';
import { Splitter } from '../split-pane/Splitter';

export const SECONDARY_DRAWER_DEFAULT_WIDTH_PX = 264 as const;
export const SECONDARY_DRAWER_MIN_WIDTH_PX = 220 as const;
export const SECONDARY_DRAWER_MAX_WIDTH_PX = 420 as const;
const SECONDARY_DRAWER_DETAIL_DEFAULT_WIDTH_PX = 540 as const;
const SECONDARY_DRAWER_DETAIL_MIN_WIDTH_PX = 360 as const;
const SECONDARY_DRAWER_DETAIL_MAX_WIDTH_PX = 640 as const;

/** Props for {@link SecondaryDrawerHost}. */
export interface SecondaryDrawerHostProps {
  readonly open: boolean;
  readonly activeDrawerId: DrawerId | null;
  readonly registry: DrawerRegistry;
  readonly widthPx?: number;
  readonly resizable?: boolean;
  readonly closeLabel?: string;
  readonly closeTitle?: string;
  readonly closeIcon?: () => JSX.Element;
  /** Hide the built-in header close button when the shell renders a single gliding toggle button. */
  readonly hideCloseButton?: boolean;
  readonly resizeLabel?: string;
  readonly headerActions?: JSX.Element;
  /** Optional master-detail wing that extends smoothly beside the drawer list when `detailOpen` is true. */
  readonly detail?: () => JSX.Element;
  readonly detailOpen?: boolean;
  readonly detailWidthPx?: number;
  readonly detailAriaLabel?: string;
  readonly onClose: () => void;
  readonly onResizeWidth?: (widthPx: number, commit: boolean) => void;
  readonly onResetWidth?: () => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
}

function clampDrawerWidth(px: number | undefined): number {
  if (px === undefined || !Number.isFinite(px)) return SECONDARY_DRAWER_DEFAULT_WIDTH_PX;
  return Math.round(
    Math.min(SECONDARY_DRAWER_MAX_WIDTH_PX, Math.max(SECONDARY_DRAWER_MIN_WIDTH_PX, px)),
  );
}

function clampDetailWidth(px: number | undefined): number {
  if (px === undefined || !Number.isFinite(px)) return SECONDARY_DRAWER_DETAIL_DEFAULT_WIDTH_PX;
  return Math.round(
    Math.min(
      SECONDARY_DRAWER_DETAIL_MAX_WIDTH_PX,
      Math.max(SECONDARY_DRAWER_DETAIL_MIN_WIDTH_PX, px),
    ),
  );
}

/**
 * @primitive SecondaryDrawerHost
 * @invariants
 * - `264px` default secondary drawer host with optional `<Splitter seam />`.
 * - Lazily mounts on first open (`hasOpened`) and stays warm in keep-alive across close/reopen via
 *   `sizePresence({ axis: 'width', spring: 'pane', active })`, parking at `width: 0px`, `visibility: hidden`,
 *   `pointer-events: none`, `inert`, and `aria-hidden="true"` at rest (never `display: none`, zero `cloneNode(true)`),
 *   so reopening renders content immediately on frame 1 with zero blank delay.
 * - Optional extending detail wing (`detail` + `detailOpen`, `540px` default) mounts lazily beside the list
 *   with the same `sizePresence({ axis: 'width', edge: 'start', spring: 'pane' })` so master-detail drawers
 *   can expand without covering Main Chat in a modal or consuming a `RightSplitHost` slot.
 * - Publishes the live non-inherited `--ura-sidebar-reveal` width (`sizePresence` reveal) directly on the closest
 *   `[data-workspace-canvas="true"]` (its sole consumer, `<WorkspaceShell />`'s `mainStyle` `flex-basis`), where
 *   `<WorkspaceShell />` publishes the resting value, so the slide stays off descendants such as `<Timeline />`.
 * - Publishes `--ura-sidebar-width` on `[data-layout-left-pane="true"]` so nested `w-sidebar` consumers track pointer drags live.
 * - Resolves panel contents exclusively via `DrawerRegistry` wrapped in `<ErrorBoundaryCard />`, honoring `hideHeader` for custom-toolbar drawers.
 * @consumers `<WorkspaceShell />`, `DrawerRegistry` (`Threads`, `Parallel`, `Git`, `Extensions`, `Automation`, `Agents`, `Workflows`, `Checklist`, `Usage`, `Archive`, `Skills`)
 */
export function SecondaryDrawerHost(props: SecondaryDrawerHostProps): JSX.Element {
  const isOpen = (): boolean => props.open && props.activeDrawerId !== null;
  const isDetailOpen = (): boolean => isOpen() && props.detailOpen === true;
  const [hasOpened, setHasOpened] = createSignal(untrack(isOpen));
  const [detailHasOpened, setDetailHasOpened] = createSignal(untrack(isDetailOpen));
  const [retainedDrawerId, setRetainedDrawerId] = createSignal<DrawerId | null>(
    untrack(() => props.activeDrawerId),
  );
  const [restCollapsed, setRestCollapsed] = createSignal(untrack(() => !isOpen()));
  const [detailRestCollapsed, setDetailRestCollapsed] = createSignal(
    untrack(() => !isDetailOpen()),
  );

  createEffect(
    () => ({ open: isOpen(), detailOpen: isDetailOpen(), id: props.activeDrawerId }),
    ({ open, detailOpen, id }) => {
      if (open) setHasOpened(true);
      if (detailOpen) setDetailHasOpened(true);
      if (id !== null) setRetainedDrawerId(id);
    },
  );

  const displayDrawerId = (): DrawerId | null => props.activeDrawerId ?? retainedDrawerId();
  const activeEntry = createMemo(() => {
    const id = displayDrawerId();
    return id ? props.registry.get(id) : undefined;
  });
  const resolvedWidthPx = (): number => clampDrawerWidth(props.widthPx);
  const resolvedDetailWidthPx = (): number => clampDetailWidth(props.detailWidthPx);
  const presence = sizePresence({
    axis: 'width',
    edge: 'start',
    spring: 'pane',
    active: isOpen,
    reveal: {
      varName: '--ura-sidebar-reveal',
      target: (el) => el.closest<HTMLElement>('[data-workspace-canvas="true"]'),
    },
    onRestChange: setRestCollapsed,
  });
  const detailPresence = sizePresence({
    axis: 'width',
    edge: 'start',
    spring: 'pane',
    active: isDetailOpen,
    onRestChange: setDetailRestCollapsed,
  });

  return (
    <Show when={hasOpened() && displayDrawerId() !== null}>
      <div
        ref={presence}
        data-secondary-drawer-host={isOpen() || !restCollapsed() ? 'true' : undefined}
        data-layout-left-pane="true"
        data-drawer-id={displayDrawerId() ?? undefined}
        aria-hidden={!isOpen() ? 'true' : undefined}
        inert={restCollapsed()}
        style={{
          '--ura-secondary-drawer-width-px': String(resolvedWidthPx()),
          '--ura-sidebar-width': `${resolvedWidthPx()}px`,
        }}
        class="ura-secondary-drawer flex shrink-0 min-h-0 bg-bg-subtle overflow-hidden"
      >
        <Show
          when={!activeEntry()?.hideHeader}
          fallback={
            <div class="flex-1 min-w-0 flex min-h-0 overflow-hidden">
              <Show when={activeEntry()} keyed>
                {(entry) => {
                  const DrawerComponent = entry.component;
                  return (
                    <ErrorBoundaryCard title={`${entry.label} crashed`}>
                      <DrawerComponent drawerId={entry.id} onClose={props.onClose} />
                    </ErrorBoundaryCard>
                  );
                }}
              </Show>
            </div>
          }
        >
          <aside
            aria-label={activeEntry()?.label ?? displayDrawerId() ?? 'Drawer'}
            class="w-sidebar shrink-0 bg-bg-subtle flex flex-col min-h-0 overflow-hidden"
          >
            {/* Same 12px inset both sides: header actions line up with the content's right edge
                (the sidebar toggle lives in the title bar, so nothing overlays this corner). */}
            <header class="h-control-height px-3 flex items-center justify-between gap-2 shrink-0 select-none">
              {/* The sessions pane's title grammar (caption, label weight, secondary), no divider. */}
              <span class="ura-sidebar-title leading-none truncate">
                {activeEntry()?.label ?? displayDrawerId()}
              </span>
              <div class="flex items-center gap-1 shrink-0">
                {props.headerActions}
                <Show when={!props.hideCloseButton}>
                  <button
                    type="button"
                    aria-label={props.closeLabel ?? 'Close drawer'}
                    title={props.closeTitle ?? props.closeLabel ?? 'Close drawer'}
                    onClick={() => props.onClose()}
                    class="w-7 h-7 p-0 inline-flex items-center justify-center rounded-control border border-solid border-transparent bg-transparent hover:bg-element-fill-hover text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                  >
                    <Show
                      when={props.closeIcon}
                      fallback={<X class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />}
                    >
                      {(renderIcon) => renderIcon()()}
                    </Show>
                  </button>
                </Show>
              </div>
            </header>

            <div class="flex-1 min-h-0 overflow-y-auto scrollbar-ura">
              <div class="min-h-0">
                <Show
                  when={activeEntry()}
                  keyed
                  fallback={
                    <div class="p-4 text-caption text-fg-muted">
                      Unregistered drawer: {displayDrawerId()}
                    </div>
                  }
                >
                  {(entry) => {
                    const DrawerComponent = entry.component;
                    return (
                      <ErrorBoundaryCard title={`${entry.label} crashed`}>
                        <DrawerComponent drawerId={entry.id} onClose={props.onClose} />
                      </ErrorBoundaryCard>
                    );
                  }}
                </Show>
              </div>
            </div>
          </aside>
        </Show>
      </div>

      <Show when={isOpen() && props.resizable !== false && props.onResizeWidth}>
        <Splitter
          seam
          orientation="vertical"
          ariaLabel={props.resizeLabel ?? 'Resize secondary drawer'}
          value={resolvedWidthPx()}
          min={SECONDARY_DRAWER_MIN_WIDTH_PX}
          max={SECONDARY_DRAWER_MAX_WIDTH_PX}
          step={16}
          shiftStep={64}
          onChange={(next, commit) => props.onResizeWidth?.(next, commit)}
          onReset={() => props.onResetWidth?.()}
          onDragStateChange={props.onDragStateChange}
        />
      </Show>

      <Show when={detailHasOpened() && props.detail !== undefined}>
        <section
          ref={detailPresence}
          aria-label={props.detailAriaLabel ?? activeEntry()?.label ?? 'Details'}
          data-secondary-drawer-detail={
            isDetailOpen() || !detailRestCollapsed() ? 'true' : undefined
          }
          aria-hidden={!isDetailOpen() ? 'true' : undefined}
          inert={detailRestCollapsed()}
          style={{
            '--ura-secondary-drawer-detail-width-px': String(resolvedDetailWidthPx()),
            '--ura-sidebar-width': `${resolvedWidthPx()}px`,
          }}
          class="ura-secondary-drawer-detail flex shrink-0 min-h-0 bg-bg-canvas border-0 border-r border-solid border-border-subtle overflow-hidden"
        >
          <div class="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
            <ErrorBoundaryCard title={`${props.detailAriaLabel ?? 'Detail'} crashed`}>
              {props.detail?.()}
            </ErrorBoundaryCard>
          </div>
        </section>
      </Show>
    </Show>
  );
}
