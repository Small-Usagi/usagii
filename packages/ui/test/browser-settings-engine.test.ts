import { expect, test } from 'bun:test';
import type { AppSettingValue } from '@usagii/shared';
import type { AppSetting } from '../src/lib/app-settings';
import { createBrowserSettings } from '../src/lib/browser-settings';

type Value = AppSettingValue<'browser'>;

function setup(kept: Record<string, string>, engineValue: Partial<Value> = {}) {
  const map = new Map(Object.entries(kept));
  const saves: Partial<Value>[] = [];
  let value = { homepage: null, playwrightEnabled: false, ...engineValue } as Value;
  let isReady = false;
  const engine = {
    ready: () => isReady,
    value: () => value,
    save: async (patch: Partial<Value>) => {
      saves.push(patch);
      value = { ...value, ...patch };
      return true;
    },
  } as unknown as AppSetting<'browser'>;
  const settings = createBrowserSettings(
    { getItem: (key) => map.get(key) ?? null, setItem: (key, next) => void map.set(key, next) },
    engine,
  );
  return { settings, saves, map, answer: () => (isReady = true) };
}
const OLD = 'usagii.browser.settings.v1';

test('the homepage an earlier version kept in the window goes to the engine once', async () => {
  const kept = JSON.stringify({ homepage: 'https://example.com/', playwrightEnabled: true });
  const { settings, saves, answer, map } = setup({ [OLD]: kept });
  settings.moveToEngine();
  expect(saves).toEqual([]);
  expect(settings.homepage()).toBe('https://example.com/');
  answer();
  settings.moveToEngine();
  await Promise.resolve();
  await Promise.resolve();
  expect(saves).toEqual([{ homepage: 'https://example.com/', playwrightEnabled: true }]);
  settings.moveToEngine();
  expect(saves).toHaveLength(1);
  const next = setup(Object.fromEntries(map));
  next.answer();
  next.settings.moveToEngine();
  expect(next.saves).toEqual([]);
});

test('a homepage the engine already has wins, and changes go to the engine', () => {
  const kept = JSON.stringify({ homepage: 'https://old.example/', playwrightEnabled: false });
  const { settings, saves, answer } = setup({ [OLD]: kept }, { homepage: 'https://new.example/' });
  answer();
  settings.moveToEngine();
  expect(saves).toEqual([]);
  expect(settings.homepage()).toBe('https://new.example/');
  expect(settings.saveHomepage('nope nope')).toBe('invalid');
  expect(settings.savePlaywrightEnabled(true)).toBe('saved');
  expect(saves).toEqual([{ playwrightEnabled: true }]);
  expect(settings.playwrightEnabled()).toBe(true);
});
