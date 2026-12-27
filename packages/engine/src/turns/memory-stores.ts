import type { AsyncHotkeySettingsStore, HotkeySettingsState } from '../db/hotkey-settings-store';
import type { AsyncUsageRailStore, UsageRailSettingsState } from '../db/usage-rail-store';

/** In-memory usage rail store for services constructed without a SQLite-backed worker (test doubles). */
export function createMemoryUsageRailStore(): AsyncUsageRailStore {
  let state: UsageRailSettingsState | null = null;
  return {
    async getSettings() {
      return state ?? { settings: { version: 1, order: [], hidden: [] }, isDefault: true };
    },
    async saveSettings(settings) {
      state = { settings, isDefault: false };
      return settings;
    },
  };
}

/** In-memory hotkey overrides store for services constructed without a SQLite-backed worker (test doubles). */
export function createMemoryHotkeySettingsStore(): AsyncHotkeySettingsStore {
  let state: HotkeySettingsState | null = null;
  return {
    async getSettings() {
      return state ?? { settings: { version: 1, overrides: {} }, isDefault: true };
    },
    async saveSettings(settings) {
      state = { settings, isDefault: false };
      return settings;
    },
  };
}
