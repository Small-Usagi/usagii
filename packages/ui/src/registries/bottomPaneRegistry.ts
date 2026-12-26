import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** Every bottom drawer kind the app registers itself (plus reserved ones); see `BUILT_IN_PANE_KINDS`. */
export const BUILT_IN_BOTTOM_PANE_KINDS = ['terminal', 'verify-output', 'code-mode'] as const;

/** A bottom drawer kind the app registers itself. */
export type BuiltInBottomPaneKind = (typeof BUILT_IN_BOTTOM_PANE_KINDS)[number];

/** Built-in and plugin-extensible bottom drawer utility kinds (`'terminal'`, `'verify-output'`, `'code-mode'`). */
export type BottomPaneKind = BuiltInBottomPaneKind | (string & {});

/** Props passed to every view mounted inside a bottom drawer tab. `paneId` is always supplied by the host. */
export interface BottomPaneComponentProps {
  readonly paneId?: string;
  readonly tabId: string;
  readonly kind: BottomPaneKind;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly hidden?: () => boolean;
  readonly onClose: () => void;
}

/** Registration descriptor for one bottom drawer utility view. */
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

/** Reactive registry API for dedicated bottom drawer utility views. */
export interface BottomPaneRegistry {
  register(entry: BottomPaneRegistration): () => void;
  unregister(kind: BottomPaneKind): void;
  get(kind: BottomPaneKind): BottomPaneRegistration | undefined;
  has(kind: BottomPaneKind): boolean;
  list(): readonly BottomPaneRegistration[];
  clear(): void;
}

/**
 * @primitive BottomPaneRegistry
 * @invariants
 * - Isolated reactive registry for dedicated bottom utility tray views (`'terminal'`, `'verify-output'`,
 *   `'code-mode'`, and plugin bottom-tray kinds), strictly separate from the workspace `PaneRegistry` so
 *   general workspace tabs (`'chat'`, `'browser'`, `'git'`, `'file-explorer'`, etc.) never register or spawn here.
 * - Imperative registry-owned signal state uses `EXTERNAL_STORE_SIGNAL` and settles synchronously via `syncFlush()`.
 * - Preserves `headerActions?` and `floatingAccessory?` so `'terminal'` keeps its `<PaneTabBar />` trailing
 *   actions and floating key-row accessory when hosted in `<BottomDrawerHost />`.
 * - Zero `features/*` imports.
 * @consumers `<BottomDrawerHost />`, `<PaneContainer />`, `<PaneTabBar />`, terminal, verify-output, code-mode playground
 */
export function createBottomPaneRegistry(
  initialEntries: readonly BottomPaneRegistration[] = [],
): BottomPaneRegistry {
  const [entries, rawSetEntries] = createSignal<
    ReadonlyMap<BottomPaneKind, BottomPaneRegistration>
  >(new Map(initialEntries.map((entry) => [entry.kind, entry])), EXTERNAL_STORE_SIGNAL);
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
 * @primitive bottomPaneRegistry
 * @invariants
 * - Default singleton isolated registry for Main-Chat-docked bottom utility tray views.
 * @consumers `<BottomDrawerHost />`, terminal/verify/code-mode adapters
 */
export const bottomPaneRegistry: BottomPaneRegistry = createBottomPaneRegistry();
