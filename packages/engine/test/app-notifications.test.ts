import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  APP_SETTINGS,
  NOTIFICATION_SETTINGS_DEFAULTS,
  notificationSettingsSchema,
  resolveAppSetting,
} from '@usagii/shared';
import { AppError, AppRouter } from '../src/app/router';
import { AppSettingsService, type AppStoreWorker } from '../src/app/settings';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';

function memoryWorker(): AppStoreWorker {
  const db = new Database(':memory:');
  m0040AppSettings.up(db);
  const store = createAppStore(db);
  return {
    async appOp<T>(method: string, input?: unknown): Promise<T> {
      return store[method as keyof AppStore](input as never) as T;
    },
  };
}

describe('notifications settings', () => {
  test('defaults match the redesigned page and parse', () => {
    expect(NOTIFICATION_SETTINGS_DEFAULTS).toEqual({
      when: 'away',
      content: 'message',
      badge: true,
      flash: true,
      events: {
        done: true,
        permission: true,
        question: true,
        problem: true,
        checks: true,
        limits: false,
        update: true,
      },
      minSeconds: '30',
      lowAt: '10',
      doneSound: 'chime',
      waitingSound: 'knock',
      volume: 60,
    });
    expect(notificationSettingsSchema.parse({}).events.limits).toBe(false);
    expect(resolveAppSetting('notifications', { value: {}, projects: {} })).toEqual(
      NOTIFICATION_SETTINGS_DEFAULTS,
    );
  });

  test('saves partial changes and refuses invalid ones', async () => {
    const router = new AppRouter();
    const service = new AppSettingsService(memoryWorker(), router);
    const saved = await service.patch('notifications', {
      when: 'always',
      events: { ...NOTIFICATION_SETTINGS_DEFAULTS.events, limits: true },
      volume: 80,
    });
    expect(saved.value).toMatchObject({
      when: 'always',
      volume: 80,
      events: { limits: true },
    });
    expect(resolveAppSetting('notifications', saved).when).toBe('always');
    await expect(
      router.call('settings.patch', { key: 'notifications', patch: { volume: 101 } }),
    ).rejects.toBeInstanceOf(AppError);
    const reset = await router.call('settings.reset', { key: 'notifications' });
    expect(resolveAppSetting('notifications', reset)).toEqual(NOTIFICATION_SETTINGS_DEFAULTS);
    expect(Object.keys(APP_SETTINGS)).toContain('notifications');
  });
});
