import { describe, expect, test } from 'bun:test';
import {
  COMPUTER_SETTINGS_DEFAULTS,
  computerSettingsSchema,
  resolveAppSetting,
} from '@usagii/shared';
import { attachComputer } from '../src/app/computer';
import { AppError, AppRouter } from '../src/app/router';

describe('computer use settings', () => {
  test('defaults are off with ask for unlisted apps and pause on', () => {
    expect(COMPUTER_SETTINGS_DEFAULTS).toEqual({
      enabled: false,
      control: true,
      rest: 'ask',
      pause: true,
      apps: [],
    });
    expect(
      computerSettingsSchema.safeParse({ apps: [{ id: 'x', name: 'X', policy: 'allow' }] }).success,
    ).toBe(true);
    expect(computerSettingsSchema.safeParse({ rest: 'allow' }).success).toBe(false);
    expect(resolveAppSetting('computer', { value: {}, projects: {} })).toEqual(
      COMPUTER_SETTINGS_DEFAULTS,
    );
  });
});

describe('computer use on the app channel', () => {
  test('lists open apps sorted without duplicates and reports host failures', async () => {
    const router = new AppRouter();
    let fail = false;
    attachComputer({
      router,
      listWindows: async () => {
        if (fail) throw new Error('no host');
        return [
          { id: 'excel', name: 'Excel' },
          { id: 'figma', name: 'Figma' },
          { id: 'figma', name: 'Figma again' },
          { id: '', name: 'Broken' },
          { id: 'code', name: 42 },
        ];
      },
    });
    expect((await router.call('computer.openApps', {})).apps).toEqual([
      { id: 'excel', name: 'Excel' },
      { id: 'figma', name: 'Figma' },
    ]);
    fail = true;
    try {
      await router.call('computer.openApps', {});
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('unavailable');
      return;
    }
    throw new Error('expected unavailable');
  });
});
