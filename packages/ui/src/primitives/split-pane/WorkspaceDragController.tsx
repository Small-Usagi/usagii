import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ownerWindowOf } from '../../lib/own-window';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';
import { beginWebViewDragFreeze, endWebViewDragFreeze } from '../webview-surface/drag-freeze';
import type { PaneSlotRole } from './pane-slot-policy';
import { MAX_RIGHT_PANES } from './RightSplitHost';

/** Drag payload initiated from a `<PaneTabBar />` tab or a left sidebar session row. */
export type WorkspaceDragPayload =
  | { readonly type: 'tab'; readonly tabId: string; readonly sourcePaneId: string }
  | { readonly type: 'session'; readonly sessionId: string };

/** Valid drop zones across the main app shell and detached pane windows. */
export type WorkspaceDropZone = 'tab-bar' | 'center' | 'split-right';

/** Viewport-space rectangle for the translucent half-area drop highlight overlay. */
export interface WorkspaceDropRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Resolved drop target under the active pointer. */
export interface WorkspaceDropTarget {
  readonly paneId: string;
  readonly role: PaneSlotRole;
  readonly zone: WorkspaceDropZone;
  readonly insertIndex?: number;
  readonly highlightRect: WorkspaceDropRect;
}

/** Snapshot of an in-flight pointer drag. */
export interface WorkspaceDragState {
  readonly payload: WorkspaceDragPayload;
  readonly clientX: number;
  readonly clientY: number;
  readonly target: WorkspaceDropTarget | null;
  readonly generation: number;
}

/** Pure pane geometry descriptor used for deterministic hit-testing. */
export interface DropPaneCandidate {
  readonly paneId: string;
  readonly role: PaneSlotRole;
  readonly rect: WorkspaceDropRect;
  readonly tabBarRect?: WorkspaceDropRect | null;
  readonly tabRects?: readonly { readonly id: string; readonly rect: WorkspaceDropRect }[];
}

export interface ResolveDropTargetInput {
  readonly clientX: number;
  readonly clientY: number;
  readonly panes: readonly DropPaneCandidate[];
  readonly dockedRightPaneCount: number;
  /** Optional drag payload used to enforce bottom-tray isolation during hit-testing. */
  readonly payload?: WorkspaceDragPayload;
  /** Viewport bounds; pointers outside cancel cleanly without detaching. */
  readonly viewport?: { readonly width: number; readonly height: number };
}

const DRAG_ACTIVATION_PX = 6;
const EDGE_ZONE_RATIO = 0.25;

function pointInRect(x: number, y: number, rect: WorkspaceDropRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.left &&
    x <= rect.left + rect.width &&
    y >= rect.top &&
    y <= rect.top + rect.height
  );
}

function resolveTabInsertIndex(
  clientX: number,
  tabRects: readonly { readonly id: string; readonly rect: WorkspaceDropRect }[] | undefined,
): number {
  if (!tabRects || tabRects.length === 0) return 0;
  for (let i = 0; i < tabRects.length; i += 1) {
    const item = tabRects[i];
    if (!item) continue;
    const midX = item.rect.left + item.rect.width / 2;
    if (clientX < midX) return i;
  }
  return tabRects.length;
}

/**
 * Pure drop-zone hit-tester for {@link WorkspaceDragController}.
 *
 * Invariants:
 * - Points outside the viewport or outside any registered pane return `null` (cancel cleanly; never detach).
 * - Detached windows (`role: 'detached'`) only allow `tab-bar` / `center` (never edge-split zones).
 * - Dedicated bottom terminal tray (`role: 'bottom'`) is strictly isolated: workspace tabs and sidebar
 *   sessions can never drop into `role: 'bottom'`, and tabs dragged from `'bottom'` can only reorder within
 *   the `'bottom'` tab bar (`zone: 'tab-bar'`) and cannot escape into Main or Right panes.
 * - Strictly 1D horizontal column splits: only right 25% edge split (`split-right`) is supported on Main
 *   and Right panes when `dockedRightPaneCount < MAX_RIGHT_PANES`; no bottom-25% edge drop zones exist.
 * - When `dockedRightPaneCount >= MAX_RIGHT_PANES`, `split-right` is disabled so a 4th docked column can
 *   never spawn (tab-bar/center drops remain enabled).
 */
