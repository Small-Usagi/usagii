import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createHotkeySettingsStore } from '../src/db/hotkey-settings-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';

describe('HotkeySettingsStore (SQLite migration v37)', () => {
  it('returns default empty overrides before first save and persists round-trip', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);
    const store = createHotkeySettingsStore(db, () => 1_700_000_000_000);

    const initial = store.getSettings();
    expect(initial.isDefault).toBe(true);
    expect(initial.settings).toEqual({ version: 1, overrides: {} });

    const saved = store.saveSettings({
      version: 1,
      overrides: {
        'palette.toggle': 'Mod+Shift+P',
        'layout.toggleSidebar': null,
      },
    });
    expect(saved.overrides).toEqual({
      'palette.toggle': 'Mod+Shift+P',
      'layout.toggleSidebar': null,
    });

    const loaded = store.getSettings();
    expect(loaded.isDefault).toBe(false);
    expect(loaded.settings).toEqual(saved);
    db.close();
  });

  it('keeps loading and saving a row that holds an override for a removed hotkey id', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);
    db.run(
      'INSERT INTO hotkey_settings (id, version, overrides_json, updated_at) VALUES (1, 1, ?1, 1)',
      [JSON.stringify({ 'composer.inlineShell': 'Mod+Shift+B', 'palette.toggle': 'Mod+P' })],
    );
    const store = createHotkeySettingsStore(db);
    // The engine stays id-agnostic: the UI drops ids missing from its manifest.
    const loaded = store.getSettings();
    expect(loaded.isDefault).toBe(false);
    expect(loaded.settings.overrides).toEqual({
      'composer.inlineShell': 'Mod+Shift+B',
      'palette.toggle': 'Mod+P',
    });
    expect(() =>
      store.saveSettings({ version: 1, overrides: { 'palette.toggle': 'Mod+P' } }),
    ).not.toThrow();
    expect(store.getSettings().settings.overrides).toEqual({ 'palette.toggle': 'Mod+P' });
    db.close();
  });

  it('recovers gracefully from a corrupt overrides_json row', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);
    db.run(
      'INSERT INTO hotkey_settings (id, version, overrides_json, updated_at) VALUES (1, 1, ?1, 1)',
      ['{bad json'],
    );
    const store = createHotkeySettingsStore(db);
    const loaded = store.getSettings();
    expect(loaded.isDefault).toBe(false);
    expect(loaded.settings).toEqual({ version: 1, overrides: {} });
    db.close();
  });
});
