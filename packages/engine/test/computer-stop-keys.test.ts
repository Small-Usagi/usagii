import { expect, test } from 'bun:test';
import { DEFAULT_HOTKEY_SETTINGS, type HotkeyOverrideValue } from '@usagii/shared';
import { AppError } from '../src/app/router';
import type { ComputerHost } from '../src/computer-use/control';
import { withStopKeys } from '../src/computer-use/stop-keys';
import { createMemoryHotkeySettingsStore } from '../src/turns/memory-stores';

function setup() {
  const changes: unknown[] = [];
  let code: string | null = null;
  const inner = createMemoryHotkeySettingsStore();
  let broken = false;
  const host: ComputerHost = async <T>(_: string, args: Record<string, unknown>) => {
    if (code) throw new AppError(code);
    changes.push(args.keys);
    return {} as T;
  };
  const store = withStopKeys(
    {
      getSettings: () => inner.getSettings(),
      saveSettings: async (next) => {
        if (broken) throw new Error('disk full');
        return inner.saveSettings(next);
      },
    },
    host,
  );
  return {
    changes,
    save: (overrides: Record<string, HotkeyOverrideValue>) =>
      store.saveSettings({ version: 1, overrides }),
    saved: async () => (await store.getSettings()).settings.overrides,
    refuse: (next: string | null) => {
      code = next;
    },
    breakStore: () => {
      broken = true;
    },
  };
}
const F9 = { 'computer.abort': 'Mod+Shift+F9' };

test('Windows takes the new keys before they are saved, and only when they change', async () => {
  const { save, saved, changes } = setup();
  await save({ 'palette.toggle': 'Mod+K' });
  expect(changes).toEqual([]);
  await save(F9);
  await save({ ...F9, 'palette.toggle': null });
  expect(changes).toEqual(['Mod+Shift+F9']);
  // Back to the default: that is a change too.
  await save({});
  expect(changes).toEqual(['Mod+Shift+F9', 'Mod+Alt+Escape']);
  expect(await saved()).toEqual({});
});

test('keys Windows refuses are not saved, and the old ones stay', async () => {
  const { save, saved, refuse, changes, breakStore } = setup();
  await save(F9);
  refuse('host_abort_keys_taken');
  await expect(save({ 'computer.abort': 'Mod+Shift+F8' })).rejects.toThrow('abort_keys_taken');
  refuse(null);
  for (const keys of [null, 'K', 'Alt+Tab', ['Mod+K', 'Mod+J']]) {
    await expect(save({ 'computer.abort': keys })).rejects.toThrow('keys_');
  }
  expect(await saved()).toEqual(F9);
  expect(changes).toEqual(['Mod+Shift+F9']);
  // Saving itself failed: Windows goes back to the keys that are still saved.
  breakStore();
  await expect(save({ 'computer.abort': 'Mod+Shift+F8' })).rejects.toThrow('disk full');
  expect(changes).toEqual(['Mod+Shift+F9', 'Mod+Shift+F8', 'Mod+Shift+F9']);
});

test('without Windows there is nothing to claim, so saving works', async () => {
  const { save, saved, refuse } = setup();
  refuse('host_unsupported');
  await save(F9);
  expect(await saved()).toEqual(F9);
  expect(DEFAULT_HOTKEY_SETTINGS.overrides).toEqual({});
});
