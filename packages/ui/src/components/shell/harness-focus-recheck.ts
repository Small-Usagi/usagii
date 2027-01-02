import { createEffect, onCleanup } from 'solid-js';
import type { AppRpc } from '../../lib/app-rpc';
import { createHarnessInstalls } from '../../lib/harness-installs';
import { createProviderOAuthClient } from '../../lib/provider-oauth';

/**
 * Schedules a debounced harness + plan-access re-probe whenever the user returns to the app
 * window after launching a CLI sign-in or installer command in the terminal.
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
      void options.recheck();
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

/** Coordinates harness re-probing, install list loads, and direct OAuth status loads for Settings. */
export function bindSettingsHarnessEffects(options: {
  readonly settingsOpen: () => boolean;
  readonly settingsTab: () => string;
  readonly shouldRecheck: () => boolean;
  readonly recheck: () => Promise<void>;
  readonly loadInstalls: () => Promise<void>;
  readonly loadOAuth: () => Promise<void>;
}): void {
  createEffect(options.settingsOpen, (open) => {
    if (open && options.shouldRecheck()) void options.recheck();
  });
  createEffect(
    () => options.settingsOpen() && options.settingsTab() === 'harnesses',
    (shown) => {
      if (shown) void options.loadInstalls();
    },
  );
  createEffect(
    () => options.settingsOpen() && options.settingsTab() === 'providers',
    (shown) => {
      if (shown) void options.loadOAuth();
    },
  );
  onCleanup(
    bindHarnessFocusRecheck({
      shouldRecheck: options.shouldRecheck,
      recheck: options.recheck,
    }),
  );
}

/** Instantiates shell-scoped harness install and direct OAuth AppRpc clients with shared disposal. */
export function createShellHarnessClients(options: {
  readonly appRpc: AppRpc;
  readonly recheckHarnesses: () => Promise<void>;
  readonly loadProviders: () => Promise<void>;
  readonly refreshPlanAccess: () => Promise<void>;
  readonly openExternal?: (url: string) => undefined | Promise<unknown>;
}) {
  const harnessInstalls = createHarnessInstalls(options.appRpc, () => {
    void options
      .recheckHarnesses()
      .then(() => options.loadProviders())
      .then(() => options.refreshPlanAccess());
  });
  const providerOAuth = createProviderOAuthClient(options.appRpc, (url) => {
    if (/^https?:\/\//i.test(url)) void options.openExternal?.(url);
  });
  onCleanup(() => {
    harnessInstalls.dispose();
    providerOAuth.dispose();
  });
  return { harnessInstalls, providerOAuth };
}
