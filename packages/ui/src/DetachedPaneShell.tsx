import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import {
  type DetachedPaneIpcPort,
  type DetachedTabPayload,
  performAckBeforeCloseReattach,
} from './lib/detached-pane';
import { reorderTabList } from './lib/workspace-panes';
import {
  createWorkspaceDragController,
  DETACHED_PANE_POLICY,
  HotkeysProvider,
  type PaneColumnState,
  PaneContainer,
  type PaneTabState,
  WindowControls,
  WorkspaceDragOverlay,
} from './primitives';
import { appHotkeys, HOTKEY_SCOPES } from './registries/appHotkeys';
import type { PaneKind, PaneRegistry } from './registries/paneRegistry';

export interface DetachedPaneShellProps {
  readonly windowLabel: string;
  readonly initialTabs: readonly DetachedTabPayload[];
  readonly initialActiveTabId: string | null;
  readonly registry: PaneRegistry;
  readonly ipc: DetachedPaneIpcPort;
  readonly onCloseWindow?: () => void;
  /** Localized chrome labels; English defaults keep tests and dev fixtures readable. */
  readonly labels?: Partial<DetachedPaneShellLabels>;
}

export interface DetachedPaneShellLabels {
  readonly pane: string;
  readonly reattach: string;
  readonly closeTab: string;
  readonly minimize: string;
  readonly maximize: string;
  readonly restore: string;
  readonly close: string;
}

const DEFAULT_DETACHED_LABELS: DetachedPaneShellLabels = {
  pane: 'Detached pane',
  reattach: 'Re-attach to main window',
  closeTab: 'Close',
  minimize: 'Minimize',
  maximize: 'Maximize',
  restore: 'Restore',
  close: 'Close',
};

/**
 * Minimal secondary OS window shell hosting a single `<PaneContainer />` with `role: 'detached'`.
 *
 * Invariants:
 * - `DETACHED_PANE_POLICY`: `canSplit: false`, `canDetach: false`, `collapseWhenEmpty: true`.
 * - Users can spawn new tabs via `+`, reorder tabs inside `<PaneTabBar />` via `WorkspaceDragController`
 *   + `createFlipList`, close tabs (`Ctrl+W`), and click "Re-attach to Main Window" (ack-before-close).
 * - Closing the last tab closes the detached OS window cleanly without re-attaching.
 */
export function DetachedPaneShell(props: DetachedPaneShellProps): JSX.Element {
  const label = (key: keyof DetachedPaneShellLabels): string =>
    props.labels?.[key] ?? DEFAULT_DETACHED_LABELS[key];
  let tabSeq = 0;
  const [tabs, setTabs] = createSignal<readonly PaneTabState[]>(
    props.initialTabs.map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      meta: t.meta,
      closable: true,
    })),
  );
  const [activeTabId, setActiveTabId] = createSignal<string | null>(
    props.initialActiveTabId ?? props.initialTabs[0]?.id ?? null,
  );
  const [reattaching, setReattaching] = createSignal(false);

  const paneState = createMemo<PaneColumnState>(() => ({
    id: props.windowLabel,
    activeTabId: activeTabId(),
    tabs: tabs(),
  }));

  const closeWindow = (): void => {
    props.onCloseWindow?.();
    void props.ipc.closeDetachedWindow(props.windowLabel);
  };

  const handleCloseTab = (_paneId: string, tabId: string): void => {
    const remaining = tabs().filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      setTabs([]);
      setActiveTabId(null);
      closeWindow();
      return;
    }
    setTabs(remaining);
    if (activeTabId() === tabId) {
      setActiveTabId(remaining[0]?.id ?? null);
    }
  };

  const handleSpawnTab = (_paneId: string, kind: PaneKind): void => {
    tabSeq += 1;
    const id = `detached-tab-${tabSeq}`;
    setTabs((prev) => [...prev, { id, kind, closable: true }]);
    setActiveTabId(id);
  };

  const handleReorderTab = (tabId: string, insertIndex: number): void => {
    setTabs((prev) => reorderTabList(prev, tabId, insertIndex));
  };

  const handleReattach = (): void => {
    if (reattaching()) return;
    setReattaching(true);
    void performAckBeforeCloseReattach({
      ipc: props.ipc,
      windowLabel: props.windowLabel,
      tabs: tabs(),
      activeTabId: activeTabId(),
    }).finally(() => {
      setReattaching(false);
    });
  };

  const dragController = createWorkspaceDragController({
    dockedRightPaneCount: () => 2,
    onDrop: (payload, target) => {
      if (payload.type === 'tab' && target.zone === 'tab-bar' && target.insertIndex !== undefined) {
        handleReorderTab(payload.tabId, target.insertIndex);
      }
    },
  });
  onCleanup(() => dragController.dispose());

  // Keep activeTabId valid if initialTabs were empty.
  createEffect(
    () => tabs().length,
    (len) => {
      if (len === 0) closeWindow();
    },
  );

  return (
    <HotkeysProvider appHotkeys={appHotkeys} scope={HOTKEY_SCOPES.detached}>
      <div
        data-detached-pane-shell="true"
        data-detached-window-label={props.windowLabel}
        class="w-full h-full flex flex-col bg-bg-surface text-fg-primary font-ui overflow-hidden p-2"
      >
        <div class="flex-1 min-h-0 flex flex-col rounded-panel border border-solid border-edge-container bg-bg-canvas overflow-hidden">
          <PaneContainer
            pane={paneState()}
            registry={props.registry}
            policy={DETACHED_PANE_POLICY}
            ariaLabel={label('pane')}
            reattachLabel={label('reattach')}
            closeTabLabel={label('closeTab')}
            trailing={() => (
              <WindowControls
                labels={{
                  minimize: label('minimize'),
                  maximize: label('maximize'),
                  restore: label('restore'),
                  close: label('close'),
                }}
              />
            )}
            onSelectTab={(_pid, tabId) => setActiveTabId(tabId)}
            onCloseTab={handleCloseTab}
            onSpawnTab={handleSpawnTab}
            onReattachWindow={handleReattach}
            onTabPointerDown={(paneId, tabId, event) =>
              dragController.startPointerDrag({ type: 'tab', tabId, sourcePaneId: paneId }, event)
            }
          />
        </div>
        <WorkspaceDragOverlay state={dragController.state()} />
      </div>
    </HotkeysProvider>
  );
}