export function resolveWorkspaceDropTarget(
  input: ResolveDropTargetInput,
): WorkspaceDropTarget | null {
  const { clientX, clientY, panes, dockedRightPaneCount, payload, viewport } = input;
  if (
    viewport &&
    (clientX < 0 || clientY < 0 || clientX > viewport.width || clientY > viewport.height)
  ) {
    return null;
  }

  const isBottomSource = payload?.type === 'tab' && payload.sourcePaneId === 'bottom';

  // Bottom-tray tabs may only reorder inside the bottom tray's tab bar (never escape into workspace panes).
  if (isBottomSource) {
    const bottomPane = panes.find(
      (pane) => pane.role === 'bottom' && pointInRect(clientX, clientY, pane.rect),
    );
    if (!bottomPane?.tabBarRect || !pointInRect(clientX, clientY, bottomPane.tabBarRect)) {
      return null;
    }
    return {
      paneId: bottomPane.paneId,
      role: 'bottom',
      zone: 'tab-bar',
      insertIndex: resolveTabInsertIndex(clientX, bottomPane.tabRects),
      highlightRect: bottomPane.tabBarRect,
    };
  }

  // Prefer the most specific (smallest area) matching pane when containers overlap (e.g. bottom inside main).
  let matched: DropPaneCandidate | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const pane of panes) {
    if (!pointInRect(clientX, clientY, pane.rect)) continue;
    const area = pane.rect.width * pane.rect.height;
    if (area <= bestArea) {
      bestArea = area;
      matched = pane;
    }
  }
  if (!matched) return null;

  // Workspace tabs and sidebar sessions cannot drop into the dedicated bottom terminal tray.
  if (matched.role === 'bottom') return null;

  const { paneId, role, rect, tabBarRect, tabRects } = matched;

  if (tabBarRect && pointInRect(clientX, clientY, tabBarRect)) {
    return {
      paneId,
      role,
      zone: 'tab-bar',
      insertIndex: resolveTabInsertIndex(clientX, tabRects),
      highlightRect: tabBarRect,
    };
  }

  if (role === 'detached') {
    return {
      paneId,
      role,
      zone: 'center',
      highlightRect: rect,
    };
  }

  const relX = (clientX - rect.left) / rect.width;

  // Right 25% edge (Main Shell only, when docked right columns < MAX_RIGHT_PANES).
  if (relX >= 1 - EDGE_ZONE_RATIO && dockedRightPaneCount < MAX_RIGHT_PANES) {
    const halfWidth = rect.width / 2;
    return {
      paneId,
      role,
      zone: 'split-right',
      highlightRect: {
        left: rect.left + halfWidth,
        top: rect.top,
        width: halfWidth,
        height: rect.height,
      },
    };
  }

  return {
    paneId,
    role,
    zone: 'center',
    highlightRect: rect,
  };
}

/** Queries live `[data-pane-id][data-pane-role]` elements in the document for pointer hit-testing. */
export function collectDomDropPaneCandidates(root: ParentNode = document): DropPaneCandidate[] {
  const nodes = root.querySelectorAll<HTMLElement>('[data-pane-id][data-pane-role]');
  const result: DropPaneCandidate[] = [];
  for (const el of nodes) {
    const paneId = el.getAttribute('data-pane-id');
    const role = el.getAttribute('data-pane-role') as PaneSlotRole | null;
    if (!paneId || !role) continue;
    const domRect = el.getBoundingClientRect();
    if (domRect.width <= 0 || domRect.height <= 0) continue;
    const barEl = el.querySelector<HTMLElement>(':scope > [data-pane-tab-bar="true"]');
    const barRect = barEl ? barEl.getBoundingClientRect() : null;
    const tabEls = barEl ? barEl.querySelectorAll<HTMLElement>('[data-pane-tab]') : [];
    const tabRects: { id: string; rect: WorkspaceDropRect }[] = [];
    for (const tabEl of tabEls) {
      const id = tabEl.getAttribute('data-pane-tab');
      if (!id) continue;
      const tr = tabEl.getBoundingClientRect();
      tabRects.push({
        id,
        rect: { left: tr.left, top: tr.top, width: tr.width, height: tr.height },
      });
    }
    result.push({
      paneId,
      role,
      rect: {
        left: domRect.left,
        top: domRect.top,
        width: domRect.width,
        height: domRect.height,
      },
      tabBarRect:
        barRect && barRect.width > 0 && barRect.height > 0
          ? {
              left: barRect.left,
              top: barRect.top,
              width: barRect.width,
              height: barRect.height,
            }
          : null,
      tabRects,
    });
  }
  return result;
}

