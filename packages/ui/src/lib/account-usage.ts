import type { AccountUsage, TimeFormat, UsageWindow } from '@usagii/shared';
import { createSignal } from 'solid-js';
import type { I18nInstance } from '../i18n/catalog';
import type { UsageMeterRegistry, UsageMeterWindowSpec } from '../registries';
import type { AppRpc } from './app-rpc';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

/** `18:30` today, `Mon 15:00` within a week, else with the date. */
export function formatResetTime(
  at: number,
  now: number,
  locale: string,
  timeFormat: TimeFormat,
): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const day: Intl.DateTimeFormatOptions = today
    ? {}
    : at - now < 6 * 86_400_000
      ? { weekday: 'short' }
      : { month: 'short', day: 'numeric' };
  return new Intl.DateTimeFormat(locale, {
    ...day,
    hour: timeFormat === '12h' ? 'numeric' : '2-digit',
    minute: '2-digit',
    hourCycle: timeFormat === '12h' ? 'h12' : 'h23',
  }).format(at);
}

/**
 * Keeps one registered meter per account the engine reads usage of, so the rings in the sidebar and
 * Settings → Usage show it. An account the engine stops reporting is taken off again.
 */
export function connectAccountUsage(
  rpc: AppRpc,
  registry: UsageMeterRegistry,
  view: { readonly i18n: I18nInstance; readonly timeFormat: () => TimeFormat },
): { refresh(): Promise<void>; dispose(): void } {
  const { i18n } = view;
  const [accounts, setAccounts] = createSignal<readonly AccountUsage[]>([], EXTERNAL_STORE_SIGNAL);
  const registered = new Map<string, () => void>();
  let changes = 0;
  const waiting = new Set<() => void>();

  const spec = (window: UsageWindow | undefined, label: string): UsageMeterWindowSpec | undefined =>
    window && {
      label,
      pctLeft: Math.round(100 - window.usedPct),
      resetLabel: window.resetsAt
        ? i18n.t('usage.resetsAt', {
            time: formatResetTime(window.resetsAt, Date.now(), i18n.locale(), view.timeFormat()),
          })
        : '',
    };
  const money = ({ currency }: { readonly currency: string }, value: number): string =>
    new Intl.NumberFormat(i18n.locale(), {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    }).format(value);
  const apply = (next: readonly AccountUsage[]): void => {
    changes += 1;
    syncFlush(() => setAccounts(next));
    for (const [id, remove] of registered) {
      if (next.some((account) => account.id === id)) continue;
      remove();
      registered.delete(id);
    }
    for (const { id, providerId, label, ...limits } of next) {
      if (registered.has(id)) continue;
      const meter = () => {
        const account = accounts().find((other) => other.id === id);
        if (!account) return null;
        const { balance, covers } = account;
        const names = {
          short: i18n.t('shell.usage.fiveHour'),
          weekly: i18n.t('shell.usage.weekly'),
          monthly: i18n.t('shell.usage.monthly'),
        };
        const named = (name: string | undefined, kind: keyof typeof names): string =>
          name ? i18n.t('usage.modelLimit', { model: name, limit: names[kind] }) : names[kind];
        const short = spec(account.short, named(covers, 'short'));
        const weekly = spec(account.weekly, named(covers, 'weekly'));
        const monthly = spec(account.monthly, named(covers, 'monthly'));
        const modelLimits = account.models?.flatMap(
          (window) => spec(window, named(window.name, window.kind)) ?? [],
        );
        return {
          id,
          providerId,
          label,
          billing: balance ? ('credit' as const) : ('quota' as const),
          ...(short ? { shortLimit: short } : {}),
          ...(weekly ? { weeklyLimit: weekly } : {}),
          ...(monthly ? { monthlyLimit: monthly } : {}),
          ...(modelLimits?.length ? { modelLimits } : {}),
          ...(balance?.of
            ? {
                creditBalance: {
                  label: i18n.t('usage.keyLimit'),
                  pctLeft: Math.round(Math.max(0, Math.min(1, balance.amount / balance.of)) * 100),
                  resetLabel: i18n.t('usage.amountOf', {
                    left: money(balance, balance.amount),
                    total: money(balance, balance.of),
                  }),
                },
              }
            : balance
              ? { balance: money(balance, balance.amount) }
              : {}),
        };
      };
      registered.set(
        id,
        registry.register({
          id,
          providerId,
          label,
          sourceKind: limits.balance ? 'credit' : 'quota',
          meter,
        }),
      );
    }
  };
  const load = (): void => {
    const before = changes;
    rpc.call('usage.list').then(
      (result) => {
        // An event that came in meanwhile is newer.
        if (changes === before) apply(result.accounts);
      },
      () => undefined,
    );
  };

  const stops = [
    rpc.on('usage.changed', (data) => {
      apply(data.accounts);
      for (const done of waiting) done();
    }),
    rpc.onReconnect(load),
  ];
  load();
  return {
    /** Asks the vendors again; resolves once they answered. */
    refresh() {
      return new Promise((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, 35_000);
        waiting.add(done);
        rpc.call('usage.refresh').catch(done);
      });
    },
    dispose() {
      for (const stop of stops) stop();
      for (const remove of registered.values()) remove();
      registered.clear();
      for (const done of waiting) done();
    },
  };
}
