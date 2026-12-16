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

/**
 * Built-in and plugin-extensible right split pane kinds (unified alias of {@link PaneKind}).
 */
export type RightPaneKind = PaneKind;

/** Props passed to every view mounted inside a right split pane tab (alias of {@link PaneComponentProps}). */
export type RightPaneComponentProps = PaneComponentProps;

/** Registration descriptor for one right split pane kind (alias of {@link PaneRegistration}). */
export type RightPaneRegistration = PaneRegistration;

/** Reactive registry API for right split pane views (alias of {@link PaneRegistry}). */
export type RightPaneRegistry = PaneRegistry;

/**
 * @primitive RightPaneRegistry
 * @invariants
 * - Typed compatibility alias over the unified {@link PaneRegistry} (`createPaneRegistry`).
 * - Preserves `headerActions?`, `floatingAccessory?`, `heavy?`, and `onPreload?` with zero `features/*` imports.
 * @consumers `<RightSplitHost />`, `<PaneContainer />`, `<PaneTabBar />`, `AppShell.tsx`
 */
export function createRightPaneRegistry(
  initialEntries: readonly RightPaneRegistration[] = [],
): RightPaneRegistry {
  return createPaneRegistry(initialEntries);
}

/**
 * @primitive rightPaneRegistry
 * @invariants
 * - Default singleton unified pane registry shared by workspace split consumers.
 * @consumers `<RightSplitHost />`, workspace view adapters
 */
export const rightPaneRegistry: RightPaneRegistry = paneRegistry;

export type { Component, JSX };