export interface CreateWorkspaceDragControllerOptions {
  /** Number of currently docked right panes (`0..2`). */
  readonly dockedRightPaneCount: () => number;
  /** Called when a pointer drag finishes over a valid drop target. */
  readonly onDrop: (payload: WorkspaceDragPayload, target: WorkspaceDropTarget) => void;
  /** Optional cancel callback (Escape, outside drop, or lostpointercapture). */
  readonly onCancel?: (payload: WorkspaceDragPayload) => void;
  /** Optional custom candidate resolver (defaults to querying live DOM `[data-pane-id]`). */
  readonly resolveCandidates?: () => readonly DropPaneCandidate[];
  /** Force WebView2 drag freeze even without a visible registered surface (tests). */
  readonly forceFreeze?: boolean;
}

export interface WorkspaceDragController {
  /** Current active drag state, or `null` when idle. */
  readonly state: () => WorkspaceDragState | null;
  /** Starts tracking a potential pointer drag (activates after 6px travel). */
  readonly startPointerDrag: (payload: WorkspaceDragPayload, event: PointerEvent) => void;
  /** Cancels any active drag cleanly (releases capture & restores WebView2). */
  readonly cancel: () => void;
  /** Disposes any active window listeners. */
  readonly dispose: () => void;
}

/**
 * @primitive WorkspaceDragController
 * @invariants
 * - Pointer-event drag controller (`setPointerCapture` / `lostpointercapture`, zero HTML5 Drag & Drop)
 *   supporting `{ type: 'tab', tabId, sourcePaneId }` and `{ type: 'session', sessionId }` payloads.
 * - Imperative reactive drag state uses `EXTERNAL_STORE_SIGNAL` and settles synchronously via `syncFlush()`.
 * - Never detaches a window on outside drop: pointers outside valid drop zones or `Escape` cancel cleanly.
 * - Freezes visible `<WebView2Surface />` panes once on drag activation via monotonic `dragGeneration`
 *   (`beginWebViewDragFreeze` / `endWebViewDragFreeze`) with zero `OverlayBoundsRegistry` or `SetWindowRgn` thrashing.
 * - Strictly 1D horizontal column splits (`tab-bar`, `center`, right-25% `split-right` only) enforcing
 *   `MAX_RIGHT_PANES = 2`; zero bottom-edge drop zones.
 * - Enforces bottom-tray isolation: workspace tabs and sidebar sessions cannot drop into `<BottomDrawerHost />`,
 *   and bottom-tray terminal tabs only reorder inside the bottom tray's tab bar without escaping.
 * @consumers `<PaneContainer />`, `<PaneTabBar />`, `<RightSplitHost />`, `<BottomDrawerHost />`, `<ThreadSidebar />`, `AppShell.tsx`
 */
