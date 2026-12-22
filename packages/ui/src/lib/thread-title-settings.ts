import type { Accessor } from 'solid-js';
import type { ThreadTitleSettingsIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

export interface ThreadTitleSettingsStore {
  readonly autoGenerate: Accessor<boolean>;
  /** False until the saved value loaded; the switch stays disabled so a default is never written. */
  readonly ready: Accessor<boolean>;
  readonly saveFailed: Accessor<boolean>;
  readonly setAutoGenerate: (enabled: boolean) => Promise<void>;
  readonly load: () => Promise<void>;
}

/**
 * @primitive createThreadTitleSettings
 * @invariants
 * - `autoGenerateThreadTitles` lives in the engine (`titles.settings.*`); nothing is kept locally.
 * - A failed save puts the switch back to the engine's value and sets `saveFailed`.
 * @consumers `AppShell.tsx` (Settings › Appearance)
 */
export function createThreadTitleSettings(ipc: ThreadTitleSettingsIpc): ThreadTitleSettingsStore {
  const [autoGenerate, setLocal] = createSyncedSignal(true);
  const [ready, setReady] = createSyncedSignal(false);
  const [saveFailed, setSaveFailed] = createSyncedSignal(false);
  let saves = 0;

  return {
    autoGenerate,
    ready,
    saveFailed,
    async load() {
      try {
        const saved = await ipc.getThreadTitleSettings();
        if (saves === 0) setLocal(saved.autoGenerateThreadTitles);
        setReady(true);
      } catch {
        // Stays disabled; opening Settings again retries.
      }
    },
    async setAutoGenerate(enabled) {
      if (!ready()) return;
      saves += 1;
      const mine = saves;
      const before = autoGenerate();
      setSaveFailed(false);
      setLocal(enabled);
      try {
        const saved = await ipc.setThreadTitleSettings({ autoGenerateThreadTitles: enabled });
        if (mine === saves) setLocal(saved.autoGenerateThreadTitles);
      } catch {
        if (mine !== saves) return;
        setLocal(before);
        setSaveFailed(true);
      }
    },
  };
}
