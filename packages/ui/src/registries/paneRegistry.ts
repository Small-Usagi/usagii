import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/**
 * Every pane kind the app itself registers (plus reserved ones), as data so a test can hold the
 * shell's registrations to it: a kind registered without being listed here is drift.
 */
export const BUILT_IN_PANE_KINDS = [
  'chat',
  'browser',
  'preview',
  'terminal',
  'side-chat',
  'subagent-chat',
  'file-explorer',
  'context-inspector',
  'compaction-summary',
  'automation-builder',
  'git',
  'git-history',
  'new-tab',
  'verify-output',
  'code-mode',
] as const;

/** A pane kind the app registers itself. */
export type BuiltInPaneKind = (typeof BUILT_IN_PANE_KINDS)[number];

/**
 * Built-in and plugin-extensible workspace pane kinds shared across Main, Bottom Drawer,
 * Right Split Panes, and Detached Pane Windows.
 */
export type PaneKind = BuiltInPaneKind | (string & {});

/** Props passed to every view mounted inside a {@link PaneContainer} tab. */
export interface PaneComponentProps {
  /** Id of the pane container hosting this tab (e.g. `'main'`, `'bottom'`, `'primary'`, `'secondary'`, `'detached'`). */
  readonly paneId: string;
  readonly tabId: string;
  readonly kind: PaneKind;
  /** Optional per-tab serialized metadata (e.g. `{ threadId }`, `{ url }`, `{ ptyId }`). */
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly hidden?: () => boolean;
  readonly onClose: () => void;
}

/** Registration descriptor for one workspace pane kind. */
export interface PaneRegistration {
  readonly kind: PaneKind;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly allowMultiple: boolean;
  /** When true, initial hydration waits for `ura:layoutmotionend` + 1 rAF via `createDeferredAfterLayoutMotion`. */
  readonly heavy?: boolean;
  /** Optional module preload callback fired on pane tab or spawn-entry pointer entry. */
  readonly onPreload?: () => void;
  readonly component: Component<PaneComponentProps>;
  /**
   * Optional actions for the active view, rendered by the host in the shared `<PaneTabBar />` trailing slot
   * (e.g. terminal shell switcher, key-row toggle, clear, kill). Views never draw their own header.
   */
  readonly headerActions?: Component<PaneComponentProps>;
  /**
   * Optional compact floating accessory rendered above the drawer's top-right edge when hosted in
   * `<BottomDrawerHost />` (e.g. terminal key row).
   */
  readonly floatingAccessory?: Component<PaneComponentProps>;
}

/** Reactive registry API for unified workspace pane views. */
export interface PaneRegistry {
  register(entry: PaneRegistration): () => void;
  unregister(kind: PaneKind): void;
  get(kind: PaneKind): PaneRegistration | undefined;
  has(kind: PaneKind): boolean;
  list(): readonly PaneRegistration[];
  clear(): void;
}

/**
 * @primitive PaneRegistry
 * @invariants
 * - Unified reactive registry mapping `PaneKind` (`'chat'`, `'browser'`, `'preview'`, `'terminal'`, `'side-chat'`,
 *   `'subagent-chat'`, `'file-explorer'`, `'context-inspector'`, `'git'`, `'git-history'`, `'new-tab'`,
 *   `'verify-output'`, `'code-mode'`, and plugin kinds) to `{ label, icon, allowMultiple, heavy?, onPreload?,
 *   component, headerActions?, floatingAccessory? }` with zero `features/*` imports.
 * - Imperative registry-owned signal state uses `EXTERNAL_STORE_SIGNAL` and settles synchronously via `syncFlush()`.
 * - Preserves `headerActions?` and `floatingAccessory?` so `'terminal'` retains its `<PaneTabBar />` trailing
 *   actions and floating key-row accessory when hosted in `<BottomDrawerHost />`.
 * - Single-instance kinds (`allowMultiple: false`) are focused, not duplicated, by their openers.
 * - `'side-chat'` is the one Side chat kind (`allowMultiple: true`, one `SideThreadStore` per tab); the former
 *   `'parallel-chat'` kind folded into it and is migrated on load by `PersistedTabKindSchema` /
 *   `migrateSplitPanelId`.
 * @consumers `<PaneContainer />`, `<RightSplitHost />`, `<BottomDrawerHost />`, `<PaneTabBar />`, detached pane windows, `AppShell.tsx`
 */
export function createPaneRegistry(initialEntries: readonly PaneRegistration[] = []): PaneRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<PaneKind, PaneRegistration>>(
    new Map(initialEntries.map((entry) => [entry.kind, entry])),
    EXTERNAL_STORE_SIGNAL,
  );
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.kind, entry);
        return next;
      });
      return () => {
        setEntries((prev) => {
          if (!prev.has(entry.kind)) return prev;
          const next = new Map(prev);
          next.delete(entry.kind);
          return next;
        });
      };
    },
    unregister(kind) {
      setEntries((prev) => {
        if (!prev.has(kind)) return prev;
        const next = new Map(prev);
        next.delete(kind);
        return next;
      });
    },
    get(kind) {
      return entries().get(kind);
    },
    has(kind) {
      return entries().has(kind);
    },
    list() {
      return Array.from(entries().values());
    },
    clear() {
      setEntries(new Map());
    },
  };
}

/**
 * @primitive paneRegistry
 * @invariants
 * - Default singleton unified pane registry shared across Main, Bottom Drawer, Right Split Panes, and Detached Windows.
 * @consumers `<PaneContainer />`, `<RightSplitHost />`, `<BottomDrawerHost />`, detached pane shells
 */
export const paneRegistry: PaneRegistry = createPaneRegistry();
