import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  type AppearanceSettings,
  type AppearanceState,
  BUILTIN_THEMES,
  type ColorTokenVar,
  DEFAULT_APPEARANCE_SETTINGS,
  evaluateThemeContrast,
  type ThemeColorMap,
  type ThemeSlotKind,
  type ThemeSnapshot,
} from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { computeThemeDigest } from '../src/theme/digest';

interface AppearanceStorePort {
  getState(): AppearanceState;
  updateSettings(settings: AppearanceSettings): AppearanceState;
  putTheme(theme: ThemeSnapshot): ThemeSnapshot;
  deleteTheme(themeId: string): AppearanceState;
}

interface AppearanceStoreModule {
  SqliteAppearanceStore: new (db: Database) => AppearanceStorePort;
}

const STORE_MODULE_PATH = '../src/theme/store';

const DARK_THEME_ID = `import-${'a'.repeat(64)}`;
const LIGHT_THEME_ID = `import-${'b'.repeat(64)}`;
const UNKNOWN_THEME_ID = `import-${'f'.repeat(64)}`;

const DIGEST_V1 = '1'.repeat(64);
const DIGEST_V2 = '2'.repeat(64);

const NONEXISTENT_DARK_SOURCE = 'Z:\\__usagii_nonexistent_source__\\themes\\custom-dark.jsonc';
const NONEXISTENT_LIGHT_SOURCE = 'Z:\\__usagii_nonexistent_source__\\themes\\custom-light.jsonc';

async function loadStoreConstructor(): Promise<AppearanceStoreModule['SqliteAppearanceStore']> {
  const mod = (await import(STORE_MODULE_PATH)) as Partial<AppearanceStoreModule>;
  if (typeof mod.SqliteAppearanceStore !== 'function') {
    throw new Error('SqliteAppearanceStore export is missing from ../src/theme/store');
  }
  return mod.SqliteAppearanceStore;
}

function openMigratedMemoryDb(): Database {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}

async function withMigratedDb(
  fn: (db: Database, StoreCtor: AppearanceStoreModule['SqliteAppearanceStore']) => void,
): Promise<void> {
  const StoreCtor = await loadStoreConstructor();
  const db = openMigratedMemoryDb();
  try {
    fn(db, StoreCtor);
  } finally {
    db.close();
  }
}

async function withTwoMigratedDbs(
  fn: (
    profileA: Database,
    profileB: Database,
    StoreCtor: AppearanceStoreModule['SqliteAppearanceStore'],
  ) => void,
): Promise<void> {
  const StoreCtor = await loadStoreConstructor();
  const profileA = openMigratedMemoryDb();
  const profileB = openMigratedMemoryDb();
  try {
    fn(profileA, profileB, StoreCtor);
  } finally {
    profileA.close();
    profileB.close();
  }
}

function makeDarkSnapshotV1(): ThemeSnapshot {
  const tokens: ThemeColorMap = { ...BUILTIN_THEMES['usagii-dark'] };
  return {
    themeId: DARK_THEME_ID,
    label: 'Custom Dark V1',
    sourcePath: NONEXISTENT_DARK_SOURCE,
    sourceApp: 'file',
    digest: DIGEST_V1,
    slotKind: 'dark',
    tokens,
    tokenColors: [
      {
        name: 'Comment',
        scope: 'comment',
        settings: { foreground: '#8A8077', fontStyle: 'italic' },
      },
    ],
    failingAaPairs: evaluateThemeContrast(tokens),
  };
}

function makeDarkLowContrastSnapshotV2(): ThemeSnapshot {
  const tokens: ThemeColorMap = {
    ...BUILTIN_THEMES['usagii-dark'],
    '--ura-fg-primary': '#262320',
  };
  const failingAaPairs = evaluateThemeContrast(tokens);
  expect(failingAaPairs.length).toBeGreaterThan(0);

  return {
    themeId: DARK_THEME_ID,
    label: 'Custom Dark V2 Low Contrast',
    sourcePath: NONEXISTENT_DARK_SOURCE,
    sourceApp: 'file',
    digest: DIGEST_V2,
    slotKind: 'dark',
    tokens,
    tokenColors: [
      {
        name: 'Keyword',
        scope: ['keyword', 'storage.type'],
        settings: { foreground: '#F08A6C', fontStyle: 'bold' },
      },
      {
        name: 'Plain Reset',
        scope: 'source',
        settings: { fontStyle: '' },
      },
    ],
    failingAaPairs,
  };
}

