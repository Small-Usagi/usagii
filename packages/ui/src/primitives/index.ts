/**
 * @primitive @usagii/ui public primitives barrel
 * @invariants
 * - Single public entry point for the premade SolidJS component library organized into 5 modules:
 *   1. Layout & Workspace Hosts (`shell`, `split-pane`, `bottom-drawer`, `tabs`, `rail`, `webview-surface`, `list-detail`)
 *   2. Overlays & Feedback (`modal`, `overlay`)
 *   3. Stream & Content Containers (`inline-block`, `display`, `SmartScrollArea`, `ErrorBoundaryCard`)
 *   4. Form & Interactive Controls (`controls`, `form`, `icon`, `reorder`)
 *   5. Unified Motion Layer (`motion`)
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `packages/ui/src/features/**`, `packages/ui/src/pages/**`, `packages/ui/src/AppShell.tsx`, `packages/ui/src/dev/ComponentKitShowcase.tsx`
 */

// 1. Layout & Workspace Hosts
export * from './bottom-drawer';
// 4. Form & Interactive Controls
export * from './command';
export * from './controls';
export * from './detached-window';
// 3. Stream & Content Containers
export * from './display';
export * from './editor';
export * from './form';
export {
  DataTable,
  type DataTableProps,
  type DataTableSort,
} from './genui/DataTable';
export * from './genui/openui-solid';
export * from './hotkeys';
export * from './icon';
export * from './inline-block';
export * from './list-detail';
export * from './markdown';
export * from './markdown-editor';

// 2. Overlays & Feedback
export * from './modal';
// 5. Unified Motion Layer
export * from './motion';
export * from './overlay';
export * from './rail';
export * from './reorder';
export {
  PrimitiveI18nProvider,
  type PrimitiveI18nProviderProps,
  type PrimitiveTranslateFn,
  usePrimitiveTranslate,
} from './shared';
export * from './shell';
export * from './split-pane';
export * from './tabs';
export type { SemanticTone, StatusTone } from './types';
export * from './virtual';
export * from './webview-surface';
export * from './worker';
