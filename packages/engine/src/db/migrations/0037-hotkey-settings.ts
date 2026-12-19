import type { Migration } from '../migrations';

/**
 * Migration v37: singleton `hotkey_settings` row holding the user's custom keybinding overrides
 * (`HotkeySettings`: `{ version: 1, overrides: Record<string, string | string[] | null> }`).
 * Stores shortcut overrides only, never secrets. `down` drops the table.
 */
export const m0037HotkeySettings: Migration = {
  version: 37,
  name: 'hotkey-settings',
  up(db) {
    db.run(`CREATE TABLE hotkey_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  version INTEGER NOT NULL CHECK(version = 1),
  overrides_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS hotkey_settings');
  },
};
