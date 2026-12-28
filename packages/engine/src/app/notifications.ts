import type { AccountUsage, NotificationEventId, NotificationSettings } from '@usagii/shared';
import type { DurableChatLifecycle } from '../turns/lifecycle';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import type { HostBridge } from './host';
import type { AppRouter } from './router';

type Locale = 'en' | 'ja' | 'zh-Hans' | 'zh-Hant';

const WAITING: ReadonlySet<NotificationEventId> = new Set(['permission', 'question', 'problem']);

/** What happened, for when the notification must not repeat the chat's own words. */
const TEXT: Readonly<Record<Locale, Readonly<Record<NotificationEventId, string>>>> = {
  en: {
    done: 'Agent is done',
    permission: 'Agent needs permission',
    question: 'Agent asks a question',
    problem: 'The reply stopped with an error',
    checks: 'Checks failed',
    limits: 'A plan runs low',
    update: 'An update is ready',
  },
  ja: {
    done: 'エージェントが完了しました',
    permission: 'エージェントが許可を求めています',
    question: 'エージェントから質問があります',
    problem: '返信がエラーで止まりました',
    checks: 'チェックに失敗しました',
    limits: 'プランの残りが少なくなっています',
    update: 'アップデートがあります',
  },
  'zh-Hans': {
    done: 'Agent 已完成',
    permission: 'Agent 需要许可',
    question: 'Agent 有问题要问你',
    problem: '回复因错误而停止',
    checks: '检查未通过',
    limits: '套餐余量不足',
    update: '有可用更新',
  },
  'zh-Hant': {
    done: 'Agent 已完成',
    permission: 'Agent 需要許可',
    question: 'Agent 有問題要問你',
    problem: '回覆因錯誤而停止',
    checks: '檢查未通過',
    limits: '方案餘量不足',
    update: '有可用更新',
  },
};

/** Words for a plan's limits. */
const LIMIT_TEXT: Readonly<
  Record<Locale, Readonly<Record<'short' | 'weekly' | 'monthly' | 'left' | 'reset', string>>>
> = {
  en: {
    short: '5-hour limit',
    weekly: 'Weekly limit',
    monthly: 'Monthly limit',
    left: '{pct}% left',
    reset: 'full again',
  },
  ja: {
    short: '5時間の上限',
    weekly: '週の上限',
    monthly: '月の上限',
    left: '残り{pct}%',
    reset: 'リセットされました',
  },
  'zh-Hans': {
    short: '5 小时限额',
    weekly: '每周限额',
    monthly: '每月限额',
    left: '剩余 {pct}%',
    reset: '已重置',
  },
  'zh-Hant': {
    short: '5 小時限額',
    weekly: '每週限額',
    monthly: '每月限額',
    left: '剩餘 {pct}%',
    reset: '已重設',
  },
};

export interface NotificationPlan {
  /** Shown by Windows (or the computer Usagii runs on). */
  readonly system: boolean;
  /** Shown inside Usagii. */
  readonly toast: boolean;
  readonly sound: 'done' | 'waiting' | undefined;
  readonly flash: boolean;
  /** Counts on the taskbar icon until the chat is looked at. */
  readonly unread: boolean;
}

/** Decides what one event does, from the settings and what the user is looking at. */
export function planNotification(input: {
  readonly settings: NotificationSettings;
  readonly kind: NotificationEventId;
  /** The window is in front. */
  readonly focused: boolean;
  /** The event's chat is on screen in a window that is in front. */
  readonly looking: boolean;
  /** Length of the finished reply. */
  readonly durationMs?: number;
}): NotificationPlan {
  const { settings, kind, focused, looking } = input;
  const tooShort = kind === 'done' && (input.durationMs ?? 0) < Number(settings.minSeconds) * 1000;
  const wanted = settings.events[kind] && !tooShort;
  const popup = wanted && (settings.when === 'always' || (settings.when === 'away' && !looking));
  const system = popup && settings.system && !focused;
  const audible = wanted && (settings.when === 'always' || !looking);
  return {
    system,
    toast: popup && !system,
    sound: !audible
      ? undefined
      : kind === 'done'
        ? 'done'
        : WAITING.has(kind) || kind === 'checks'
          ? 'waiting'
          : undefined,
    flash: wanted && settings.flash && !focused && (kind === 'permission' || kind === 'question'),
    unread: settings.events[kind] && !looking,
  };
}

