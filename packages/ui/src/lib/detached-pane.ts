import type { PaneTabState } from '../primitives/split-pane/PaneContainer';
import type { PaneKind } from '../registries/paneRegistry';

export const REATTACH_REQUEST_EVENT = 'pane:reattach-request' as const;
export const REATTACH_ACK_EVENT = 'pane:reattach-ack' as const;

/** Serializable tab descriptor transferred across main <-> detached OS windows. */
export interface DetachedTabPayload {
  readonly id: string;
  readonly kind: PaneKind;
  readonly title?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

/** Initial payload loaded by a secondary detached pane window. */
export interface DetachedWindowPayload {
  readonly windowLabel: string;
  readonly tabs: readonly DetachedTabPayload[];
  readonly activeTabId: string | null;
}

/** Re-attach request emitted by a detached window to `main`. */
export interface ReattachRequestPayload {
  readonly requestId: string;
  readonly windowLabel: string;
  readonly tabs: readonly DetachedTabPayload[];
  readonly activeTabId: string | null;
}

/** Acknowledgement emitted by `main` back to the detached window before close. */
export interface ReattachAckPayload {
  readonly requestId: string;
  readonly windowLabel: string;
  readonly ok: boolean;
  readonly targetPaneId?: string | null;
}

/** Injectable IPC port for detaching & re-attaching panes (Tauri v2 or in-memory test double). */
export interface DetachedPaneIpcPort {
  spawnDetachedWindow(input: {
    readonly tabs: readonly DetachedTabPayload[];
    readonly activeTabId: string | null;
    readonly title?: string;
  }): Promise<string>;
  getDetachedPayload(windowLabel: string): Promise<DetachedWindowPayload | null>;
  requestReattach(payload: ReattachRequestPayload): Promise<void>;
  acknowledgeReattach(ack: ReattachAckPayload): Promise<void>;
  closeDetachedWindow(windowLabel: string): Promise<void>;
  listenReattachRequest(handler: (payload: ReattachRequestPayload) => void): Promise<() => void>;
  listenReattachAck(handler: (ack: ReattachAckPayload) => void): Promise<() => void>;
}

/** Serializes live pane tabs for cross-window handoff (preserving threadId, ptyId, or url/title). */
export function serializeTabsForDetach(tabs: readonly PaneTabState[]): DetachedTabPayload[] {
  return tabs.map((tab) => ({
    id: tab.id,
    kind: tab.kind,
    ...(tab.title !== undefined ? { title: tab.title } : {}),
    ...(tab.meta !== undefined ? { meta: { ...tab.meta } } : {}),
  }));
}

/** Creates a Tauri v2 backed {@link DetachedPaneIpcPort}. */
export function createTauriDetachedPaneIpc(
  invokeFn: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
  listenFn?: <T>(event: string, handler: (payload: T) => void) => Promise<() => void>,
): DetachedPaneIpcPort {
  return {
    spawnDetachedWindow: ({ tabs, activeTabId, title }) =>
      invokeFn<string>('pane_detach_spawn', {
        tabs,
        activeTabId,
        title,
      }),
    getDetachedPayload: (windowLabel) =>
      invokeFn<DetachedWindowPayload | null>('pane_detach_get_payload', { windowLabel }),
    requestReattach: (payload) =>
      invokeFn<void>('pane_reattach_request', {
        requestId: payload.requestId,
        windowLabel: payload.windowLabel,
        tabs: payload.tabs,
        activeTabId: payload.activeTabId,
      }),
    acknowledgeReattach: (ack) =>
      invokeFn<void>('pane_reattach_ack', {
        requestId: ack.requestId,
        windowLabel: ack.windowLabel,
        ok: ack.ok,
        targetPaneId: ack.targetPaneId ?? null,
      }),
    closeDetachedWindow: (windowLabel) => invokeFn<void>('pane_detach_close', { windowLabel }),
    listenReattachRequest: async (handler) => {
      if (!listenFn) return () => {};
      return listenFn<ReattachRequestPayload>(REATTACH_REQUEST_EVENT, handler);
    },
    listenReattachAck: async (handler) => {
      if (!listenFn) return () => {};
      return listenFn<ReattachAckPayload>(REATTACH_ACK_EVENT, handler);
    },
  };
}

let reattachSeq = 0;

/**
 * Runs the Ack-Before-Close re-attach handshake from a detached window:
 * 1. Subscribes to `pane:reattach-ack` for a fresh `requestId`.
 * 2. Sends `pane_reattach_request` to `main`.
 * 3. Waits for `ack.ok === true` (with a safety timeout).
 * 4. Only after receiving `ok === true`, closes the detached window.
 */
export async function performAckBeforeCloseReattach(input: {
  readonly ipc: DetachedPaneIpcPort;
  readonly windowLabel: string;
  readonly tabs: readonly PaneTabState[];
  readonly activeTabId: string | null;
  readonly timeoutMs?: number;
}): Promise<{ readonly ok: boolean; readonly targetPaneId?: string | null }> {
  const { ipc, windowLabel, tabs, activeTabId, timeoutMs = 4000 } = input;
  if (tabs.length === 0) {
    await ipc.closeDetachedWindow(windowLabel);
    return { ok: true };
  }
  reattachSeq += 1;
  const requestId = `reattach-${windowLabel}-${Date.now()}-${reattachSeq}`;

  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let resolveAck: (ack: ReattachAckPayload | null) => void = () => {};
    const ackPromise = new Promise<ReattachAckPayload | null>((resolve) => {
      resolveAck = resolve;
    });
    // Subscribe before sending: an ack that beats the listener would be lost, and `main` would already hold
    // the tabs while this window stays open.
    unlisten = await ipc.listenReattachAck((ack) => {
      if (ack.requestId !== requestId || ack.windowLabel !== windowLabel) return;
      resolveAck(ack);
    });
    timer = setTimeout(() => resolveAck(null), timeoutMs);

    await ipc.requestReattach({
      requestId,
      windowLabel,
      tabs: serializeTabsForDetach(tabs),
      activeTabId,
    });

    const ack = await ackPromise;
    if (ack?.ok) {
      await ipc.closeDetachedWindow(windowLabel);
      return { ok: true, targetPaneId: ack.targetPaneId };
    }
    return { ok: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    unlisten?.();
  }
}
