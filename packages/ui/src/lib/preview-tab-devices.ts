import {
  type DeviceSnapshot,
  type DeviceState,
  type DeviceStateChanged,
  RESPONSIVE_DEVICE,
  RESPONSIVE_DEVICE_ID,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { PreviewIpcPort } from './preview-ipc';
import { createSyncedSignal } from './sync-signal';

interface TabDevice {
  /** What the host last confirmed. */
  readonly device: DeviceState | null;
  readonly revision: number;
  /** The confirmed device is the user's own pick, not an agent's. */
  readonly byUser: boolean;
  /** The user's newest pick while the host has not answered yet. */
  readonly wanted?: { readonly device: DeviceState | null };
  readonly failed?: boolean;
}

const UNTOUCHED: TabDevice = { device: null, revision: 0, byUser: false };

const shownIn = (entry: TabDevice): DeviceState | null =>
  entry.wanted ? entry.wanted.device : entry.device;

/**
 * @primitive createPreviewTabDevices
 * @invariants
 * - Mirrors the host's device store per tab; the host stays the only writer of emulation.
 * - Shows the user's pick at once, then whatever the host confirmed with the newest revision.
 *   An older reply or event never replaces a newer one.
 * - Sends only what the user picked. It never sends a state again by itself, so it cannot undo an
 *   agent's change; the host re-applies after resizes, tab switches and hides.
 * @consumers `createPreviewTabSession`
 */
export function createPreviewTabDevices(options: {
  readonly ipc: Pick<PreviewIpcPort, 'getDevice' | 'setDevice'>;
  readonly activeTabId: Accessor<string | null>;
  readonly isOpen: (tabId: string) => boolean;
  /** Settles once the host has the newest pane bounds. */
  readonly boundsSettled: () => Promise<void>;
  /** The device of a tab changed on screen. */
  readonly onApplied: (tabId: string) => void;
}) {
  const [entries, setEntries] = createSyncedSignal<ReadonlyMap<string, TabDevice>>(new Map());
  /** Picked while no tab was open: the next tab the user opens gets it. */
  const [unplaced, setUnplaced] = createSyncedSignal<DeviceState | null>(null);
  const sending = new Set<string>();

  const entryOf = (tabId: string): TabDevice => entries().get(tabId) ?? UNTOUCHED;
  const update = (tabId: string, change: Partial<TabDevice>): void => {
    setEntries((current) =>
      new Map(current).set(tabId, { ...(current.get(tabId) ?? UNTOUCHED), ...change }),
    );
  };

  function confirm(tabId: string, state: Omit<DeviceSnapshot, 'accepted'>, byUser: boolean): void {
    if (state.revision <= entryOf(tabId).revision) return;
    update(tabId, { device: state.device, revision: state.revision, byUser });
  }

  async function send(tabId: string): Promise<void> {
    if (sending.has(tabId)) return;
    sending.add(tabId);
    try {
      for (;;) {
        // Only the newest pick matters: picks made while one is applied are skipped over.
        const { wanted } = entryOf(tabId);
        if (!wanted) return;
        let failed = false;
        try {
          await options.boundsSettled();
          const reply = await options.ipc.setDevice?.(tabId, wanted.device);
          if (reply) confirm(tabId, reply, true);
        } catch {
          failed = true;
        }
        if (!options.isOpen(tabId)) {
          forget(tabId);
          return;
        }
        if (entryOf(tabId).wanted !== wanted) continue;
        update(tabId, { wanted: undefined, failed });
        if (!failed) options.onApplied(tabId);
      }
    } finally {
      sending.delete(tabId);
    }
  }

  function setFor(tabId: string, device: DeviceState | null): void {
    if (!options.ipc.setDevice) return;
    update(tabId, { wanted: { device } });
    void send(tabId);
  }

  function forget(tabId: string): void {
    if (!entries().has(tabId)) return;
    setEntries((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
  }

  return {
    /** Device of the selected tab; `null` without an override. */
    device: (): DeviceState | null => {
      const tabId = options.activeTabId();
      return tabId === null ? unplaced() : shownIn(entryOf(tabId));
    },
    /** The selected tab's last pick could not be applied; the host kept the device before it. */
    failed: (): boolean => {
      const tabId = options.activeTabId();
      return tabId !== null && entryOf(tabId).failed === true;
    },
    /** The user's pick for the selected tab. */
    pick(next: DeviceState | null): void {
      // Responsive without touch is the pane as it is: no override at all.
      const device = next && next.presetId === RESPONSIVE_DEVICE_ID && !next.hasTouch ? null : next;
      const tabId = options.activeTabId();
      if (tabId === null) setUnplaced(device);
      else setFor(tabId, device);
    },
    /** Gives a tab the user just opened the device picked before it, or that of a crashed tab. */
    place(tabId: string, inherited?: DeviceState | null): void {
      const device = inherited ?? unplaced();
      if (unplaced()) setUnplaced(null);
      if (device) setFor(tabId, device);
    },
    /** The user's own device of a tab; an agent's is left out. */
    userDevice(tabId: string): DeviceState | null {
      const entry = entryOf(tabId);
      return entry.wanted || entry.byUser ? shownIn(entry) : null;
    },
    /** Reads what the host has for a tab that was open before this session. */
    async load(tabId: string): Promise<void> {
      const state = await options.ipc.getDevice?.(tabId).catch(() => undefined);
      if (state && options.isOpen(tabId)) confirm(tabId, state, false);
    },
    onChanged({ tabId, ...state }: DeviceStateChanged): void {
      const before = entryOf(tabId).revision;
      confirm(tabId, state, false);
      if (entryOf(tabId).revision !== before && options.isOpen(tabId)) options.onApplied(tabId);
    },
    forget,
    clear(): void {
      setEntries(new Map());
      setUnplaced(null);
    },
  };
}

/** What the toolbar shows for "no override". */
export const shownDevice = (device: DeviceState | null): DeviceState => device ?? RESPONSIVE_DEVICE;