/** The first readable line of a reply, without Markdown marks. */
export function firstLine(reply: string): string {
  for (const raw of reply.split('\n')) {
    const line = raw
      .replace(/^[\s>#*\-`]+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`]{1,3}/g, '')
      .trim();
    if (line) return line.slice(0, 300);
  }
  return '';
}

export interface AttachNotificationsDeps {
  readonly router: AppRouter;
  readonly host: Pick<HostBridge, 'request' | 'onNotice'>;
  readonly settings: {
    get(key: 'notifications'): Promise<NotificationSettings>;
    onChange(key: 'notifications', listener: () => void): () => void;
  };
  readonly chat: {
    observeLifecycle(observer: DurableChatLifecycle): () => void;
    isTurnActive(threadId: string): boolean;
    describeThread(
      threadId: string,
      turnId?: string,
    ): Promise<{ readonly title: string; readonly project: string | null; readonly reply: string }>;
  };
  /** Whether the chat's project switched its notifications on or off; `null` follows the app. */
  readonly projectChoice?: (threadId: string) => Promise<boolean | null>;
  readonly now?: () => number;
  /** How long a finished chat must stay idle before it counts as done. */
  readonly settleMs?: number;
}

interface NotifyInput {
  readonly kind: NotificationEventId;
  readonly threadId?: string;
  readonly turnId?: string;
  readonly text?: string;
  readonly title?: string;
  readonly durationMs?: number;
}

/**
 * @primitive attachNotifications
 * @invariants
 * - Turns chat events into system notifications, in-app notices, sounds, the taskbar count and flashing, as the
 *   `notifications` setting says. `planNotification` decides; the desktop host only shows.
 * - A system notification is used only while the window is not in front; in front, the notice is in the app.
 * - "Done" waits until the chat is idle: a queued message or an automatic fix that starts right after keeps it quiet.
 * - An answered permission or an opened chat takes its notifications and its count away.
 * - `content` limits the words: `chat` never sends message text, `project` never sends the chat's name.
 * - A host that can't show it (no desktop, blocked) falls back to the in-app notice.
 * @consumers `registerNotificationsFeature`, `packages/engine/test/app-notifications.test.ts`
 */
export function attachNotifications(deps: AttachNotificationsDeps): {
  notify(input: NotifyInput): Promise<void>;
  /** Says once that a limit runs low, and once that it started over. */
  watchLimits(accounts: readonly AccountUsage[]): Promise<void>;
  dispose(): void;
} {
  const { router, host, settings, chat } = deps;
  const now = deps.now ?? Date.now;
  const started = new Map<string, number>();
  const checksFailed = new Set<string>();
  /** Chat -> requests that wait for the user. */
  const waiting = new Map<string, Set<string>>();
  const unread = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let viewing: ReadonlySet<string> = new Set();
  let locale: Locale = 'en';
  let focused = true;
  let shownCount = 0;

  const ask = (kind: string, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> =>
    host.request(kind, args, { timeoutMs: 5_000 });
  const tell = (kind: string, args: Readonly<Record<string, unknown>> = {}): void => {
    void ask(kind, args).catch(() => undefined);
  };

  const updateBadge = async (): Promise<void> => {
    const count = (await settings.get('notifications')).badge ? unread.size : 0;
    if (count === shownCount) return;
    shownCount = count;
    tell('taskbar.badge', { count });
  };
  const seen = (threadId: string): void => {
    tell('notify.clear', { threadId });
    if (unread.delete(threadId)) void updateBadge();
  };
  const seenOnScreen = (): void => {
    if (focused) for (const threadId of viewing) if (unread.has(threadId)) seen(threadId);
  };

  const notify = async (input: NotifyInput): Promise<void> => {
    const { kind, threadId } = input;
    const saved = await settings.get('notifications');
    const choice = threadId ? await deps.projectChoice?.(threadId).catch(() => null) : null;
    if (choice === false) return;
    const current =
      choice === true && saved.when === 'never' ? { ...saved, when: 'away' as const } : saved;
    // The host knows best; without one the last thing it said counts.
    const state = (await ask('attention.state').catch(() => null)) as { focused?: unknown } | null;
    if (typeof state?.focused === 'boolean') focused = state.focused;
    const plan = planNotification({
      settings: current,
      kind,
      focused,
      looking: focused && threadId !== undefined && viewing.has(threadId),
      ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
    });
    if (plan.unread && threadId) {
      unread.add(threadId);
      void updateBadge();
    }
    if (plan.flash) tell('taskbar.flash', { on: true });
    if (!plan.system && !plan.toast && !plan.sound) return;

    const what = TEXT[locale][kind];
    let title = input.title ?? 'Usagii';
    let body = input.text || what;
    if (threadId) {
      const about = await chat.describeThread(threadId, input.turnId).catch(() => null);
      const words = input.text || firstLine(about?.reply ?? '');
      title = (current.content === 'project' ? about?.project : about?.title) || 'Usagii';
      body =
        current.content !== 'message' || !words
          ? what
          : kind === 'done'
            ? words
            : `${what}: ${words}`;
    }
    title = title.slice(0, 200);
    body = body.slice(0, 500);
    const link = threadId ? { threadId } : {};
    let toast = plan.toast;
    if (plan.system) {
      toast = await ask('notify.show', { title, body, ...link }).then(
        () => false,
        () => true,
      );
    }
    router.emit('notifications.show', {
      kind,
      ...link,
      title,
      body,
      toast,
      ...(plan.sound ? { sound: plan.sound } : {}),
    });
  };
  const report = (input: NotifyInput): void => {
    void notify(input).catch((error: unknown) => {
      console.error(
        `usagii-engine: notification failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };

  const stops = [
    chat.observeLifecycle({
      onTurnStarted: (threadId, turnId) => {
        started.set(turnId, now());
        if (started.size > 256) started.delete(started.keys().next().value ?? turnId);
        void threadId;
      },
      onChecksFailed: (_threadId, turnId) => {
        checksFailed.add(turnId);
      },
      onTurnFinished: (threadId, turnId, _status, reason) => {
        const durationMs = now() - (started.get(turnId) ?? now());
        started.delete(turnId);
        const failedChecks = checksFailed.delete(turnId);
        if (waiting.delete(threadId)) {
          seen(threadId);
          if (waiting.size === 0) tell('taskbar.flash', { on: false });
        }
        if (reason === 'requested') return;
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (reason !== 'completed') report({ kind: 'problem', threadId });
          else if (failedChecks) report({ kind: 'checks', threadId });
          else if (!chat.isTurnActive(threadId)) {
            report({ kind: 'done', threadId, turnId, durationMs });
          }
        }, deps.settleMs ?? 400);
        timers.add(timer);
      },
      onApprovalPending: (threadId, requestId, title) => {
        const requests = waiting.get(threadId) ?? new Set();
        waiting.set(threadId, requests.add(requestId));
        report({ kind: 'permission', threadId, text: title });
      },
      onApprovalSettled: (threadId, requestId) => {
        const requests = waiting.get(threadId);
        if (!requests?.delete(requestId) || requests.size > 0) return;
        waiting.delete(threadId);
        seen(threadId);
        if (waiting.size === 0) tell('taskbar.flash', { on: false });
      },
      onQuestionPending: (threadId, question, blockId) => {
        const key = `question:${blockId ?? 'pending'}`;
        const requests = waiting.get(threadId) ?? new Set();
        waiting.set(threadId, requests.add(key));
        report({ kind: 'question', threadId, text: question });
      },
      onQuestionSettled: (threadId, blockId) => {
        const requests = waiting.get(threadId);
        if (!requests?.delete(`question:${blockId}`) || requests.size > 0) return;
        waiting.delete(threadId);
        seen(threadId);
        if (waiting.size === 0) tell('taskbar.flash', { on: false });
      },
    }),
    host.onNotice('window.focus', (data) => {
      focused = data.focused === true;
      seenOnScreen();
    }),
    host.onNotice('notification.clicked', ({ threadId }) => {
      if (typeof threadId === 'string') router.emit('notifications.open', { threadId });
    }),
    settings.onChange('notifications', () => void updateBadge()),
  ];

  router.handle('notifications.viewing', (state) => {
    viewing = new Set(state.threadIds);
    locale = state.locale;
    seenOnScreen();
    return {};
  });
  router.handle('notifications.test', async ({ title, body }) => {
    const current = await settings.get('notifications');
    if (current.system) {
      try {
        await ask('notify.show', { title, body });
        return { shown: 'system' as const };
      } catch {
        // Fall through to the notice inside the app.
      }
    }
    router.emit('notifications.show', { kind: 'done', title, body, toast: true });
    return { shown: 'app' as const };
  });

  /** Limits that were announced as low, until they start over. */
  const low = new Set<string>();
  const watchLimits = async (accounts: readonly AccountUsage[]): Promise<void> => {
    const lowAt = Number((await settings.get('notifications')).lowAt);
    const words = LIMIT_TEXT[locale];
    for (const account of accounts) {
      for (const name of ['short', 'weekly', 'monthly'] as const) {
        const window = account[name];
        if (!window) continue;
        const key = `${account.id}:${name}`;
        const left = Math.round(100 - window.usedPct);
        const isLow = left <= lowAt;
        if (isLow === low.has(key)) continue;
        if (isLow) low.add(key);
        else low.delete(key);
        const state = isLow ? words.left.replace('{pct}', String(left)) : words.reset;
        report({ kind: 'limits', title: account.label, text: `${words[name]}: ${state}` });
      }
    }
  };

  return {
    notify,
    watchLimits,
    dispose() {
      for (const stop of stops) stop();
      for (const timer of timers) clearTimeout(timer);
    },
  };
}

/** Notifications, sounds and taskbar alerts. */
export function registerNotificationsFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const { notify, watchLimits, dispose } = attachNotifications({
    ...ctx,
    projectChoice: async (threadId) =>
      (await ctx.projectOverrides.get(await ctx.chat.chatRoot({ threadId })))?.notifications ??
      null,
  });
  // One notice per version, however often the check runs.
  let announced: string | undefined;
  const stop = ctx.router.subscribe((msg) => {
    if (msg.type !== 'app.event') return;
    if (msg.payload.topic === 'usage.changed') {
      const { accounts } = msg.payload.data as { accounts: readonly AccountUsage[] };
      void watchLimits(accounts).catch(() => undefined);
    }
    if (msg.payload.topic !== 'updates.checked') return;
    const { status, version } = msg.payload.data as { status?: string; version?: string };
    if (status !== 'available' || !version || version === announced) return;
    announced = version;
    void notify({ kind: 'update', text: `Usagii ${version}` }).catch(() => undefined);
  });
  return {
    dispose() {
      stop();
      dispose();
    },
  };
}
