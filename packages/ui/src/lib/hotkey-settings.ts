import { DEFAULT_HOTKEY_SETTINGS, type HotkeySettings, hotkeySettingsSchema } from '@usagii/shared';
import { createSignal } from 'solid-js';
import type { UsagiiCustomHotkeys } from '../registries/appHotkeys';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

/** Optional engine IPC port for SQLite-backed `hotkeys.settings.get` / `set` persistence. */
export interface HotkeySettingsIpcPort {
  readonly getHotkeySettings: () => Promise<{
    readonly settings: HotkeySettings;
    readonly isDefault?: boolean;
  }>;
  readonly setHotkeySettings: (settings: HotkeySettings) => Promise<{
    readonly settings: HotkeySettings;
    readonly isDefault?: boolean;
  }>;
}

export type HotkeySaveResult = 'saved' | 'invalid' | 'not_ready';
export type HotkeySettingsError = 'sync_failed' | 'write_failed';

export interface HotkeySettingsOptions {
  readonly retryDelaysMs?: readonly number[];
  readonly schedule?: (fn: () => void, ms: number) => void;
}

export interface HotkeySettingsStore {
  readonly settings: () => HotkeySettings;
  readonly customHotkeys: () => UsagiiCustomHotkeys;
  readonly hydrated: () => boolean;
  readonly lastError: () => HotkeySettingsError | null;
  readonly saveOverrides: (overrides: UsagiiCustomHotkeys) => HotkeySaveResult;
  readonly syncFromEngine: () => Promise<HotkeySettings>;
}

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 2000];

function cloneDefaults(): HotkeySettings {
  return { ...DEFAULT_HOTKEY_SETTINGS, overrides: {} };
}

/**
 * @primitive createHotkeySettings
 * @invariants
 * - Persists user keybinding overrides strictly through engine SQLite (`hotkeys.settings.*`,
 *   migration v37) — never `localStorage`. Without an IPC port (unit tests / browser preview),
 *   overrides live in memory only.
 * - Uses `EXTERNAL_STORE_SIGNAL` + `syncFlush()` so imperative IPC hydration and writes settle
 *   cleanly for Solid 2.0 memos and `<HotkeysProvider customHotkeys={...} />`.
 * - Hydration gate: with IPC, mutations return `'not_ready'` and write nothing until the first load
 *   succeeds, so defaults never overwrite saved overrides.
 * @consumers `AppShell.tsx`, `DetachedPaneShell.tsx`, `<KeybindingsSettingsPanel />`,
 *   `packages/ui/test/hotkeys.test.tsx`
 */
export function createHotkeySettings(
  ipc?: HotkeySettingsIpcPort,
  options: HotkeySettingsOptions = {},
): HotkeySettingsStore {
  const [settings, rawSetSettings] = createSignal<HotkeySettings>(
    cloneDefaults(),
    EXTERNAL_STORE_SIGNAL,
  );
  const [hydrated, rawSetHydrated] = createSignal<boolean>(!ipc, EXTERNAL_STORE_SIGNAL);
  const [lastError, rawSetLastError] = createSignal<HotkeySettingsError | null>(
    null,
    EXTERNAL_STORE_SIGNAL,
  );
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) => {
      setTimeout(fn, ms);
    });

  let writeSeq = 0;
  let inFlightWrites = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let syncInFlight: Promise<HotkeySettings> | null = null;
  let hydrationRoundActive = false;

  const syncFromEngine = (fromWriteError = false): Promise<HotkeySettings> => {
    if (!ipc) return Promise.resolve(settings());
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async (): Promise<HotkeySettings> => {
      try {
        if (!fromWriteError && inFlightWrites > 0) await writeChain;
        const seqAtStart = writeSeq;
        const remote = await ipc.getHotkeySettings();
        if (writeSeq !== seqAtStart || (!fromWriteError && inFlightWrites > 0)) return settings();
        syncFlush(() => {
          rawSetSettings(remote.settings);
          rawSetHydrated(true);
          if (lastError() === 'sync_failed') rawSetLastError(null);
        });
        return remote.settings;
      } catch {
        syncFlush(() => rawSetLastError('sync_failed'));
        return settings();
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  const startHydrationRound = (): void => {
    if (!ipc || hydrated() || hydrationRoundActive) return;
    hydrationRoundActive = true;
    const attempt = (index: number): void => {
      void syncFromEngine().then(() => {
        if (hydrated()) {
          hydrationRoundActive = false;
          return;
        }
        const delay = retryDelaysMs[index];
        if (delay === undefined) {
          hydrationRoundActive = false;
          return;
        }
        schedule(() => attempt(index + 1), delay);
      });
    };
    attempt(0);
  };

  if (ipc) {
    startHydrationRound();
  }

  const saveOverrides = (overrides: UsagiiCustomHotkeys): HotkeySaveResult => {
    if (ipc && !hydrated()) {
      startHydrationRound();
      return 'not_ready';
    }
    const sanitized: Record<string, string | string[] | null> = {};
    for (const [id, binding] of Object.entries(overrides)) {
      if (binding === undefined) continue;
      if (binding === null || typeof binding === 'string') {
        sanitized[id] = binding;
      } else if (Array.isArray(binding)) {
        sanitized[id] = [...binding];
      }
    }
    const parsed = hotkeySettingsSchema.safeParse({
      version: 1,
      overrides: sanitized,
    });
    if (!parsed.success) return 'invalid';

    const next = parsed.data;
    writeSeq += 1;
    const mySeq = writeSeq;
    syncFlush(() => {
      rawSetSettings(next);
      if (lastError() === 'write_failed') rawSetLastError(null);
    });

    if (ipc) {
      inFlightWrites += 1;
      writeChain = writeChain.then(async () => {
        try {
          const result = await ipc.setHotkeySettings(next);
          if (writeSeq === mySeq) {
            syncFlush(() => {
              rawSetSettings(result.settings);
              if (lastError() === 'write_failed') rawSetLastError(null);
            });
          }
        } catch {
          syncFlush(() => rawSetLastError('write_failed'));
          void syncFromEngine(true);
        } finally {
          inFlightWrites -= 1;
        }
      });
    }
    return 'saved';
  };

  return {
    settings,
    customHotkeys: () => settings().overrides as UsagiiCustomHotkeys,
    hydrated,
    lastError,
    saveOverrides,
    syncFromEngine: () => syncFromEngine(false),
  };
}
