import { afterEach, describe, expect, it } from 'bun:test';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { DetachedPaneShell } from '../src/DetachedPaneShell';
import {
  type DetachedPaneIpcPort,
  performAckBeforeCloseReattach,
  type ReattachAckPayload,
  type ReattachRequestPayload,
} from '../src/lib/detached-pane';
import {
  collectSecondaryOpenSessionIds,
  createBottomDrawerController,
  MAIN_PANE_UNSUPPORTED_KINDS,
  PANE_BOUND_KINDS,
  planWorkspaceDrop,
  reorderTabList,
  resolveReattachTargetPaneId,
  resolveSidebarSessionClick,
  SPAWN_MENU_HIDDEN_KINDS,
} from '../src/lib/workspace-panes';
import {
  addColumnWeight,
  beginWebViewDragFreeze,
  clampColumnWeightsToMinWidths,
  createWorkspaceDragController,
  DETACHED_PANE_POLICY,
  type DropPaneCandidate,
  endWebViewDragFreeze,
  isWebViewDragFreezeActive,
  MAIN_COLUMN_MIN_WIDTH_PX,
  normalizeColumnWeights,
  PaneContainer,
  PRIMARY_PANE_POLICY,
  RIGHT_COLUMN_MIN_WIDTH_PX,
  removeColumnWeight,
  resetWebViewDragFreeze,
  resizeAdjacentColumns,
  resizeMainColumn,
  resolveWorkspaceDropTarget,
} from '../src/primitives';
import { createPaneRegistry } from '../src/registries/paneRegistry';

function clickEl(el: HTMLElement): void {
  el.click();
  flush();
}

function makeTestRegistry() {
  return createPaneRegistry([
    {
      kind: 'chat',
      label: 'Chat',
      allowMultiple: true,
      heavy: false,
      component: (p) => <div data-testid={`chat-${p.tabId}`}>Chat {p.tabId}</div>,
    },
    {
      kind: 'terminal',
      label: 'Terminal',
      allowMultiple: true,
      heavy: false,
      component: (p) => <div data-testid={`term-${p.tabId}`}>Terminal {p.tabId}</div>,
      headerActions: () => <span data-testid="term-header-actions">actions</span>,
      floatingAccessory: () => <span data-testid="term-floating">keys</span>,
    },
    {
      kind: 'browser',
      label: 'Browser',
      allowMultiple: true,
      heavy: false,
      component: (p) => <div data-testid={`browser-${p.tabId}`}>Browser {p.tabId}</div>,
    },
  ]);
}

function sum(values: readonly number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}

