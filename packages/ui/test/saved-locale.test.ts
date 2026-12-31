import './helpers/catalogs';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { type AppearanceSettings, DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { createRoot, flush } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { createLocaleSync, startLocale } from '../src/i18n/saved-locale';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal } from '../src/lib/sync-signal';

const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const languageBefore = Object.getOwnPropertyDescriptor(navigator, 'language');
let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      key: (index: number) => [...stored.keys()][index] ?? null,
      get length() {
        return stored.size;
      },
    },
  });
});
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  if (before) Object.defineProperty(globalThis, 'localStorage', before);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  if (languageBefore) Object.defineProperty(navigator, 'language', languageBefore);
  else Reflect.deleteProperty(navigator, 'language');
});

/** Starts the app with these settings in the engine; `choose` is the picker in Settings. */
function start(windows: string, engine: { locale: SupportedLocale }) {
  Object.defineProperty(navigator, 'language', { configurable: true, value: windows });
  return createRoot((dispose) => {
    disposers.push(dispose);
    const i18n = createI18n(startLocale());
    const first = i18n.locale();
    const [state, setState] = createSyncedSignal({
      settings: { ...DEFAULT_APPEARANCE_SETTINGS } as AppearanceSettings,
      themes: [],
    });
    const show = () => {
      setState({ settings: { ...state().settings, locale: engine.locale }, themes: [] });
      flush();
    };
    const setSettings = async (patch: Partial<AppearanceSettings>) => {
      if (patch.locale) engine.locale = patch.locale;
      show();
    };
    const sync = createLocaleSync(i18n, { state, setSettings });
    return {
      first,
      i18n,
      load: () => {
        flush();
        show();
        sync.loaded();
        flush();
      },
      choose: (locale: SupportedLocale) => setSettings({ locale }),
    };
  });
}

describe('the language a window starts in', () => {
  test('is the one chosen last, not the one of Windows', async () => {
    const engine = { locale: 'en' as SupportedLocale };
    const app = start('en-US', engine);
    app.load();
    await app.choose('ja');
    expect(app.i18n.locale()).toBe('ja');

    const next = start('en-US', engine);
    expect(next.first).toBe('ja');
    next.load();
    expect(next.i18n.locale()).toBe('ja');
  });

  test('English can be chosen on a Windows in another language, and stays', async () => {
    const engine = { locale: 'en' as SupportedLocale };
    const app = start('ja-JP', engine);
    expect(app.first).toBe('ja');
    app.load();
    // Nobody chose yet: what is on screen stays, and the settings now say so.
    expect(app.i18n.locale()).toBe('ja');
    expect(engine.locale).toBe('ja');
    await app.choose('en');
    expect(app.i18n.locale()).toBe('en');

    const next = start('ja-JP', engine);
    expect(next.first).toBe('en');
    next.load();
    expect(next.i18n.locale()).toBe('en');
  });

  test('an app that was updated keeps the English in its settings', () => {
    stored.set('usagii.session.outcomesSince.v1', '1');
    const engine = { locale: 'en' as SupportedLocale };
    const app = start('ja-JP', engine);
    app.load();
    expect(app.i18n.locale()).toBe('en');
    expect(engine.locale).toBe('en');
    expect(start('ja-JP', engine).first).toBe('en');
  });

  test('a new profile follows Windows, although the app itself ran before', () => {
    stored.set('usagii.theme.mode.v1', 'dark');
    stored.set('usagii.storageProfile', 'work');
    stored.set('usagii.storageOf:default', '{}');
    const app = start('ja-JP', { locale: 'en' });
    app.load();
    expect(app.i18n.locale()).toBe('ja');
  });

  test('settings that changed elsewhere win over what the window remembers', () => {
    stored.set('usagii.locale.v1', 'ja');
    const app = start('en-US', { locale: 'en' });
    expect(app.first).toBe('ja');
    app.load();
    expect(app.i18n.locale()).toBe('en');
    expect(startLocale()).toBe('en');
  });

  test('a value that is no language is ignored', () => {
    stored.set('usagii.locale.v1', 'xx');
    expect(start('zh-TW', { locale: 'en' }).first).toBe('zh-Hant');
  });
});
