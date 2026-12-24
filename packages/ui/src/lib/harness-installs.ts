import type { HarnessInstall } from '@usagii/shared';
import type { AppRpc } from './app-rpc';
import { createSyncedSignal } from './sync-signal';

/**
 * @primitive HarnessInstalls
 * @invariants
 * - Mirrors the engine's `HarnessInstaller`: `load` reads every harness it can install, events keep them current.
 *   Installs run in the engine, so they go on when Settings closes.
 * - `onInstalledChange` fires when a copy was installed, updated or removed: check the harnesses again then.
 * @consumers `AppShell` (one instance), `HarnessesPage`, `ProviderDetail`
 */
export interface HarnessInstalls {
  /** `undefined` for a harness Usagii can't install, or before the first `load`. */
  of(harnessId: string): HarnessInstall | undefined;
  loaded(): boolean;
  /** The engine couldn't be asked, e.g. because it is older than this page. */
  failed(): boolean;
  load(): Promise<void>;
  install(harnessId: string): void;
  cancel(harnessId: string): void;
  /** Deletes Usagii's copy; rejects when the engine couldn't. */
  uninstall(harnessId: string): Promise<void>;
  dispose(): void;
}

export function createHarnessInstalls(
  rpc: AppRpc,
  onInstalledChange: () => void = () => undefined,
): HarnessInstalls {
  const [byId, setById] = createSyncedSignal<ReadonlyMap<string, HarnessInstall>>(new Map());

  const [failed, setFailed] = createSyncedSignal(false);

  const load = async (): Promise<void> => {
    try {
      const { installs } = await rpc.call('harnesses.installs');
      setById(new Map(installs.map((install) => [install.harnessId, install])));
      setFailed(false);
    } catch {
      // `onReconnect` asks again.
      setFailed(true);
    }
  };
  const stopEvents = rpc.on('harnesses.installChanged', (install) => {
    const before = byId().get(install.harnessId);
    setById(new Map(byId()).set(install.harnessId, install));
    // Before the first load there is nothing to compare with, so assume it changed.
    if (!before || before.installed?.version !== install.installed?.version) onInstalledChange();
  });
  const stopReconnect = rpc.onReconnect(() => void load());

  return {
    of: (harnessId) => byId().get(harnessId),
    loaded: () => byId().size > 0,
    failed,
    load,
    install: (harnessId) => {
      rpc.call('harnesses.install', { harnessId }).catch(() => {
        const install = byId().get(harnessId);
        if (install) setById(new Map(byId()).set(harnessId, { ...install, error: 'offline' }));
      });
    },
    cancel: (harnessId) => {
      rpc.call('harnesses.cancelInstall', { harnessId }).catch(() => undefined);
    },
    uninstall: async (harnessId) => {
      await rpc.call('harnesses.uninstall', { harnessId });
    },
    dispose: () => {
      stopEvents();
      stopReconnect();
    },
  };
}
