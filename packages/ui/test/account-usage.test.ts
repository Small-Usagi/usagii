import { describe, expect, test } from 'bun:test';
import type { AccountUsage } from '@usagii/shared';
import { createI18n } from '../src/i18n/catalog';
import { connectAccountUsage, formatResetTime } from '../src/lib/account-usage';
import type { AppRpc } from '../src/lib/app-rpc';
import { createUsageMeterRegistry } from '../src/registries';

const claude = (usedPct: number): AccountUsage => ({
  id: 'claude:plan',
  providerId: 'claude-subscription',
  label: 'Claude',
  short: { usedPct },
  weekly: { usedPct: 85, resetsAt: Date.now() + 60_000 },
  readAt: 1,
});

describe('connectAccountUsage', () => {
  test('registers what the engine reports, updates it and takes it off again', async () => {
    let listener: (data: { accounts: AccountUsage[] }) => void = () => {};
    const calls: string[] = [];
    const rpc = {
      call: async (method: string) => {
        calls.push(method);
        return { accounts: [claude(35)] };
      },
      on: (_topic: string, next: typeof listener) => {
        listener = next;
        return () => {};
      },
      onReconnect: () => () => {},
    } as unknown as AppRpc;
    const registry = createUsageMeterRegistry();
    const usage = connectAccountUsage(rpc, registry, {
      i18n: createI18n('en'),
      timeFormat: () => '24h',
    });
    await Bun.sleep(1);
    const meter = registry.get('claude:plan')?.meter();
    expect(meter?.shortLimit).toEqual({ label: '5-hour', pctLeft: 65, resetLabel: '' });
    expect(meter?.weeklyLimit?.pctLeft).toBe(15);
    expect(meter?.weeklyLimit?.resetLabel).toMatch(/^Resets .*\d\d:\d\d$/);
    const refreshed = usage.refresh();
    listener({ accounts: [claude(40)] });
    await refreshed;
    expect(calls).toEqual(['usage.list', 'usage.refresh']);
    expect(registry.get('claude:plan')?.meter()?.shortLimit?.pctLeft).toBe(60);
    listener({ accounts: [] });
    expect(registry.list()).toEqual([]);
    usage.dispose();
  });

  test('months, single models and money left; money without a total has no percentage', async () => {
    const base = { providerId: 'x', label: 'X', readAt: 1 };
    const accounts: AccountUsage[] = [
      {
        ...base,
        id: 'plan',
        weekly: { usedPct: 31 },
        monthly: { usedPct: 25 },
        covers: 'Gemini Models',
        models: [{ name: 'Claude and GPT', kind: 'short', usedPct: 10 }],
      },
      { ...base, id: 'key', balance: { amount: 2.5, of: 10, currency: 'USD' } },
      { ...base, id: 'money', balance: { amount: 4.2, currency: 'USD' } },
    ];
    const rpc = {
      call: async () => ({ accounts }),
      on: () => () => {},
      onReconnect: () => () => {},
    } as unknown as AppRpc;
    const registry = createUsageMeterRegistry();
    const usage = connectAccountUsage(rpc, registry, {
      i18n: createI18n('en'),
      timeFormat: () => '24h',
    });
    await Bun.sleep(1);
    const plan = registry.get('plan')?.meter();
    expect(plan?.weeklyLimit?.label).toBe('Gemini Models, Weekly');
    expect(plan?.monthlyLimit?.pctLeft).toBe(75);
    expect(plan?.modelLimits).toEqual([
      { label: 'Claude and GPT, 5-hour', pctLeft: 90, resetLabel: '' },
    ]);
    expect(registry.get('key')).toMatchObject({ sourceKind: 'credit' });
    expect(registry.get('key')?.meter()?.creditBalance).toEqual({
      label: 'Key limit',
      pctLeft: 25,
      resetLabel: '$2.50 of $10.00',
    });
    const money = registry.get('money')?.meter();
    expect(money?.balance).toBe('$4.20');
    expect(money?.creditBalance).toBeUndefined();
    usage.dispose();
  });

  test('reset times name the day only when it is another one', () => {
    const now = new Date(2026, 11, 24, 2, 0).getTime();
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).getTime();
    expect(formatResetTime(at(24, 6), now, 'en', '24h')).toBe('06:00');
    expect(formatResetTime(at(24, 6), now, 'en', '12h')).toBe('6:00 AM');
    expect(formatResetTime(at(28, 15), now, 'en', '24h')).toContain('Mon');
    expect(formatResetTime(at(31, 15), now, 'en', '24h')).toContain('Dec 31');
  });
});
