import { createEffect, onCleanup } from 'solid-js';
import type { AppRpc } from '../../lib/app-rpc';
import { createHarnessInstalls } from '../../lib/harness-installs';
import { createProviderOAuthClient } from '../../lib/provider-oauth';

/**
 * Focus and visibility re-probe helper for Settings harness status.
 * @invariants
 * - Schedules a debounced re-probe on window `focus`/`visibilitychange` only while `shouldRecheck()` is true.
 * - Swallows rejected recheck promises so background focus listeners never trigger unhandled rejections.
 * @consumers `bindSettingsHarnessEffects`, `registerShellSettings`, `provider-oauth-ui.test.tsx`
 */
export function bindHarnessFocusRecheck(options: {
  readonly shouldRecheck: () => boolean;
  readonly recheck: () => Promise<void>;
  readonly debounceMs?: number;
}): () => void {
  const debounceMs = options.debounceMs ?? 1_500;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (): void => {
    if (!options.shouldRecheck()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void options.recheck().catch(() => undefined);
    }, debounceMs);
  };

  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') schedule();
  };

  window.addEventListener('focus', schedule);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', schedule);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Tracks a one-shot recheck flag that clears automatically when `run()` fires. */
export function createOnceRecheckFlag(run: () => Promise<void>) {
  let pending = false;
  return {
    mark: (): void => {
      pending = true;
    },
    should: (): boolean => pending,
    run: (): Promise<void> => {
      pending = false;
      return run();
    },
  };
}

/** Coordinates one-shot harness re-probing, install loads, and direct OAuth loads for Settings. */
export function bindSettingsHarnessEffects(options: {
  readonly settingsOpen: () => boolean;
  readonly settingsTab: () => string;
  readonly recheck: () => Promise<void>;
  readonly loadInstalls: () => Promise<void>;
  readonly loadOAuth: () => Promise<void>;
}): { readonly markRan: () => void } {
  const flag = createOnceRecheckFlag(options.recheck);
  createEffect(options.settingsOpen, (open) => {
    if (open && flag.should()) void flag.run().catch(() => undefined);
  });
  createEffect(
    () => options.settingsOpen() && options.settingsTab() === 'harnesses',
    (shown) => {
      if (shown) void options.loadInstalls().catch(() => undefined);
    },
  );
  createEffect(
    () => options.settingsOpen() && options.settingsTab() === 'providers',
    (shown) => {
      if (shown) void options.loadOAuth().catch(() => undefined);
    },
  );
  onCleanup(bindHarnessFocusRecheck({ shouldRecheck: flag.should, recheck: flag.run }));
  return { markRan: flag.mark };
}

/** Instantiates shell-scoped harness install and direct OAuth AppRpc clients with shared disposal. */
export function createShellHarnessClients(
  appRpc: AppRpc,
  providerSession: {
    probeHarnesses(): Promise<unknown>;
    load(): Promise<void>;
    refreshPlanAccess(): Promise<void>;
    fetchModels(id: string): Promise<unknown>;
    setProviderEnabled(id: string, enabled: boolean): Promise<unknown>;
  },
  refreshChatHarnesses: () => Promise<void>,
  openExternal?: (url: string) => undefined | Promise<unknown>,
) {
  const recheckHarnesses = async (): Promise<void> => {
    await providerSession.probeHarnesses();
    await refreshChatHarnesses();
  };
  const harnessInstalls = createHarnessInstalls(appRpc, () => {
    void recheckHarnesses()
      .then(() => providerSession.load())
      .then(() => providerSession.refreshPlanAccess())
      .catch(() => undefined);
  });
  const providerOAuth = createProviderOAuthClient(
    appRpc,
    async (url) => {
      if (!/^https?:\/\//i.test(url) || !openExternal) return false;
      return (await openExternal(url)) !== false;
    },
    (providerId) => {
      void providerOAuth
        .refreshModels(providerId)
        .then(() => providerSession.fetchModels(providerId))
        .then(() => providerSession.setProviderEnabled(providerId, true))
        .then(() => providerSession.load())
        .then(() => providerSession.refreshPlanAccess())
        .catch(() => undefined);
    },
  );
  onCleanup(() => {
    harnessInstalls.dispose();
    providerOAuth.dispose();
  });
  return { harnessInstalls, providerOAuth, recheckHarnesses };
}
