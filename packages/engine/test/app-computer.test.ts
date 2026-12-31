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
          { id: 'excel', name: 'Excel', path: 'c:\\office\\excel.exe' },
          { id: 'figma', name: 'Figma' },
          { id: 'figma', name: 'Figma again' },
          { id: '', name: 'Broken' },
          { id: 'code', name: 42 },
        ];
      },
      stopEverything: async () => undefined,
      host: async () => ({}),
    });
    expect((await router.call('computer.openApps', {})).apps).toEqual([
      { id: 'excel', name: 'Excel', path: 'c:\\office\\excel.exe' },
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

  test('tries keys for the stop shortcut, and holds it only while Settings records', async () => {
    const router = new AppRouter();
    const host: [string, object][] = [];
    let code: string | null = null;
    attachComputer({
      router,
      listWindows: async () => [],
      stopEverything: async () => undefined,
      host: async (kind, args) => {
        host.push([kind, args]);
        if (code) throw new AppError(code);
        return {};
      },
    });
    const check = async (keys: string) =>
      (await router.call('computer.abortKeys.check', { keys })).problem;
    // Judged here, so Windows isn't even asked.
    expect(await check('K')).toBe('too_simple');
    expect(await check('Alt+Tab')).toBe('reserved');
    expect(host).toEqual([]);
    expect(await check('Mod+Shift+F9')).toBeNull();
    code = 'host_abort_keys_taken';
    expect(await check('Mod+Shift+F9')).toBe('taken');
    code = 'host_unsupported';
    expect(await check('Mod+Shift+F9')).toBeNull();
    code = 'host_timeout';
    await expect(check('Mod+Shift+F9')).rejects.toThrow('unavailable');

    host.length = 0;
    await router.call('computer.abortKeys.recording', { on: true });
    await router.call('computer.abortKeys.recording', { on: false });
    expect(host).toEqual([
      ['computer.abort_keys.hold', { ms: 8_000 }],
      ['computer.abort_keys.hold', { ms: 0 }],
    ]);
  });
});
