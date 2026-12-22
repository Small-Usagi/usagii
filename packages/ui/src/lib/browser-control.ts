import type { BrowserControlLeaseState } from '@usagii/shared';
import type { ChatSessionIpc, EngineLinkStatus } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

export type BrowserControlAction = 'take_over' | 'hand_back' | 'stop';

/** Engine link the controller needs; every method is optional so test doubles can omit it. */
export type BrowserControlPort = Pick<
  ChatSessionIpc,
  'getBrowserControl' | 'browserControlAction' | 'subscribeBrowserControl'
> & {
  subscribeEngineStatus?(listener: (status: EngineLinkStatus) => void): () => void;
};

export interface BrowserControl {
  /** The tab's lease while an agent or the user holds it; `undefined` when idle. */
  readonly leaseFor: (tabId: string | null | undefined) => BrowserControlLeaseState | undefined;
  readonly act: (tabId: string, action: BrowserControlAction) => void;
  readonly dispose: () => void;
}

/**
 * Mirrors the engine's browser control leases for the control pill. The engine owns the state: an
 * action changes nothing here until its new lease state arrives, and a lost engine clears it.
 */
export function createBrowserControl(port: BrowserControlPort): BrowserControl {
  const [leases, setLeases] = createSyncedSignal<readonly BrowserControlLeaseState[]>([]);
  let revision = 0;
  let disposed = false;

  const apply = (next: readonly BrowserControlLeaseState[]): void => {
    revision += 1;
    setLeases(next);
  };
  // Each request advances `revision` so a newer request or push supersedes any older in-flight
  // reply, while an older reply landing first cannot invalidate a newer request's reply.
  const settle = (reply?: Promise<{ readonly leases: readonly BrowserControlLeaseState[] }>) => {
    if (!reply) return;
    const asked = ++revision;
    void reply.then(
      (state) => {
        if (!disposed && revision === asked) setLeases(state.leases);
      },
      () => undefined,
    );
  };

  const unsubscribe = port.subscribeBrowserControl?.((state) => {
    if (!disposed) apply(state.leases);
  });
  const unsubscribeStatus = port.subscribeEngineStatus?.((status) => {
    if (disposed) return;
    if (status === 'reconnecting') apply([]);
    else settle(port.getBrowserControl?.());
  });
  settle(port.getBrowserControl?.());

  return {
    leaseFor: (tabId) => leases().find((lease) => lease.tabId === tabId && lease.mode !== 'idle'),
    act: (tabId, action) => settle(port.browserControlAction?.(tabId, action)),
    dispose: () => {
      disposed = true;
      unsubscribe?.();
      unsubscribeStatus?.();
    },
  };
}
