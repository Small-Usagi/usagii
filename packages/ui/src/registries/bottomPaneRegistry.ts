import type { JSX } from '@solidjs/web';
import type { Component } from 'solid-js';
import {
  createPaneRegistry,
  type PaneComponentProps,
  type PaneKind,
  type PaneRegistration,
  type PaneRegistry,
  paneRegistry,
} from './paneRegistry';

/** Built-in and plugin-extensible bottom drawer pane kinds (unified alias of {@link PaneKind}). */
export type BottomPaneKind = PaneKind;

/** Props passed to every view mounted inside a bottom drawer tab. `paneId` is always supplied by the host. */
export interface BottomPaneComponentProps {
  readonly paneId?: string;
  readonly tabId: string;
  readonly kind: BottomPaneKind;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly hidden?: () => boolean;
  readonly onClose: () => void;
}

/** Registration descriptor for one bottom drawer pane kind. */
export interface BottomPaneRegistration {
  readonly kind: BottomPaneKind;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly allowMultiple: boolean;
  readonly heavy?: boolean;
  readonly onPreload?: () => void;
  readonly component: Component<BottomPaneComponentProps>;
  /**
   * Actions for the active view, rendered by the host in the shared `<PaneTabBar />` trailing slot (the view
   * never draws its own header or tab strip).
   */
  readonly headerActions?: Component<BottomPaneComponentProps>;
  /**
   * Optional compact floating accessory rendered by `<BottomDrawerHost />` above the drawer's top-right edge.
   */
  readonly floatingAccessory?: Component<BottomPaneComponentProps>;
}

/** Reactive registry API for bottom drawer views (unified alias of {@link PaneRegistry}). */
export type BottomPaneRegistry = PaneRegistry;

function toPaneRegistration(entry: BottomPaneRegistration): PaneRegistration {
  return {
    ...entry,
    component: entry.component as Component<PaneComponentProps>,
    headerActions: entry.headerActions as Component<PaneComponentProps> | undefined,
    floatingAccessory: entry.floatingAccessory as Component<PaneComponentProps> | undefined,
  };
}

/**
 * @primitive BottomPaneRegistry
 * @invariants
 * - Typed compatibility alias over the unified {@link PaneRegistry} (`createPaneRegistry`).
 * - Preserves `headerActions?` and `floatingAccessory?` so `'terminal'` keeps its `<PaneTabBar />` trailing actions
 *   and floating accessory when hosted in `<BottomDrawerHost />`.
 * @consumers `<BottomDrawerHost />`, `<PaneContainer />`, `<PaneTabBar />`, terminal, verify-output, code-mode playground
 */
export function createBottomPaneRegistry(
  initialEntries: readonly BottomPaneRegistration[] = [],
): BottomPaneRegistry {
  return createPaneRegistry(initialEntries.map(toPaneRegistration));
}

/**
 * @primitive bottomPaneRegistry
 * @invariants
 * - Default singleton unified pane registry shared with `<BottomDrawerHost />`.
 * @consumers `<BottomDrawerHost />`, terminal/verify/code-mode adapters
 */
export const bottomPaneRegistry: BottomPaneRegistry = paneRegistry;
