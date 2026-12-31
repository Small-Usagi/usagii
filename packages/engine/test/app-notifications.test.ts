import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  APP_SETTINGS,
  type Message,
  NOTIFICATION_SETTINGS_DEFAULTS,
  type NotificationSettings,
  notificationSettingsSchema,
  resolveAppSetting,
} from '@usagii/shared';
import { attachNotifications, firstLine, planNotification } from '../src/app/notifications';
import { AppError, AppRouter } from '../src/app/router';
import { AppSettingsService, type AppStoreWorker } from '../src/app/settings';
import { type AppStore, createAppStore } from '../src/db/app-store';
import { m0040AppSettings } from '../src/db/migrations/0040-app-settings';
import { m0042NewSessionDrafts } from '../src/db/migrations/0042-new-session-drafts';
import type { DurableChatLifecycle } from '../src/turns/lifecycle';

function memoryWorker(): AppStoreWorker {
  const db = new Database(':memory:');
  m0040AppSettings.up(db);
  m0042NewSessionDrafts.up(db);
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
      system: true,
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

const CHAT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function service(options: { focused?: boolean; hostFails?: boolean } = {}) {
  let current: NotificationSettings = { ...NOTIFICATION_SETTINGS_DEFAULTS, minSeconds: '0' };
  let focused = options.focused ?? false;
  const asked: [string, unknown][] = [];
  const events: [string, unknown][] = [];
  const active = new Set<string>();
  const changed = new Set<() => void>();
  const notices = new Map<string, (data: Readonly<Record<string, unknown>>) => void>();
  let observer: DurableChatLifecycle = {};
  const router = new AppRouter();
  router.subscribe((msg: Message) => {
    if (msg.type === 'app.event') events.push([msg.payload.topic, msg.payload.data]);
  });
  const service = attachNotifications({
    router,
    host: {
      async request<T>(kind: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
        if (kind === 'attention.state') return { focused } as T;
        asked.push([kind, args]);
        if (options.hostFails) throw new AppError('host_not_shown');
        return {} as T;
      },
      onNotice(kind, listener) {
        notices.set(kind, listener);
        return () => notices.delete(kind);
      },
    },
    settings: {
      get: async () => current,
      onChange(_key, listener) {
        changed.add(listener);
        return () => changed.delete(listener);
      },
    },
    chat: {
      observeLifecycle(next) {
        observer = next;
        return () => {};
      },
      isTurnActive: (threadId) => active.has(threadId),
      describeThread: async (_threadId, turnId) => ({
        title: 'Fix login',
        project: 'shop-web',
        reply: turnId ? '\n## All **14 tests** pass\nMore.' : '',
      }),
    },
    settleMs: 0,
  });
  return {
    watchLimits: service.watchLimits,
    router,
    asked,
    events,
    active,
    observer: () => observer,
    set(patch: Partial<NotificationSettings>) {
      current = { ...current, ...patch };
      for (const listener of changed) listener();
    },
    focus(on: boolean) {
      focused = on;
      notices.get('window.focus')?.({ focused: on });
    },
    click: (threadId: string) => notices.get('notification.clicked')?.({ threadId }),
    settle: () => Bun.sleep(15),
  };
}

describe('planNotification', () => {
  const settings = NOTIFICATION_SETTINGS_DEFAULTS;
  const base = { settings, kind: 'done', durationMs: 60_000 } as const;
  test('goes to the computer while away, inside the app in front, nowhere while looking', () => {
    expect(planNotification({ ...base, focused: false, looking: false })).toMatchObject({
      system: true,
      toast: false,
      sound: 'done',
      unread: true,
    });
    expect(planNotification({ ...base, focused: true, looking: false })).toMatchObject({
      system: false,
      toast: true,
    });
    expect(planNotification({ ...base, focused: true, looking: true })).toEqual({
      system: false,
      toast: false,
      sound: undefined,
      flash: false,
      unread: false,
    });
  });
  test('follows the switches', () => {
    const away = { ...base, focused: false, looking: false } as const;
    const off = planNotification({ ...away, settings: { ...settings, system: false } });
    expect([off.system, off.toast]).toEqual([false, true]);
    const never = planNotification({ ...away, settings: { ...settings, when: 'never' } });
    expect([never.system, never.toast, never.sound]).toEqual([false, false, 'done']);
    const short = planNotification({ ...away, durationMs: 5_000 });
    expect([short.system, short.sound, short.unread]).toEqual([false, undefined, true]);
    expect(planNotification({ ...away, kind: 'permission' }).flash).toBe(true);
    expect(planNotification({ ...away, kind: 'limits' }).system).toBe(false);
  });
});

describe('attachNotifications', () => {
  test('a finished reply names the chat and its first line, and counts until the chat is seen', async () => {
    const s = service();
    s.observer().onTurnStarted?.(CHAT, 't1');
    s.observer().onTurnFinished?.(CHAT, 't1', 'completed', 'completed');
    await s.settle();
    expect(s.asked).toEqual([
      ['taskbar.badge', { count: 1 }],
      ['notify.show', { title: 'Fix login', body: 'All 14 tests pass', threadId: CHAT }],
    ]);
    expect(s.events.at(-1)).toEqual([
      'notifications.show',
      {
        kind: 'done',
        threadId: CHAT,
        title: 'Fix login',
        body: 'All 14 tests pass',
        toast: false,
        sound: 'done',
      },
    ]);
    await s.router.call('notifications.viewing', { threadIds: [CHAT], locale: 'en' });
    expect(s.asked).toHaveLength(2);
    s.focus(true);
    await s.settle();
    expect(s.asked.slice(2)).toEqual([
      ['notify.clear', { threadId: CHAT }],
      ['taskbar.badge', { count: 0 }],
    ]);
  });

  test('stays quiet after a stop, and while the chat goes on by itself', async () => {
    const s = service();
    s.observer().onTurnFinished?.(CHAT, 't1', 'stopped', 'requested');
    s.active.add(OTHER);
    s.observer().onTurnFinished?.(OTHER, 't2', 'completed', 'completed');
    await s.settle();
    expect([s.asked, s.events]).toEqual([[], []]);
  });

  test('a permission flashes until it is answered; the words follow the text setting', async () => {
    const s = service();
    s.set({ content: 'project' });
    s.observer().onApprovalPending?.(CHAT, 'r1', 'rm -rf secret');
    await s.settle();
    expect(s.asked).toContainEqual(['taskbar.flash', { on: true }]);
    expect(s.asked).toContainEqual([
      'notify.show',
      { title: 'shop-web', body: 'Agent needs permission', threadId: CHAT },
    ]);
    s.observer().onApprovalSettled?.(CHAT, 'r1', 'allow_once');
    await s.settle();
    expect(s.asked).toContainEqual(['notify.clear', { threadId: CHAT }]);
    expect(s.asked).toContainEqual(['taskbar.flash', { on: false }]);
    s.set({ content: 'message' });
    s.observer().onQuestionPending?.(CHAT, 'Which color?', 'blk-1');
    await s.settle();
    expect(s.asked.at(-1)).toEqual([
      'notify.show',
      { title: 'Fix login', body: 'Agent asks a question: Which color?', threadId: CHAT },
    ]);
    s.observer().onQuestionSettled?.(CHAT, 'blk-1');
    await s.settle();
    const afterSettle = s.asked.slice(-3);
    expect(afterSettle).toContainEqual(['notify.clear', { threadId: CHAT }]);
    expect(afterSettle).toContainEqual(['taskbar.flash', { on: false }]);
    expect(afterSettle).toContainEqual(['taskbar.badge', { count: 0 }]);
  });

  test('stopping a turn takes its unanswered request out of the count', async () => {
    const s = service();
    s.observer().onApprovalPending?.(CHAT, 'r1', 'rm -rf secret');
    await s.settle();
    expect(s.asked).toContainEqual(['taskbar.badge', { count: 1 }]);
    s.observer().onTurnFinished?.(CHAT, 't1', 'stopped', 'requested');
    await s.settle();
    expect(s.asked).toContainEqual(['notify.clear', { threadId: CHAT }]);
    expect(s.asked).toContainEqual(['taskbar.badge', { count: 0 }]);
  });

  test('failed replies and failed checks say so', async () => {
    const s = service({ focused: true });
    s.observer().onTurnFinished?.(CHAT, 't1', 'stopped', 'adapter_failed');
    s.observer().onChecksFailed?.(OTHER, 't2');
    s.observer().onTurnFinished?.(OTHER, 't2', 'completed', 'completed');
    await s.settle();
    const shown = s.events.map(([, data]) => data as { kind: string; toast: boolean });
    expect(shown.map((e) => [e.kind, e.toast])).toEqual([
      ['problem', true],
      ['checks', true],
    ]);
  });

  test('a low plan is announced once, and again when it starts over', async () => {
    const s = service();
    s.set({ events: { ...NOTIFICATION_SETTINGS_DEFAULTS.events, limits: true }, lowAt: '10' });
    const plan = (usedPct: number) => [
      {
        id: 'claude:plan',
        providerId: 'claude-subscription',
        label: 'Claude',
        weekly: { usedPct },
        readAt: 1,
      },
    ];
    for (const used of [85, 91, 95, 2, 3]) {
      await s.watchLimits(plan(used));
      await s.settle();
    }
    expect(s.asked.filter(([kind]) => kind === 'notify.show').map(([, args]) => args)).toEqual([
      { title: 'Claude', body: 'Weekly limit: 9% left' },
      { title: 'Claude', body: 'Weekly limit: full again' },
    ]);
  });

  test('falls back to a notice in the app, and a click opens the chat', async () => {
    const s = service({ hostFails: true });
    expect(await s.router.call('notifications.test', { title: 'A', body: 'B' })).toEqual({
      shown: 'app',
    });
    expect(s.events.at(-1)).toEqual([
      'notifications.show',
      { kind: 'done', title: 'A', body: 'B', toast: true },
    ]);
    s.click(CHAT);
    expect(s.events.at(-1)).toEqual(['notifications.open', { threadId: CHAT }]);
    const ok = service();
    expect(await ok.router.call('notifications.test', { title: 'A', body: 'B' })).toEqual({
      shown: 'system',
    });
  });

  test('firstLine drops Markdown marks', () => {
    expect(firstLine('\n\n- **Done**: see [the file](a.ts)\nx')).toBe('Done: see the file');
    expect(firstLine('  \n')).toBe('');
  });
});