function makeLightSnapshot(): ThemeSnapshot {
  const tokens: ThemeColorMap = { ...BUILTIN_THEMES['usagii-warm-light'] };
  return {
    themeId: LIGHT_THEME_ID,
    label: 'Custom Light',
    sourcePath: NONEXISTENT_LIGHT_SOURCE,
    sourceApp: 'vscode',
    digest: DIGEST_V1,
    slotKind: 'light',
    tokens,
    tokenColors: [
      {
        name: 'String',
        scope: 'string',
        settings: { foreground: '#165B33' },
      },
    ],
    failingAaPairs: evaluateThemeContrast(tokens),
  };
}

describe('SqliteAppearanceStore', () => {
  test('returns default settings and empty themes on a freshly migrated database', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      expect(store.getState()).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [],
      });
    });
  });

  test('inserts, selects, and atomically refreshes a snapshot by id without source access or cross-profile leakage', async () => {
    await withTwoMigratedDbs((profileA, profileB, SqliteAppearanceStore) => {
      const storeA = new SqliteAppearanceStore(profileA);
      const storeB = new SqliteAppearanceStore(profileB);

      const darkV1 = makeDarkSnapshotV1();
      const inserted = storeA.putTheme(darkV1);
      expect(inserted).toEqual(darkV1);

      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: darkV1.themeId,
        reduceTransparency: true,
      };
      expect(storeA.updateSettings(selectedSettings)).toEqual({
        settings: selectedSettings,
        themes: [darkV1],
      });

      const darkV2 = makeDarkLowContrastSnapshotV2();
      const refreshed = storeA.putTheme(darkV2);
      expect(refreshed).toEqual(darkV2);

      const stateA = storeA.getState();
      expect(stateA.settings).toEqual(selectedSettings);
      expect(stateA.themes).toHaveLength(1);
      expect(stateA.themes[0]).toEqual(darkV2);
      expect(stateA.themes[0]?.digest).toBe(DIGEST_V2);
      expect(stateA.themes[0]?.tokenColors).toEqual(darkV2.tokenColors);
      expect(stateA.themes[0]?.failingAaPairs).toEqual(darkV2.failingAaPairs);

      const rowCount = profileA
        .query<{ n: number }, []>('SELECT count(*) AS n FROM theme_snapshots')
        .get();
      expect(rowCount?.n).toBe(1);

      expect(storeB.getState()).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [],
      });
    });
  });

  test('recomputes the stored digest when the safety clamp changes a token', async () => {
    await withTwoMigratedDbs((profileA, _profileB, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(profileA);
      const base = makeDarkSnapshotV1();
      // A near-invisible error colour on the dark canvas, which the store's WCAG clamp must move.
      const tokens: ThemeColorMap = { ...base.tokens, '--ura-safety-error-fg': '#1A1A1A' };
      const stored = store.putTheme({
        ...base,
        tokens,
        failingAaPairs: evaluateThemeContrast(tokens),
      });
      expect(stored.tokens['--ura-safety-error-fg']).not.toBe('#1A1A1A');
      expect(stored.digest).not.toBe(base.digest);
      expect(stored.digest).toBe(computeThemeDigest(stored));
      expect(store.getState().themes[0]?.digest).toBe(stored.digest);
    });
  });

  test('rejects invalid colors, invalid metadata, and unknown properties on write without mutating state', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const baseline = makeDarkSnapshotV1();
      store.putTheme(baseline);

      const invalidColorSnapshot: ThemeSnapshot = {
        ...baseline,
        tokens: {
          ...baseline.tokens,
          '--ura-bg-canvas': 'rgb(20, 19, 18)',
        },
      };
      expect(() => store.putTheme(invalidColorSnapshot)).toThrow();

      const unknownFieldSnapshot = {
        ...baseline,
        unexpectedField: 'nope',
      } as unknown as ThemeSnapshot;
      expect(() => store.putTheme(unknownFieldSnapshot)).toThrow();

      const unknownFieldSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        unexpectedSetting: true,
      } as unknown as AppearanceSettings;
      expect(() => store.updateSettings(unknownFieldSettings)).toThrow();

      expect(store.getState()).toEqual({
        settings: DEFAULT_APPEARANCE_SETTINGS,
        themes: [baseline],
      });
    });
  });

  test('rejects corrupt persisted JSON, invalid rgb values, unknown properties, and mismatched metadata from SQL tampering', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const valid = makeDarkSnapshotV1();
      store.putTheme(valid);

      db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
        JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, rogue: true }),
      ]);
      expect(() => store.getState()).toThrow();

      db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
        JSON.stringify(DEFAULT_APPEARANCE_SETTINGS),
      ]);
      expect(store.getState().themes).toHaveLength(1);

      const invalidRgbSnapshot = {
        ...valid,
        tokens: {
          ...valid.tokens,
          '--ura-fg-primary': 'rgb(255, 255, 255)',
        },
      };
      db.run('UPDATE theme_snapshots SET snapshot_json = ?1 WHERE theme_id = ?2', [
        JSON.stringify(invalidRgbSnapshot),
        valid.themeId,
      ]);
      expect(() => store.getState()).toThrow();

      const unknownPropSnapshot = {
        ...valid,
        extraProp: 'tampered',
      };
      db.run('UPDATE theme_snapshots SET snapshot_json = ?1 WHERE theme_id = ?2', [
        JSON.stringify(unknownPropSnapshot),
        valid.themeId,
      ]);
      expect(() => store.getState()).toThrow();

      db.run('UPDATE theme_snapshots SET snapshot_json = ?1, digest = ?2 WHERE theme_id = ?3', [
        JSON.stringify(valid),
        DIGEST_V2,
        valid.themeId,
      ]);
      expect(() => store.getState()).toThrow();

      db.run('UPDATE theme_snapshots SET digest = ?1, source_path = ?2 WHERE theme_id = ?3', [
        valid.digest,
        'Z:\\__usagii_nonexistent_source__\\themes\\other.jsonc',
        valid.themeId,
      ]);
      expect(() => store.getState()).toThrow();
    });
  });

  test('rejects unknown or opposite-slot selections without changing persisted settings', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const darkTheme = makeDarkSnapshotV1();
      const lightTheme = makeLightSnapshot();
      store.putTheme(darkTheme);
      store.putTheme(lightTheme);

      const initialSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'system',
        lightSlot: lightTheme.themeId,
        darkSlot: darkTheme.themeId,
      };
      store.updateSettings(initialSettings);

      expect(() =>
        store.updateSettings({ ...initialSettings, darkSlot: UNKNOWN_THEME_ID }),
      ).toThrow();
      expect(() =>
        store.updateSettings({ ...initialSettings, lightSlot: UNKNOWN_THEME_ID }),
      ).toThrow();
      expect(() =>
        store.updateSettings({ ...initialSettings, lightSlot: darkTheme.themeId }),
      ).toThrow();
      expect(() =>
        store.updateSettings({ ...initialSettings, darkSlot: lightTheme.themeId }),
      ).toThrow();
      expect(() =>
        store.updateSettings({ ...initialSettings, lightSlot: 'usagii-dark' }),
      ).toThrow();
      expect(() =>
        store.updateSettings({ ...initialSettings, darkSlot: 'usagii-warm-light' }),
      ).toThrow();

      expect(store.getState().settings).toEqual(initialSettings);
    });
  });

  test('deletes a selected theme by resetting only the affected slot and keeps deleting nonexistent ids idempotent', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const darkTheme = makeDarkSnapshotV1();
      const lightTheme = makeLightSnapshot();
      store.putTheme(darkTheme);
      store.putTheme(lightTheme);

      const activeSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'light',
        lightSlot: lightTheme.themeId,
        darkSlot: darkTheme.themeId,
        reduceMotion: 'on',
        highContrast: 'on',
        reduceTransparency: true,
      };
      store.updateSettings(activeSettings);

      const afterDarkDelete = store.deleteTheme(darkTheme.themeId);
      expect(afterDarkDelete).toEqual({
        settings: {
          ...activeSettings,
          darkSlot: 'usagii-dark',
        },
        themes: [lightTheme],
      });

      const afterNoopDelete = store.deleteTheme(UNKNOWN_THEME_ID);
      expect(afterNoopDelete).toEqual(afterDarkDelete);

      const afterLightDelete = store.deleteTheme(lightTheme.themeId);
      expect(afterLightDelete).toEqual({
        settings: {
          ...activeSettings,
          lightSlot: 'usagii-warm-light',
          darkSlot: 'usagii-dark',
        },
        themes: [],
      });
    });
  });

  test('code slots take only fitting themes and follow the app again when their theme is deleted', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const darkTheme = makeDarkSnapshotV1();
      store.putTheme(darkTheme);
      const settings = { ...DEFAULT_APPEARANCE_SETTINGS, codeDarkSlot: darkTheme.themeId };
      expect(store.updateSettings(settings).settings).toEqual(settings);
      expect(() =>
        store.updateSettings({ ...settings, codeLightSlot: darkTheme.themeId }),
      ).toThrow();
      expect(store.deleteTheme(darkTheme.themeId).settings).toEqual({
        ...settings,
        codeDarkSlot: null,
      });
    });
  });

  test('resets incompatible slot assignments atomically when refreshing a theme into a different slot kind', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const darkTheme = makeDarkSnapshotV1();
      store.putTheme(darkTheme);

      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
        darkSlot: darkTheme.themeId,
        reduceMotion: 'on',
        reduceTransparency: true,
      };
      store.updateSettings(selectedSettings);

      const refreshedAsLight: ThemeSnapshot = {
        ...darkTheme,
        label: 'Converted To Light',
        digest: DIGEST_V2,
        slotKind: 'light',
        tokens: { ...BUILTIN_THEMES['usagii-warm-light'] },
        failingAaPairs: [],
      };
      expect(store.putTheme(refreshedAsLight)).toEqual(refreshedAsLight);

      expect(store.getState()).toEqual({
        settings: {
          ...selectedSettings,
          darkSlot: 'usagii-dark',
        },
        themes: [refreshedAsLight],
      });
    });
  });

  test('rolls back snapshot deletion if updating settings fails inside the transaction', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      const store = new SqliteAppearanceStore(db);
      const darkTheme = makeDarkSnapshotV1();
      store.putTheme(darkTheme);

      const selectedSettings: AppearanceSettings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        darkSlot: darkTheme.themeId,
      };
      store.updateSettings(selectedSettings);

      db.run(`CREATE TEMP TRIGGER abort_settings_update
        BEFORE UPDATE ON appearance_settings
        BEGIN
          SELECT RAISE(ABORT, 'simulated settings write failure');
        END`);

      try {
        expect(() => store.deleteTheme(darkTheme.themeId)).toThrow();
      } finally {
        db.run('DROP TRIGGER IF EXISTS temp.abort_settings_update');
      }

      expect(store.getState()).toEqual({
        settings: selectedSettings,
        themes: [darkTheme],
      });
    });
  });

  test('hydrates legacy 6-field SQLite settings rows with new appearance defaults', async () => {
    await withMigratedDb((db, SqliteAppearanceStore) => {
      db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
        JSON.stringify({
          mode: 'dark',
          lightSlot: 'usagii-warm-light',
          darkSlot: 'usagii-dark',
          reduceMotion: 'system',
          highContrast: 'system',
          reduceTransparency: false,
        }),
      ]);
      const store = new SqliteAppearanceStore(db);
      const state = store.getState();
      expect(state.settings).toEqual({
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'dark',
      });
    });
  });

  describe('backfills tokens added after import', () => {
    const NEW_TOKENS: readonly ColorTokenVar[] = [
      '--ura-diff-add-bg',
      '--ura-diff-add-fg',
      '--ura-diff-remove-bg',
    ];

    function insertOldSnapshot(
      db: Database,
      themeId: string,
      slotKind: ThemeSlotKind,
      base: ThemeColorMap,
    ): void {
      const tokens: Record<string, string> = { ...base, '--ura-fg-primary': '#ABCDEF' };
      const snapshot: Omit<ThemeSnapshot, 'tokens'> & { tokens: Record<string, string> } = {
        themeId,
        label: `Old ${slotKind}`,
        sourcePath: 'Z:\\__usagii_nonexistent_source__\\old.jsonc',
        sourceApp: 'file',
        digest: '3'.repeat(64),
        slotKind,
        tokens,
        tokenColors: [],
        failingAaPairs: evaluateThemeContrast(tokens as ThemeColorMap),
      };
      // Pre-change snapshot: the diff tokens did not exist when it was imported.
      for (const name of NEW_TOKENS) delete tokens[name];
      db.run(
        `INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
        [
          themeId,
          snapshot.sourcePath,
          snapshot.sourceApp,
          snapshot.digest,
          JSON.stringify(snapshot),
        ],
      );
    }

    test('an old snapshot missing the diff tokens loads with built-in fills and keeps stored colours', async () => {
      await withMigratedDb((db, SqliteAppearanceStore) => {
        const darkId = `import-${'c'.repeat(64)}`;
        const hcId = `import-${'d'.repeat(64)}`;
        insertOldSnapshot(db, darkId, 'dark', BUILTIN_THEMES['usagii-dark']);
        insertOldSnapshot(db, hcId, 'hc-light', BUILTIN_THEMES['high-contrast']);

        const state = new SqliteAppearanceStore(db).getState();
        const dark = state.themes.find((t) => t.themeId === darkId);
        const hc = state.themes.find((t) => t.themeId === hcId);
        expect(dark?.tokens['--ura-fg-primary']).toBe('#ABCDEF');
        expect(hc?.tokens['--ura-fg-primary']).toBe('#ABCDEF');
        for (const name of NEW_TOKENS) {
          expect(dark?.tokens[name]).toBe(BUILTIN_THEMES['usagii-dark'][name]);
          expect(hc?.tokens[name]).toBe(BUILTIN_THEMES['high-contrast'][name]);
        }
      });
    });

    test('a stored diff colour is never overwritten by the backfill', async () => {
      await withMigratedDb((db, SqliteAppearanceStore) => {
        const themeId = `import-${'e'.repeat(64)}`;
        const tokens = { ...BUILTIN_THEMES['usagii-warm-light'], '--ura-diff-add-bg': '#123456' };
        const snapshot = {
          themeId,
          label: 'Partial light',
          sourcePath: 'Z:\\__usagii_nonexistent_source__\\partial.jsonc',
          sourceApp: 'file',
          digest: '4'.repeat(64),
          slotKind: 'light',
          tokens: { ...tokens } as Record<string, string>,
          tokenColors: [],
          failingAaPairs: evaluateThemeContrast(tokens),
        };
        delete snapshot.tokens['--ura-diff-remove-bg'];
        db.run(
          `INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json)
           VALUES (?1, ?2, ?3, ?4, ?5)`,
          [
            themeId,
            snapshot.sourcePath,
            snapshot.sourceApp,
            snapshot.digest,
            JSON.stringify(snapshot),
          ],
        );
        const [theme] = new SqliteAppearanceStore(db).getState().themes;
        expect(theme?.tokens['--ura-diff-add-bg']).toBe('#123456');
        expect(theme?.tokens['--ura-diff-remove-bg']).toBe(
          BUILTIN_THEMES['usagii-warm-light']['--ura-diff-remove-bg'],
        );
      });
    });
  });
});