describe('unified pane workspace', () => {
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.innerHTML = '';
    resetWebViewDragFreeze();
  });

  describe('proportional columnWeights scaling', () => {
    it('scales Main + Right columns proportionally from 1 -> 2 -> 3 and back to 1', () => {
      const stageWidth = 1400;
      const w1 = normalizeColumnWeights([1]);
      expect(w1).toEqual([1]);

      const w2 = addColumnWeight(w1, { stageWidthPx: stageWidth });
      expect(w2.length).toBe(2);
      expect(Math.abs(sum(w2) - 1)).toBeLessThan(1e-3);
      expect((w2[0] ?? 0) * stageWidth).toBeGreaterThanOrEqual(MAIN_COLUMN_MIN_WIDTH_PX - 1);
      expect((w2[1] ?? 0) * stageWidth).toBeGreaterThanOrEqual(RIGHT_COLUMN_MIN_WIDTH_PX - 1);

      const w3 = addColumnWeight(w2, { stageWidthPx: stageWidth });
      expect(w3.length).toBe(3);
      expect(Math.abs(sum(w3) - 1)).toBeLessThan(1e-3);
      // Both Main and existing Right column scaled down proportionally.
      expect(w3[0] ?? 1).toBeLessThan(w2[0] ?? 0);
      expect(w3[1] ?? 1).toBeLessThan(w2[1] ?? 0);

      // Cannot exceed 3 docked columns.
      const w3Again = addColumnWeight(w3, { stageWidthPx: stageWidth });
      expect(w3Again.length).toBe(3);

      // Removing a right column re-normalizes remaining columns proportionally back to 1.0.
      const backTo2 = removeColumnWeight(w3, 2, stageWidth);
      expect(backTo2.length).toBe(2);
      expect(Math.abs(sum(backTo2) - 1)).toBeLessThan(1e-3);

      const backTo1 = removeColumnWeight(backTo2, 1, stageWidth);
      expect(backTo1).toEqual([1]);
    });

    it('resizes Main against the whole right group, keeping the right columns proportional', () => {
      const stageWidth = 2000;
      const grown = resizeMainColumn([1 / 3, 1 / 3, 1 / 3], 0.9, stageWidth);
      // Main can grow until both right columns sit at their 260px minimum, not just the first one.
      expect(grown[0]).toBeCloseTo(1 - (2 * RIGHT_COLUMN_MIN_WIDTH_PX) / stageWidth, 3);
      expect(grown[1]).toBeCloseTo(grown[2] ?? 0, 3);
      const shrunk = resizeMainColumn([0.5, 0.3, 0.2], 0.4, stageWidth);
      expect(shrunk[0]).toBeCloseTo(0.4, 3);
      expect((shrunk[1] ?? 0) / (shrunk[2] ?? 1)).toBeCloseTo(1.5, 2);
      expect(resizeMainColumn([0.5, 0.5], 0.01, stageWidth)[0]).toBeCloseTo(
        MAIN_COLUMN_MIN_WIDTH_PX / stageWidth,
        3,
      );
    });

    it('clamps Main to 380px and Right columns to 260px minimum widths', () => {
      const stageWidth = 1000;
      const clamped = clampColumnWeightsToMinWidths([0.1, 0.8, 0.1], stageWidth);
      expect((clamped[0] ?? 0) * stageWidth).toBeGreaterThanOrEqual(MAIN_COLUMN_MIN_WIDTH_PX - 1);
      expect((clamped[1] ?? 0) * stageWidth).toBeGreaterThanOrEqual(RIGHT_COLUMN_MIN_WIDTH_PX - 1);
      expect((clamped[2] ?? 0) * stageWidth).toBeGreaterThanOrEqual(RIGHT_COLUMN_MIN_WIDTH_PX - 1);
      expect(Math.abs(sum(clamped) - 1)).toBeLessThan(1e-3);

      // Resizing divider 0 cannot push Main below 380px.
      const resized = resizeAdjacentColumns([0.5, 0.25, 0.25], 0, 0.05, stageWidth);
      expect((resized[0] ?? 0) * stageWidth).toBeGreaterThanOrEqual(MAIN_COLUMN_MIN_WIDTH_PX - 1);
      expect(resized[2]).toBeCloseTo(0.25, 3);
    });
  });

  describe('strict MAX_RIGHT_PANES = 2, 1D horizontal drop zones, and bottom-tray isolation', () => {
    const mainCandidate: DropPaneCandidate = {
      paneId: 'main',
      role: 'primary',
      rect: { left: 0, top: 0, width: 600, height: 800 },
      tabBarRect: { left: 0, top: 0, width: 600, height: 36 },
    };
    const right1Candidate: DropPaneCandidate = {
      paneId: 'primary',
      role: 'auxiliary',
      rect: { left: 600, top: 0, width: 400, height: 800 },
      tabBarRect: { left: 600, top: 0, width: 400, height: 36 },
    };
    const bottomCandidate: DropPaneCandidate = {
      paneId: 'bottom',
      role: 'bottom',
      rect: { left: 0, top: 560, width: 600, height: 240 },
      tabBarRect: { left: 0, top: 560, width: 600, height: 36 },
      tabRects: [
        { id: 'terminal-main', rect: { left: 0, top: 560, width: 120, height: 36 } },
        { id: 'bottom-tab-2', rect: { left: 120, top: 560, width: 120, height: 36 } },
      ],
    };

    it('allows right-edge horizontal split when dockedRightPaneCount < 2 and produces NO bottom-split drop zones', () => {
      // Right 25% of Main when 0 right panes -> split-right
      const mainRight = resolveWorkspaceDropTarget({
        clientX: 560,
        clientY: 400,
        panes: [mainCandidate],
        dockedRightPaneCount: 0,
      });
      expect(mainRight?.zone).toBe('split-right');
      expect(mainRight?.highlightRect.width).toBe(300);

      // Bottom 25% of Main (not right edge) -> center only (NO bottom-split drop zone)
      const mainBottom = resolveWorkspaceDropTarget({
        clientX: 300,
        clientY: 750,
        panes: [mainCandidate],
        dockedRightPaneCount: 0,
        payload: { type: 'tab', tabId: 'g1', sourcePaneId: 'primary' },
      });
      expect(mainBottom?.zone).toBe('center');

      // Bottom 25% of Right Pane when 1 right pane -> center only (NO vertical right split)
      const rightBottom = resolveWorkspaceDropTarget({
        clientX: 700,
        clientY: 750,
        panes: [mainCandidate, right1Candidate],
        dockedRightPaneCount: 1,
        payload: { type: 'session', sessionId: 'thread-2' },
      });
      expect(rightBottom?.zone).toBe('center');
    });

    it('blocks workspace tabs and sidebar sessions from dropping into BottomDrawerHost', () => {
      const workspaceTabOverBottom = resolveWorkspaceDropTarget({
        clientX: 200,
        clientY: 650,
        panes: [mainCandidate, bottomCandidate],
        dockedRightPaneCount: 0,
        payload: { type: 'tab', tabId: 'g1', sourcePaneId: 'primary' },
      });
      expect(workspaceTabOverBottom).toBeNull();

      const sessionOverBottom = resolveWorkspaceDropTarget({
        clientX: 200,
        clientY: 575,
        panes: [mainCandidate, bottomCandidate],
        dockedRightPaneCount: 0,
        payload: { type: 'session', sessionId: 'thread-5' },
      });
      expect(sessionOverBottom).toBeNull();
    });

    it('confines bottom-tray terminal tab drags to intra-bar reordering (cannot escape into Main or Right panes)', () => {
      // Hovering inside bottom tray tab bar -> tab-bar reorder target
      const reorderTarget = resolveWorkspaceDropTarget({
        clientX: 220,
        clientY: 575,
        panes: [mainCandidate, right1Candidate, bottomCandidate],
        dockedRightPaneCount: 1,
        payload: { type: 'tab', tabId: 'terminal-main', sourcePaneId: 'bottom' },
      });
      expect(reorderTarget?.paneId).toBe('bottom');
      expect(reorderTarget?.role).toBe('bottom');
      expect(reorderTarget?.zone).toBe('tab-bar');
      expect(reorderTarget?.insertIndex).toBe(2);

      // Hovering over Main or Right pane while dragging a bottom terminal tab -> null (no escape)
      const overMain = resolveWorkspaceDropTarget({
        clientX: 300,
        clientY: 200,
        panes: [mainCandidate, right1Candidate, bottomCandidate],
        dockedRightPaneCount: 1,
        payload: { type: 'tab', tabId: 'terminal-main', sourcePaneId: 'bottom' },
      });
      expect(overMain).toBeNull();

      const overRight = resolveWorkspaceDropTarget({
        clientX: 800,
        clientY: 200,
        panes: [mainCandidate, right1Candidate, bottomCandidate],
        dockedRightPaneCount: 1,
        payload: { type: 'tab', tabId: 'terminal-main', sourcePaneId: 'bottom' },
      });
      expect(overRight).toBeNull();
    });

    it('disables right-edge split when 2 right panes are already docked so no 4th pane can spawn', () => {
      const rightEdgeAtCap = resolveWorkspaceDropTarget({
        clientX: 980,
        clientY: 400,
        panes: [mainCandidate, right1Candidate],
        dockedRightPaneCount: 2,
      });
      expect(rightEdgeAtCap?.zone).toBe('center');

      // Tab-bar drops remain enabled at cap.
      const tabBarAtCap = resolveWorkspaceDropTarget({
        clientX: 700,
        clientY: 18,
        panes: [mainCandidate, right1Candidate],
        dockedRightPaneCount: 2,
      });
      expect(tabBarAtCap?.zone).toBe('tab-bar');
    });

    it('returns null outside viewport (never triggers accidental window detach)', () => {
      const outside = resolveWorkspaceDropTarget({
        clientX: -20,
        clientY: 400,
        panes: [mainCandidate],
        dockedRightPaneCount: 0,
        viewport: { width: 1200, height: 800 },
      });
      expect(outside).toBeNull();
    });

    it('never spawns a 4th docked pane on re-attach (always targets existing docked pane)', () => {
      expect(resolveReattachTargetPaneId('secondary', ['main', 'primary', 'secondary'])).toBe(
        'secondary',
      );
      expect(resolveReattachTargetPaneId('gone-pane', ['main', 'primary'])).toBe('main');
    });
  });

  describe('PaneSlotPolicy, DetachedPaneShell, and Ack-Before-Close re-attach', () => {
    it('hides Main tab bar on single chat tab and reveals it when a 2nd or non-chat tab opens', () => {
      const registry = makeTestRegistry();
      const root = document.createElement('div');
      document.body.appendChild(root);

      dispose = render(
        () => (
          <PaneContainer
            pane={{ id: 'main', activeTabId: 'c1', tabs: [{ id: 'c1', kind: 'chat' }] }}
            registry={registry}
            policy={PRIMARY_PANE_POLICY}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        ),
        root,
      );
      flush();
      expect(root.querySelector('[data-pane-tab-bar="true"]')).toBeNull();

      dispose();
      dispose = render(
        () => (
          <PaneContainer
            pane={{
              id: 'main',
              activeTabId: 'c1',
              tabs: [
                { id: 'c1', kind: 'chat' },
                { id: 't1', kind: 'terminal' },
              ],
            }}
            registry={registry}
            policy={PRIMARY_PANE_POLICY}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        ),
        root,
      );
      flush();
      expect(root.querySelector('[data-pane-tab-bar="true"]')).not.toBeNull();
    });

    it('enforces detached policy (no split actions, multi-tab + spawn, ack-before-close re-attach)', async () => {
      const registry = makeTestRegistry();
      const events: string[] = [];
      let ackListener: ((ack: ReattachAckPayload) => void) | null = null;
      let lastRequest: ReattachRequestPayload | null = null;

      const fakeIpc: DetachedPaneIpcPort = {
        spawnDetachedWindow: async () => 'detached-pane-1',
        getDetachedPayload: async () => null,
        requestReattach: async (payload) => {
          events.push('request');
          lastRequest = payload;
        },
        acknowledgeReattach: async () => {},
        closeDetachedWindow: async () => {
          events.push('close');
        },
        listenReattachRequest: async () => () => {},
        listenReattachAck: async (handler) => {
          ackListener = handler;
          return () => {
            ackListener = null;
          };
        },
      };

      const root = document.createElement('div');
      document.body.appendChild(root);
      dispose = render(
        () => (
          <DetachedPaneShell
            windowLabel="detached-pane-1"
            initialTabs={[{ id: 'tab-a', kind: 'terminal', title: 'Shell' }]}
            initialActiveTabId="tab-a"
            registry={registry}
            ipc={fakeIpc}
          />
        ),
        root,
      );
      flush();

      // Detached policy disables split actions and exposes Re-attach button.
      expect(DETACHED_PANE_POLICY.canSplit).toBe(false);
      expect(DETACHED_PANE_POLICY.canDetach).toBe(false);
      expect(root.querySelector('[data-reattach-window-trigger="true"]')).not.toBeNull();
      expect(root.querySelector('[data-split-right-trigger="true"]')).toBeNull();

      // Multi-tab creation via + works inside detached window.
      const addBtn = root.querySelector('[data-pane-add-trigger="true"]') as HTMLButtonElement;
      expect(addBtn).not.toBeNull();
      clickEl(addBtn);
      const browserItem = Array.from(root.querySelectorAll('[role="menuitem"]')).find((el) =>
        el.textContent?.includes('Browser'),
      ) as HTMLButtonElement | undefined;
      expect(browserItem).toBeDefined();
      if (browserItem) clickEl(browserItem);
      expect(root.querySelectorAll('[data-pane-tab]').length).toBe(2);

      // Ack-Before-Close: window does NOT close until main ack arrives.
      const reattachPromise = performAckBeforeCloseReattach({
        ipc: fakeIpc,
        windowLabel: 'detached-pane-1',
        tabs: [{ id: 'tab-a', kind: 'terminal', title: 'Shell' }],
        activeTabId: 'tab-a',
        timeoutMs: 2000,
      });

      // The ack listener is registered before the request goes out, so give both awaits a few microtasks.
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(events).toEqual(['request']);
      expect(lastRequest).not.toBeNull();

      // Now send main-window acknowledgement.
      const sendAck = ackListener as ((ack: ReattachAckPayload) => void) | null;
      const capturedReq = lastRequest as ReattachRequestPayload | null;
      if (!capturedReq) throw new Error('expected reattach request');
      sendAck?.({
        requestId: capturedReq.requestId,
        windowLabel: 'detached-pane-1',
        ok: true,
        targetPaneId: 'main',
      });

      const result = await reattachPromise;
      expect(result.ok).toBe(true);
      expect(result.targetPaneId).toBe('main');
      expect(events).toEqual(['request', 'close']);
    });
  });

  describe('dedicated bottom terminal tray single-height toggle', () => {
    it('toggles open/closed cleanly using its single persisted height while keeping terminal tabs warm', () => {
      const persisted: number[] = [];
      const ctrl = createBottomDrawerController({
        initialHeightPx: 230,
        onPersistHeight: (px) => persisted.push(px),
      });

      expect(ctrl.open()).toBe(false);
      expect(ctrl.heightPx()).toBe(230);

      // 1. Closed -> open at single persisted height, revealing kept-alive terminal tab.
      ctrl.toggleTerminalButton(800);
      expect(ctrl.open()).toBe(true);
      expect(ctrl.heightPx()).toBe(230);
      expect(ctrl.activeTab()?.kind).toBe('terminal');

      // 2. Manual drag-resize updates and persists the single height.
      ctrl.resizeHeight(310, true, 800);
      expect(ctrl.heightPx()).toBe(310);
      expect(persisted).toEqual([310]);

      // 3. Toggle while open collapses cleanly while keeping terminal tab warm in keep-alive.
      ctrl.toggleTerminalButton(800);
      expect(ctrl.open()).toBe(false);
      expect(ctrl.tabs().some((t) => t.kind === 'terminal')).toBe(true);

      // 4. Toggle again re-opens at the single persisted height (310px).
      ctrl.toggleTerminalButton(800);
      expect(ctrl.open()).toBe(true);
      expect(ctrl.heightPx()).toBe(310);

      // 5. Closing the last tab collapses; toggling open spawns a fresh terminal tab at persisted height.
      ctrl.closeTab('terminal-main');
      expect(ctrl.open()).toBe(false);
      expect(ctrl.tabs().length).toBe(0);
      ctrl.toggleTerminalButton(800);
      expect(ctrl.open()).toBe(true);
      expect(ctrl.tabs().length).toBe(1);
      expect(ctrl.activeTab()?.kind).toBe('terminal');
      expect(ctrl.heightPx()).toBe(310);
    });
  });

  describe('WorkspaceDragController & monotonic dragGeneration WebView2 freeze', () => {
    it('freezes WebView2 on dragstart, ignores stale generations, and cancels cleanly on Escape', () => {
      const gen1 = beginWebViewDragFreeze({ force: true });
      expect(isWebViewDragFreezeActive()).toBe(true);

      const gen2 = beginWebViewDragFreeze({ force: true });
      expect(gen2).toBeGreaterThan(gen1);
      // Stale generation cannot unfreeze newer drag.
      endWebViewDragFreeze(gen1);
      expect(isWebViewDragFreezeActive()).toBe(true);

      endWebViewDragFreeze(gen2);
      expect(isWebViewDragFreezeActive()).toBe(false);

      let dropped = false;
      let cancelled = false;
      const controller = createWorkspaceDragController({
        dockedRightPaneCount: () => 0,
        forceFreeze: true,
        resolveCandidates: () => [
          {
            paneId: 'main',
            role: 'primary',
            rect: { left: 0, top: 0, width: 800, height: 600 },
          },
        ],
        onDrop: () => {
          dropped = true;
        },
        onCancel: () => {
          cancelled = true;
        },
      });

      const el = document.createElement('button');
      document.body.appendChild(el);
      controller.startPointerDrag(
        { type: 'tab', tabId: 't1', sourcePaneId: 'main' },
        new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { pointerId: 1, clientX: 140, clientY: 100 }),
      );
      expect(controller.state()).not.toBeNull();
      expect(isWebViewDragFreezeActive()).toBe(true);

      // Escape cancels drag cleanly and restores WebView2.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(controller.state()).toBeNull();
      expect(isWebViewDragFreezeActive()).toBe(false);
      expect(dropped).toBe(false);
      expect(cancelled).toBe(true);
      controller.dispose();
    });
  });

  describe('planWorkspaceDrop: rejections happen before a tab leaves its pane', () => {
    const tab = (sourcePaneId: string) => ({ type: 'tab', tabId: 't1', sourcePaneId }) as const;
    const base = { rightPaneCount: 0, maxRightPanes: 2 } as const;

    it('rejects right-edge splits past the right-pane cap instead of dropping the tab', () => {
      expect(
        planWorkspaceDrop({
          ...base,
          rightPaneCount: 2,
          payload: tab('main'),
          target: { paneId: 'primary', zone: 'split-right' },
          movedKind: 'terminal',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          rightPaneCount: 1,
          payload: tab('main'),
          target: { paneId: 'primary', zone: 'split-right' },
          movedKind: 'git',
        }),
      ).toEqual({ kind: 'move', destination: 'split-right', paneId: 'primary' });
    });

    it('keeps chat tabs in Main and turns a workspace session drop into a thread switch', () => {
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('main'),
          target: { paneId: 'primary', zone: 'center' },
          movedKind: 'chat',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('main'),
          target: { paneId: 'main', zone: 'split-right' },
          movedKind: 'chat',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: { type: 'session', sessionId: 'thread-9' },
          target: { paneId: 'primary', zone: 'center' },
          movedKind: undefined,
        }),
      ).toEqual({ kind: 'select-thread', threadId: 'thread-9' });
    });

    it('isolates the bottom terminal tray: intra-bar reorder works, entering or escaping is rejected', () => {
      // Intra-bar reorder inside bottom tray -> allowed
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('bottom'),
          target: { paneId: 'bottom', zone: 'tab-bar', insertIndex: 0 },
          movedKind: 'terminal',
        }),
      ).toEqual({ kind: 'reorder', paneId: 'bottom', insertIndex: 0 });
      // Bottom terminal tab trying to escape to Main or Right pane -> rejected
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('bottom'),
          target: { paneId: 'main', zone: 'center' },
          movedKind: 'terminal',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('bottom'),
          target: { paneId: 'primary', zone: 'split-right' },
          movedKind: 'terminal',
        }),
      ).toEqual({ kind: 'reject' });
      // Workspace tab or sidebar session trying to enter bottom tray -> rejected
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('primary'),
          target: { paneId: 'bottom', zone: 'center' },
          movedKind: 'git',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: { type: 'session', sessionId: 'thread-9' },
          target: { paneId: 'bottom', zone: 'center' },
          movedKind: undefined,
        }),
      ).toEqual({ kind: 'reject' });
    });

    it('ignores same-pane center drops and vanished tabs, and routes cross-pane drops between workspace panes', () => {
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('primary'),
          target: { paneId: 'primary', zone: 'center' },
          movedKind: 'git',
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('main'),
          target: { paneId: 'primary', zone: 'center' },
          movedKind: undefined,
        }),
      ).toEqual({ kind: 'reject' });
      expect(
        planWorkspaceDrop({
          ...base,
          payload: tab('primary'),
          target: { paneId: 'main', zone: 'center' },
          movedKind: 'git',
        }),
      ).toEqual({ kind: 'move', destination: 'pane', paneId: 'main' });
    });

    it('keeps pane-bound kinds (terminal, browser) in their own pane so their live state survives', () => {
      expect([...PANE_BOUND_KINDS].sort()).toEqual(['browser', 'preview', 'terminal']);
      for (const movedKind of ['terminal', 'preview', 'browser'] as const) {
        for (const target of [
          { paneId: 'main', zone: 'center' as const },
          { paneId: 'secondary', zone: 'tab-bar' as const, insertIndex: 0 },
          { paneId: 'primary', zone: 'split-right' as const },
        ]) {
          expect(
            planWorkspaceDrop({ ...base, payload: tab('primary'), target, movedKind }),
          ).toEqual({ kind: 'reject' });
        }
        expect(
          planWorkspaceDrop({
            ...base,
            payload: tab('primary'),
            target: { paneId: 'primary', zone: 'tab-bar', insertIndex: 0 },
            movedKind,
          }),
        ).toEqual({ kind: 'reorder', paneId: 'primary', insertIndex: 0 });
      }
    });
  });

  describe('reorderTabList and spawn menu filtering', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    it('moves by pre-move insert index and returns the same array for no-ops', () => {
      expect(reorderTabList(list, 'a', 3).map((t) => t.id)).toEqual(['b', 'c', 'a']);
      expect(reorderTabList(list, 'c', 0).map((t) => t.id)).toEqual(['c', 'a', 'b']);
      expect(reorderTabList(list, 'b', 1)).toBe(list);
      expect(reorderTabList(list, 'b', 2)).toBe(list);
      expect(reorderTabList(list, 'missing', 0)).toBe(list);
    });

    it('hides the mirror-only chat tab and the duplicate browser entry from + menus', () => {
      expect(SPAWN_MENU_HIDDEN_KINDS.has('chat')).toBe(true);
      expect(SPAWN_MENU_HIDDEN_KINDS.has('browser')).toBe(true);
      expect(SPAWN_MENU_HIDDEN_KINDS.has('preview')).toBe(false);
      expect(SPAWN_MENU_HIDDEN_KINDS.has('terminal')).toBe(false);
      // Main has no browser tab session, so it never offers browser views.
      expect(MAIN_PANE_UNSUPPORTED_KINDS.has('preview')).toBe(true);
      expect(MAIN_PANE_UNSUPPORTED_KINDS.has('browser')).toBe(true);
      expect(MAIN_PANE_UNSUPPORTED_KINDS.has('terminal')).toBe(false);
    });

    it('bottom drawer controller reorders its terminal tabs', () => {
      const ctrl = createBottomDrawerController();
      const secondId = ctrl.spawnTab('terminal', 'Terminal 2');
      ctrl.reorderTab('terminal-main', 2);
      expect(ctrl.tabs().map((t) => t.id)).toEqual([secondId, 'terminal-main']);
    });
  });

  describe('ack-before-close never misses an immediate ack', () => {
    it('subscribes before requesting, so a synchronous ack still closes the window', async () => {
      const events: string[] = [];
      let ackHandler: ((ack: ReattachAckPayload) => void) | null = null;
      const ipc: DetachedPaneIpcPort = {
        spawnDetachedWindow: async () => 'detached-pane-7',
        getDetachedPayload: async () => null,
        // Main answers inside the request call: before the fix the listener was not attached yet.
        requestReattach: async (payload) => {
          events.push('request');
          ackHandler?.({
            requestId: payload.requestId,
            windowLabel: payload.windowLabel,
            ok: true,
          });
        },
        acknowledgeReattach: async () => {},
        closeDetachedWindow: async () => {
          events.push('close');
        },
        listenReattachRequest: async () => () => {},
        listenReattachAck: async (handler) => {
          await Promise.resolve();
          ackHandler = handler;
          return () => {
            ackHandler = null;
          };
        },
      };
      const result = await performAckBeforeCloseReattach({
        ipc,
        windowLabel: 'detached-pane-7',
        tabs: [{ id: 'x', kind: 'git' }],
        activeTabId: 'x',
        timeoutMs: 50,
      });
      expect(result.ok).toBe(true);
      expect(events).toEqual(['request', 'close']);
      expect(ackHandler).toBeNull();
    });
  });

  describe('sidebar click-to-focus vs secondary open-pane indicators', () => {
    it('focuses an already-open session pane on click, otherwise opens in activePaneId', () => {
      const panes = [
        {
          id: 'main',
          activeTabId: 'm1',
          tabs: [{ id: 'm1', kind: 'chat', meta: { threadId: 'thread-1' } }],
        },
        {
          id: 'primary',
          activeTabId: 'r1',
          tabs: [{ id: 'r1', kind: 'chat', meta: { threadId: 'thread-2' } }],
        },
      ];

      expect(
        resolveSidebarSessionClick({
          sessionId: 'thread-2',
          visiblePanes: panes,
          activePaneId: 'main',
        }),
      ).toEqual({ action: 'focus', paneId: 'primary', tabId: 'r1' });

      expect(
        resolveSidebarSessionClick({
          sessionId: 'thread-3',
          visiblePanes: panes,
          activePaneId: 'primary',
        }),
      ).toEqual({ action: 'open-in-active', paneId: 'primary' });

      const secondary = collectSecondaryOpenSessionIds({
        visiblePanes: panes,
        activePaneId: 'main',
      });
      expect(secondary.has('thread-2')).toBe(true);
      expect(secondary.has('thread-1')).toBe(false);
    });
  });
});
