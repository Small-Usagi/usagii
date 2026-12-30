import type { Accessor } from 'solid-js';
import type { ThreadTitleSettingsIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

export interface ThreadTitleSettingsStore {
  readonly autoGenerate: Accessor<boolean>;
  /** False until the saved value loaded; the switch stays disabled so a default is never written. */
  readonly ready: Accessor<boolean>;
  /** False when this save failed. One that a newer save replaced has nothing to report. */
  readonly setAutoGenerate: (enabled: boolean) => Promise<boolean>;
  readonly load: () => Promise<void>;
}

/**
 * @primitive createThreadTitleSettings
 * @invariants
 * - `autoGenerateThreadTitles` lives in the engine (`titles.settings.*`); nothing is kept locally.
 * - A failed save puts the switch back to the engine's value and answers `false`.
 * @consumers `AppShell.tsx` (Settings › General)
 */
export function createThreadTitleSettings(ipc: ThreadTitleSettingsIpc): ThreadTitleSettingsStore {
  const [autoGenerate, setLocal] = createSyncedSignal(true);
  const [ready, setReady] = createSyncedSignal(false);
  let saves = 0;

  return {
    autoGenerate,
    ready,
    async load() {
      const before = saves;
      try {
        const saved = await ipc.getThreadTitleSettings();
        if (before === saves) setLocal(saved.autoGenerateThreadTitles);
        setReady(true);
      } catch {
        // Stays disabled until the next load.
      }
    },
    async setAutoGenerate(enabled) {
      if (!ready()) return true;
      saves += 1;
      const mine = saves;
      const before = autoGenerate();
      setLocal(enabled);
      try {
        const saved = await ipc.setThreadTitleSettings({ autoGenerateThreadTitles: enabled });
        if (mine === saves) setLocal(saved.autoGenerateThreadTitles);
      } catch {
        if (mine !== saves) return true;
        setLocal(before);
        return false;
      }
      return true;
    },
  };
}
