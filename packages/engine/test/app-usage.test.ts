import { describe, expect, test } from 'bun:test';
import type { AccountUsage, Message } from '@usagii/shared';
import { AppRouter } from '../src/app/router';
import { attachUsage, parseClaudeUsage, parseResetTime, type UsageSource } from '../src/app/usage';
import type { DurableChatLifecycle } from '../src/turns/durable-chat';

const NOW = Date.UTC(2026, 11, 23, 17, 0);
const ANSWER = `You are currently using your subscription to power your Claude Code usage

Current session: 35% used · 1h 41m of 5h · resets Dec 24, 6am (Australia/Brisbane)
Current week (all models): 85% used · day 3 of 7 · resets Dec 28, 3pm (Australia/Brisbane)

What's contributing to your usage?
  90%  Start fresh when you switch tasks`;

describe('parseClaudeUsage', () => {
  test('reads both limits and when they start over', () => {
    expect(parseClaudeUsage(ANSWER, NOW)).toEqual({
      short: { usedPct: 35, resetsAt: Date.UTC(2026, 11, 23, 20, 0) },
      weekly: { usedPct: 85, resetsAt: Date.UTC(2026, 11, 28, 5, 0) },
    });
  });
  test('an answer without limits, or without a time it knows, invents nothing', () => {
    expect(parseClaudeUsage('You are using an API key.', NOW)).toBeNull();
    expect(parseClaudeUsage('Current session: 0% used', NOW)).toEqual({ short: { usedPct: 0 } });
    expect(
      parseClaudeUsage('Current week (all models): 9% used\nCurrent week (Opus): 40% used', NOW),
    ).toEqual({
      weekly: { usedPct: 9 },
      models: [{ name: 'Opus', kind: 'weekly', usedPct: 40 }],
    });
    expect(parseClaudeUsage('Current session: 9% used · resets soon', NOW)).toEqual({
      short: { usedPct: 9 },
    });
  });
  test('reset times: minutes, no date, next year, summer time, unknown zone', () => {
    expect(parseResetTime('Dec 24, 6:30am (Asia/Tokyo)', NOW)).toBe(Date.UTC(2026, 11, 23, 21, 30));
    // 02:00 on the 24th in Tokyo.
    expect(parseResetTime('1am (Asia/Tokyo)', NOW)).toBe(Date.UTC(2026, 11, 24, 16, 0));
    expect(parseResetTime('12pm (Asia/Tokyo)', NOW)).toBe(Date.UTC(2026, 11, 24, 3, 0));
    expect(parseResetTime('Jan 2, 1am (UTC)', NOW)).toBe(Date.UTC(2027, 0, 2, 1, 0));
    expect(parseResetTime('Jul 4 at 9am (America/New_York)', Date.UTC(2026, 6, 1))).toBe(
      Date.UTC(2026, 6, 4, 13, 0),
    );
    expect(parseResetTime('6am (Moon/Base)', NOW)).toBeUndefined();
  });
});

function setup(moreSources?: () => Promise<readonly UsageSource[]>) {
  let now = NOW;
  const state = {
    ready: true,
    fails: false,
    reads: 0,
    usage: {
      short: { usedPct: 35, resetsAt: NOW + 3_600_000 },
      weekly: { usedPct: 85 },
    } as Awaited<ReturnType<UsageSource['read']>>,
  };
  const events: AccountUsage[][] = [];
  let observer: DurableChatLifecycle = {};
  const router = new AppRouter();
  router.subscribe((msg: Message) => {
    if (msg.type === 'app.event' && msg.payload.topic === 'usage.changed') {
      events.push((msg.payload.data as { accounts: AccountUsage[] }).accounts);
    }
  });
  const handle = attachUsage({
    router,
    now: () => now,
    tickMs: 2,
    ...(moreSources ? { moreSources } : {}),
    chat: {
      observeLifecycle(next) {
        observer = next;
        return () => {};
      },
    },
    sources: [
      {
        id: 'claude:plan',
        providerId: 'claude-subscription',
        label: 'Claude',
        ready: async () => state.ready,
        read: async () => {
          state.reads += 1;
          if (state.fails) throw new Error('no_answer');
          return state.usage;
        },
      },
    ],
  });
  return {
    state,
    events,
    router,
    handle,
    finishTurn: () => observer.onTurnFinished?.('c', 't', 'completed', 'completed'),
    async pass(ms = 0) {
      now += ms;
      await Bun.sleep(20);
    },
  };
}

describe('attachUsage', () => {
  test('reads once, then every ten minutes, and sooner after a reply', async () => {
    const s = setup();
    await s.pass();
    expect(s.state.reads).toBe(1);
    expect(s.events).toHaveLength(1);
    expect(s.events[0]?.[0]).toMatchObject({ id: 'claude:plan', weekly: { usedPct: 85 } });
    s.finishTurn();
    await s.pass(30_000);
    expect(s.state.reads).toBe(1);
    await s.pass(30_000);
    expect(s.state.reads).toBe(2);
    await s.pass(9 * 60_000);
    expect(s.state.reads).toBe(2);
    await s.pass(60_000);
    expect(s.state.reads).toBe(3);
    // The same numbers aren't sent again.
    expect(s.events).toHaveLength(1);
    await s.handle.dispose?.();
  });

  test('a failure keeps the last numbers, but not those of a limit that started over', async () => {
    const s = setup();
    await s.pass();
    s.state.fails = true;
    await s.pass(11 * 60_000);
    expect((await s.router.call('usage.list', {})).accounts[0]?.short).toBeDefined();
    await s.pass(3_600_000);
    const { accounts } = await s.router.call('usage.list', {});
    expect(accounts[0]?.short).toBeUndefined();
    expect(accounts[0]?.weekly).toEqual({ usedPct: 85 });
    await s.handle.dispose?.();
  });

  test('refresh answers even when nothing changed; a signed-out account disappears', async () => {
    const s = setup();
    await s.pass();
    await s.router.call('usage.refresh', {});
    await s.pass();
    expect([s.state.reads, s.events.length]).toEqual([2, 2]);
    s.state.ready = false;
    await s.router.call('usage.refresh', {});
    await s.pass();
    expect(s.events.at(-1)).toEqual([]);
    await s.handle.dispose?.();
  });

  test('an account that keeps failing is asked less and less, until the user asks', async () => {
    const s = setup();
    s.state.fails = true;
    await s.pass();
    await s.pass(2 * 60_000);
    expect(s.state.reads).toBe(2);
    await s.pass(2 * 60_000);
    expect(s.state.reads).toBe(2);
    await s.pass(2 * 60_000);
    expect(s.state.reads).toBe(3);
    await s.router.call('usage.refresh', {});
    await s.pass();
    expect(s.state.reads).toBe(4);
    await s.handle.dispose?.();
  });

  test('accounts come and go with the providers; money left needs no limit', async () => {
    const balance: UsageSource = {
      id: 'balance:deepseek',
      providerId: 'deepseek',
      label: 'DeepSeek',
      ready: async () => true,
      read: async () => ({ balance: { amount: 4.2, currency: 'USD' } }),
    };
    let more: UsageSource[] = [balance];
    const s = setup(async () => more);
    await s.pass();
    expect(s.events.at(-1)?.map(({ id }) => id)).toEqual(['claude:plan', 'balance:deepseek']);
    more = [];
    await s.pass(60_000);
    expect(s.events.at(-1)?.map(({ id }) => id)).toEqual(['claude:plan']);
    await s.handle.dispose?.();
  });
});
