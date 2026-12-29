import type { JSX } from '@solidjs/web';
import {
  createContext,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  type Owner,
  onCleanup,
  runWithOwner,
  Show,
  useContext,
} from 'solid-js';
import { noteWindowMove } from '../../lib/own-window';
import { EXTERNAL_STORE_SIGNAL } from '../../lib/sync-signal';
import type { PaneRegistry } from '../../registries/paneRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import type { PaneTabState } from './PaneContainer';

/** Dispatched on the page's `document` after a live view arrived in another pane; `detail` is the view's element. */
export const PANE_VIEW_MOVED_EVENT = 'ura:pane-view-moved' as const;

/** What the pane showing a view tells it. */
export interface PaneViewPlace {
  readonly registry: PaneRegistry;
  readonly paneId: () => string;
  readonly tab: () => PaneTabState | undefined;
  readonly hidden: () => boolean;
  readonly onClose: () => void;
  /** The view was handed over: this pane's slot is empty now, and showing the same tab id again needs a new view. */
  readonly onLeave?: () => void;
}

interface PaneView {
  readonly el: HTMLElement;
  readonly place: () => PaneViewPlace;
  readonly setPlace: (place: PaneViewPlace) => void;
  readonly dispose: () => void;
  /** The pane that owns the view now; nobody while it is on its way to another one. */
  holder: symbol | null;
  restoreScroll: (() => void) | undefined;
}

export interface PaneViewKeeper {
  /** Element of the view for `tabId`: the one handed over to that id, else a new one. Call in a component body. */
  readonly mount: (tabId: string, place: PaneViewPlace) => HTMLElement;
  /**
   * Keeps the live view of `fromTabId` when its tab leaves its pane; the pane that next shows `toTabId` takes it.
   * Call it before the tab is removed.
   */
  readonly handOver: (fromTabId: string, toTabId: string) => void;
  /** Ends the view of a closed tab that no pane has shown since it moved. */
  readonly drop: (tabId: string) => void;
  /** The scope new views run in. Views live there, not in the pane, so they can change panes. */
  readonly setOwner: (owner: Owner | null) => void;
}

/** Scroll offsets under `root`: taking an element out of a document resets them. */
function captureScroll(root: HTMLElement): () => void {
  const saved: { el: Element; top: number; left: number }[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.scrollTop > 0 || el.scrollLeft > 0) {
      saved.push({ el, top: el.scrollTop, left: el.scrollLeft });
    }
  }
  return () => {
    for (const { el, top, left } of saved) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  };
}

/**
 * @primitive createPaneViewKeeper
 * @invariants
 * - Each tab's view runs in its own root under the keeper's owner, and its element is only placed into a pane. A
 *   normal close, eviction or unmount disposes it with the pane; after `handOver` it survives the pane instead.
 * - A moved view keeps its component state, DOM and scroll offsets, also across windows.
 * - The pane a view leaves drops its slot (`onLeave`), so a later tab with the same id gets a view of its own.
 * - A view on its way keeps its last tab and is `hidden()` until a pane takes it.
 * @consumers `<PaneContainer />`, `createDetachedPanes.ts`
 */
export function createPaneViewKeeper(): PaneViewKeeper {
  let owner: Owner | null = null;
  const shown = new Map<string, PaneView>();
  const travelling = new Map<string, PaneView>();

  const build = (first: PaneViewPlace): PaneView =>
    runWithOwner(owner, () =>
      createRoot((dispose) => {
        const [place, setPlace] = createSignal<PaneViewPlace>(first, EXTERNAL_STORE_SIGNAL);
        // The last known tab stays while the pane drops the tab, so a closing view never re-renders.
        const tab = createMemo<PaneTabState | undefined>((last) => place().tab() ?? last);
        const registration = createMemo(() => {
          const current = tab();
          return current ? place().registry.get(current.kind) : undefined;
        });
        const el = (
          <div data-pane-view="true" class="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Show
              when={registration()}
              keyed
              fallback={
                <div data-unknown-pane-kind={tab()?.kind} class="p-4 text-caption text-fg-muted">
                  Unregistered pane: {tab()?.kind}
                </div>
              }
            >
              {(resolved) => {
                const View = resolved.component;
                return (
                  <ErrorBoundaryCard name={resolved.label} layout="surface">
                    <View
                      paneId={place().paneId()}
                      tabId={tab()?.id ?? ''}
                      kind={tab()?.kind ?? resolved.kind}
                      meta={tab()?.meta}
                      hidden={() => place().hidden()}
                      onClose={() => place().onClose()}
                    />
                  </ErrorBoundaryCard>
                );
              }}
            </Show>
          </div>
        ) as HTMLElement;
        return {
          el,
          place,
          setPlace: (next: PaneViewPlace) => {
            setPlace(() => next);
          },
          dispose,
          holder: null,
          restoreScroll: undefined,
        };
      }),
    );

  return {
    setOwner: (next) => {
      owner = next;
    },
    mount(tabId, place) {
      const arrived = travelling.get(tabId);
      travelling.delete(tabId);
      const view = arrived ?? build(place);
      if (arrived) arrived.setPlace(place);
      const holder = Symbol(tabId);
      view.holder = holder;
      shown.set(tabId, view);
      createEffect(
        () => undefined,
        () => {
          if (!arrived) return;
          view.restoreScroll?.();
          view.restoreScroll = undefined;
          document.dispatchEvent(new CustomEvent(PANE_VIEW_MOVED_EVENT, { detail: view.el }));
          noteWindowMove();
        },
      );
      onCleanup(() => {
        if (shown.get(tabId) === view) shown.delete(tabId);
        if (view.holder === holder) view.dispose();
      });
      return view.el;
    },
    drop(tabId) {
      travelling.get(tabId)?.dispose();
      travelling.delete(tabId);
    },
    handOver(fromTabId, toTabId) {
      const view = shown.get(fromTabId) ?? travelling.get(fromTabId);
      if (!view) return;
      const { registry, paneId, tab, onLeave } = view.place();
      const lastTab = tab();
      const lastPaneId = paneId();
      if (!lastTab) return;
      // A view that was never shown since its last move still holds the offsets from then.
      view.restoreScroll ??= captureScroll(view.el);
      view.holder = null;
      view.setPlace({
        registry,
        paneId: () => lastPaneId,
        tab: () => ({ ...lastTab, id: toTabId }),
        hidden: () => true,
        onClose: () => {},
      });
      shown.delete(fromTabId);
      travelling.delete(fromTabId);
      travelling.set(toTabId, view);
      onLeave?.();
    },
  };
}

/** A scope below the calling component: views start later, when a pane shows them, and end with that component. */
function viewScope(): Owner | null {
  return createRoot(() => getOwner());
}

const PaneViewKeeperContext = createContext<PaneViewKeeper | null>(null);

/** Lets every pane below share one keeper, so views can move between them. */
export function PaneViewKeeperProvider(props: {
  readonly keeper: PaneViewKeeper;
  readonly children: JSX.Element;
}): JSX.Element {
  const keeper = props.keeper;
  keeper.setOwner(viewScope());
  return <PaneViewKeeperContext value={keeper}>{props.children}</PaneViewKeeperContext>;
}

/** The shared keeper, or one of this pane's own when nothing above provides it. */
export function usePaneViewKeeper(): PaneViewKeeper {
  const shared = useContext(PaneViewKeeperContext);
  if (shared) return shared;
  const own = createPaneViewKeeper();
  own.setOwner(viewScope());
  return own;
}
