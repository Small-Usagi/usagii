/**
 * Which right panes are out of sight: the whole split (`collapsed`) or one pane folded beside an open one.
 *
 * @invariants
 * - Folding only hides: tabs, views and browser pages of a folded pane stay alive.
 * - Folding the last visible pane collapses the whole split, so the titlebar toggle brings everything back.
 * - Pane ids are reused, so a pane that closed while folded never folds the next one with its id.
 * @consumers `createShellLayout.ts`
 */
import { type Accessor, createEffect, createMemo, createSignal, untrack } from 'solid-js';
import type { RightPaneColumnState } from '../../primitives';

export function createPaneFolding(rightPanes: Accessor<readonly RightPaneColumnState[]>) {
  const [collapsed, setCollapsed] = createSignal(false);
  const [foldedPaneIds, setFoldedPaneIds] = createSignal<ReadonlySet<string>>(new Set());

  const unfoldPane = (paneId: string): void => {
    setFoldedPaneIds((prev) =>
      prev.has(paneId) ? new Set([...prev].filter((id) => id !== paneId)) : prev,
    );
  };
  createEffect(
    () => rightPanes().map((pane) => pane.id),
    (ids) => {
      for (const id of untrack(foldedPaneIds)) if (!ids.includes(id)) unfoldPane(id);
    },
  );

  const visibleRightPanes = createMemo<readonly RightPaneColumnState[]>(() =>
    collapsed() ? [] : rightPanes().filter((pane) => !foldedPaneIds().has(pane.id)),
  );
  const allRightPanesVisible = (): boolean =>
    rightPanes().length > 0 && visibleRightPanes().length === rightPanes().length;

  return {
    setRightPanesCollapsed: setCollapsed,
    foldedPaneIds,
    visibleRightPanes,
    allRightPanesVisible,
    unfoldPane,
    foldPane: (paneId: string): void => {
      if (visibleRightPanes().some((pane) => pane.id !== paneId)) {
        setFoldedPaneIds((prev) => new Set([...prev, paneId]));
      } else {
        setCollapsed(true);
      }
    },
    /** Hides the split when all of it shows, otherwise shows all of it. */
    toggleAll: (): void => {
      setCollapsed(allRightPanesVisible());
      setFoldedPaneIds(new Set<string>());
    },
  };
}
