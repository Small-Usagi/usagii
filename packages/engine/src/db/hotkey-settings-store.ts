import type { Database } from 'bun:sqlite';
import { DEFAULT_HOTKEY_SETTINGS, type HotkeySettings, hotkeySettingsSchema } from '@usagii/shared';
import type { SqliteWorkerClient } from './worker-client';

/** Stored hotkey overrides plus whether nothing was ever saved. */
export interface HotkeySettingsState {
  readonly settings: HotkeySettings;
  readonly isDefault: boolean;
}

/** Synchronous SQLite store for the `hotkey_settings` singleton (runs inside the SQLite worker). */
export interface HotkeySettingsStore {
  getSettings(): HotkeySettingsState;
  saveSettings(settings: unknown): HotkeySettings;
}

/** Async view of {@link HotkeySettingsStore} used by engine services through the worker. */
export interface AsyncHotkeySettingsStore {
  getSettings(): Promise<HotkeySettingsState>;
  saveSettings(settings: HotkeySettings): Promise<HotkeySettings>;
}

function cloneDefaults(): HotkeySettings {
  return { ...DEFAULT_HOTKEY_SETTINGS, overrides: {} };
}

function parseOverrides(json: string): unknown {
  try {
    return JSON.parse(json) ?? null;
  } catch {
    return null;
  }
}

/**
 * @primitive HotkeySettingsStore
 * @invariants
 * - One row (`id = 1`) in `hotkey_settings` (migration v37); `overrides_json` holds a JSON map.
 * - `saveSettings` validates with `hotkeySettingsSchema` (128-entry cap, NUL/CRLF-free chords,
 *   no prototype-pollution keys) before writing; invalid input throws and writes nothing.
 * - `getSettings` never throws on a corrupt row: logs a warning and returns defaults with
 *   `isDefault: false`. `isDefault` is true only when nothing was saved.
 * - Holds user keybinding overrides only; never secrets or credentials.
 * @consumers `sqlite-worker.ts` (`hotkeySettingsOp`), `createWorkerHotkeySettingsStore`,
 *   `DurableChatService` (`hotkeys.settings.get` / `hotkeys.settings.set`)
 */
export function createHotkeySettingsStore(
  db: Database,
  now: () => number = Date.now,
): HotkeySettingsStore {
  const getRowStmt = db.query<{ overrides_json: string }, []>(
    'SELECT overrides_json FROM hotkey_settings WHERE id = 1',
  );
  const upsertStmt = db.query<never, [string, number]>(
    `INSERT INTO hotkey_settings (id, version, overrides_json, updated_at)
VALUES (1, 1, ?1, ?2)
ON CONFLICT(id) DO UPDATE SET version = 1, overrides_json = excluded.overrides_json,
  updated_at = excluded.updated_at`,
  );

  return {
    getSettings() {
      const row = getRowStmt.get();
      if (!row) return { settings: cloneDefaults(), isDefault: true };
      const parsed = hotkeySettingsSchema.safeParse({
        version: 1,
        overrides: parseOverrides(row.overrides_json),
      });
      if (!parsed.success) {
        console.warn('hotkey_settings row is unreadable; using defaults');
        return { settings: cloneDefaults(), isDefault: false };
      }
      return { settings: parsed.data, isDefault: false };
    },
    saveSettings(raw) {
      const parsed = hotkeySettingsSchema.parse(raw);
      upsertStmt.run(JSON.stringify(parsed.overrides), now());
      return parsed;
    },
  };
}

/**
 * Worker-backed {@link AsyncHotkeySettingsStore} routing reads and writes through
 * `SqliteWorkerClient` (`hotkeySettingsOp`), so no second SQLite handle is opened.
 */
export function createWorkerHotkeySettingsStore(
  worker: Pick<SqliteWorkerClient, 'hotkeySettingsOp'>,
): AsyncHotkeySettingsStore {
  return {
    getSettings: () => worker.hotkeySettingsOp<HotkeySettingsState>('getSettings'),
    saveSettings: (settings) => worker.hotkeySettingsOp<HotkeySettings>('saveSettings', settings),
  };
}