export function createWorkspaceDragController(
  options: CreateWorkspaceDragControllerOptions,
): WorkspaceDragController {
  const [dragState, rawSetDragState] = createSignal<WorkspaceDragState | null>(
    null,
    EXTERNAL_STORE_SIGNAL,
  );
  const setDragState: typeof rawSetDragState = (next) => syncFlush(() => rawSetDragState(next));

  let activeCleanup: (() => void) | null = null;

  const cleanupActive = (): void => {
    const fn = activeCleanup;
    activeCleanup = null;
    fn?.();
  };

  const cancel = (): void => {
    const current = dragState();
    cleanupActive();
    if (current) {
      endWebViewDragFreeze(current.generation);
      setDragState(null);
      options.onCancel?.(current.payload);
    }
  };

  const startPointerDrag = (payload: WorkspaceDragPayload, event: PointerEvent): void => {
    if (event.button !== 0) return;
    cleanupActive();

    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    const captureTarget =
      event.currentTarget instanceof Element
        ? event.currentTarget
        : event.target instanceof Element
          ? event.target
          : null;

    // A pane in a separate window is dragged and measured in that window.
    const view = ownerWindowOf(captureTarget);
    let activated = false;
    let generation = 0;

    const resolveAt = (clientX: number, clientY: number): WorkspaceDropTarget | null => {
      const panes = options.resolveCandidates
        ? options.resolveCandidates()
        : collectDomDropPaneCandidates(view.document);
      const viewport =
        view.innerWidth > 0 && view.innerHeight > 0
          ? { width: view.innerWidth, height: view.innerHeight }
          : undefined;
      return resolveWorkspaceDropTarget({
        clientX,
        clientY,
        panes,
        dockedRightPaneCount: options.dockedRightPaneCount(),
        payload,
        viewport,
      });
    };

    const finish = (commit: boolean, clientX: number, clientY: number): void => {
      const wasActivated = activated;
      const gen = generation;
      const currentTarget = wasActivated ? resolveAt(clientX, clientY) : null;
      cleanupActive();
      if (wasActivated) {
        endWebViewDragFreeze(gen);
        setDragState(null);
        if (commit && currentTarget) {
          options.onDrop(payload, currentTarget);
        } else {
          options.onCancel?.(payload);
        }
      }
    };

    const handlePointerMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!activated) {
        if (Math.hypot(dx, dy) < DRAG_ACTIVATION_PX) return;
        activated = true;
        try {
          captureTarget?.setPointerCapture(pointerId);
        } catch {
          // Synthetic/detached pointer events in tests may not support capture.
        }
        generation = beginWebViewDragFreeze({ force: options.forceFreeze });
      }
      moveEvent.preventDefault();
      const target = resolveAt(moveEvent.clientX, moveEvent.clientY);
      setDragState({
        payload,
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
        target,
        generation,
      });
    };

    const handlePointerUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return;
      finish(true, upEvent.clientX, upEvent.clientY);
    };

    const handlePointerCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return;
      finish(false, cancelEvent.clientX, cancelEvent.clientY);
    };

    const handleLostCapture = (lostEvent: Event): void => {
      if (lostEvent instanceof PointerEvent && lostEvent.pointerId !== pointerId) return;
      if (activated) {
        finish(false, -1, -1);
      }
    };

    const handleKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        finish(false, -1, -1);
      }
    };

    view.addEventListener('pointermove', handlePointerMove, { passive: false });
    view.addEventListener('pointerup', handlePointerUp);
    view.addEventListener('pointercancel', handlePointerCancel);
    view.addEventListener('keydown', handleKeyDown, { capture: true });
    captureTarget?.addEventListener('lostpointercapture', handleLostCapture);

    activeCleanup = () => {
      view.removeEventListener('pointermove', handlePointerMove);
      view.removeEventListener('pointerup', handlePointerUp);
      view.removeEventListener('pointercancel', handlePointerCancel);
      view.removeEventListener('keydown', handleKeyDown, { capture: true });
      captureTarget?.removeEventListener('lostpointercapture', handleLostCapture);
      try {
        if (captureTarget?.hasPointerCapture?.(pointerId)) {
          captureTarget.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors when element detached.
      }
    };
  };

  return {
    state: dragState,
    startPointerDrag,
    cancel,
    dispose: () => {
      cancel();
    },
  };
}

/** Props for {@link WorkspaceDragOverlay}. */
export interface WorkspaceDragOverlayProps {
  readonly state: WorkspaceDragState | null;
}

/**
 * Translucent half-area drop-zone highlight overlay rendered in SolidJS DOM above frozen WebView2 panes.
 * Uses unitless CSS custom properties (`--ura-drop-x`, `--ura-drop-y`, `--ura-drop-w`, `--ura-drop-h`)
 * styled by `.ura-drop-zone-overlay` in `styles/workspace-overlays.css` (zero raw hex/px literals in `.tsx`).
 */
export function WorkspaceDragOverlay(props: WorkspaceDragOverlayProps): JSX.Element {
  return (
    <Show when={props.state?.target}>
      {(target) => (
        <div
          data-workspace-drop-overlay="true"
          data-drop-zone={target().zone}
          data-drop-pane-id={target().paneId}
          aria-hidden="true"
          style={{
            '--ura-drop-x': String(Math.round(target().highlightRect.left)),
            '--ura-drop-y': String(Math.round(target().highlightRect.top)),
            '--ura-drop-w': String(Math.round(target().highlightRect.width)),
            '--ura-drop-h': String(Math.round(target().highlightRect.height)),
          }}
          class={cn(
            'ura-drop-zone-overlay pointer-events-none rounded-floating border border-solid border-accent-solid',
          )}
        />
      )}
    </Show>
  );
}
