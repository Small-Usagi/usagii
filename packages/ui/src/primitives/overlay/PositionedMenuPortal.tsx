import type { JSX } from '@solidjs/web';
import { Portal } from '@solidjs/web';
import { Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { POPOVER_SURFACE_CLASS } from '../shared';
import { resolvePortalMount } from './portal-mount';

export interface PositionedMenuPortalProps {
  readonly open: boolean;
  readonly rect: { readonly x: number; readonly y: number } | null;
  readonly id?: string;
  readonly ariaLabel: string;
  /** The control that opened the menu; decides which modal host or root it mounts into. */
  readonly anchorEl?: () => HTMLElement | undefined;
  readonly maxWidthPx?: number;
  /** Height the caller placed the menu for; longer content scrolls inside it. */
  readonly maxHeightPx?: number;
  readonly panelRef?: (el: HTMLDivElement) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive PositionedMenuPortal
 * @invariants
 * - Domain-free fixed-coordinate glass menu portal (`14px` radius, `blur(24px)`, zero shadow) used
 *   by Tier 2 (shifted outside `ActiveWebViewRects`, zero parking) and Tier 3 (clamped over parked
 *   `SwapStateMachine` `<canvas>`) browser menus.
 * - Never grows past `maxHeightPx`, so a menu placed clear of a native view stays clear of it.
 * - Keeps explicit pixel coordinates inside `primitives/*` so `features/*` stays free of inline styles.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<BrowserOverflowMenu />`, future right-click browser context menu, browser toolbar dropdowns
 */
export function PositionedMenuPortal(props: PositionedMenuPortalProps): JSX.Element {
  return (
    <Show when={props.open && props.rect}>
      {(rect) => (
        <Portal mount={untrack(() => resolvePortalMount(undefined, props.anchorEl?.()) as Element)}>
          <div
            ref={(node) => props.panelRef?.(node)}
            id={props.id}
            role="menu"
            aria-label={props.ariaLabel}
            data-placement="down"
            data-align="end"
            class={cn(
              'ura-popover-portal-surface fixed z-50 whitespace-nowrap',
              POPOVER_SURFACE_CLASS,
              props.class,
            )}
            style={{
              left: `${Math.round(rect().x)}px`,
              top: `${Math.round(rect().y)}px`,
              'max-width': `${props.maxWidthPx ?? 200}px`,
              'max-height': props.maxHeightPx ? `${Math.round(props.maxHeightPx)}px` : undefined,
            }}
            onKeyDown={(e) => props.onKeyDown?.(e)}
          >
            {props.children}
          </div>
        </Portal>
      )}
    </Show>
  );
}
