import { describe, expect, test } from 'bun:test';
import { accountUsageSchema } from '@usagii/shared';
import {
  balanceVendor,
  parseAntigravityUsage,
  parseCodexUsage,
  parseCopilotUsage,
  readBalance,
  type UsageAnswer,
} from '../src/app/usage-readers';

const AT = 1_798_701_810;

/** Every answer must fit what is sent to the window. */
function fits(answer: UsageAnswer): UsageAnswer {
  if (answer) {
    accountUsageSchema.parse({ id: 'a', providerId: 'b', label: 'c', readAt: 1, ...answer });
  }
  return answer;
}

describe('subscriptions', () => {
  test('Codex: windows are told apart by their length, other models are named', () => {
    const main = {
      limitId: 'codex',
      limitName: null,
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: AT },
      secondary: { usedPercent: 140, windowDurationMins: 10_080, resetsAt: null },
    };
    expect(
      fits(
        parseCodexUsage({
          rateLimits: main,
          rateLimitsByLimitId: {
            codex: main,
            other: {
              limitId: 'other',
              limitName: 'Codex Mini',
              primary: { usedPercent: 5, windowDurationMins: 43_200, resetsAt: AT },
              secondary: null,
            },
            unnamed: { limitId: 'unnamed', primary: main.primary },
          },
        }),
      ),
    ).toEqual({
      short: { usedPct: 12, resetsAt: AT * 1_000 },
      weekly: { usedPct: 100 },
      models: [{ name: 'Codex Mini', kind: 'monthly', usedPct: 5, resetsAt: AT * 1_000 }],
    });
  });

  test('Codex: a weekly limit in first place is weekly; one of unknown length is left out', () => {
    expect(
      parseCodexUsage({
        rateLimits: { primary: { usedPercent: 40, windowDurationMins: 10_080 }, secondary: null },
      }),
    ).toEqual({ weekly: { usedPct: 40 } });
    expect(parseCodexUsage({ rateLimits: { primary: { usedPercent: 40 } } })).toBeNull();
    expect(() => parseCodexUsage({})).toThrow();
  });

  const agy = (groups: unknown[]) =>
    parseAntigravityUsage(JSON.stringify({ command: { name: 'usage', data: { groups } } }));

  test('Antigravity: one group needs no name, with two both have theirs', () => {
    // Recorded from agy 1.6.4.
    const gemini = {
      name: 'Gemini Models',
      buckets: [
        {
          id: 'gemini-weekly',
          name: 'Weekly Limit Remaining',
          window: 'weekly',
          remaining_fraction: 0.69,
          reset_time: '2026-12-31T07:20:48Z',
        },
      ],
    };
    const weekly = { usedPct: 31, resetsAt: Date.UTC(2026, 11, 31, 7, 20, 48) };
    expect(fits(agy([gemini]))).toEqual({ weekly });
    expect(
      fits(
        agy([
          gemini,
          { name: 'Claude and GPT', buckets: [{ window: '5h', remaining_fraction: 1 }] },
        ]),
      ),
    ).toEqual({
      weekly,
      covers: 'Gemini Models',
      models: [{ name: 'Claude and GPT', kind: 'short', usedPct: 0 }],
    });
    expect(
      agy([{ name: 'New', buckets: [{ window: 'yearly', remaining_fraction: 1 }] }]),
    ).toBeNull();
    expect(() => parseAntigravityUsage('Error: Please sign in to view account usage.')).toThrow();
  });

  test('Copilot: premium requests of the month; an unlimited plan has no limit', () => {
    const quota = (entitlementRequests: number, usedRequests: number) => ({
      quotaSnapshots: { premium_interactions: { entitlementRequests, usedRequests } },
    });
    expect(fits(parseCopilotUsage(quota(300, 75)))).toEqual({ monthly: { usedPct: 25 } });
    expect(parseCopilotUsage(quota(300, 400))).toEqual({ monthly: { usedPct: 100 } });
    expect(parseCopilotUsage(quota(-1, 75))).toBeNull();
    expect(parseCopilotUsage({ quotaSnapshots: {} })).toBeNull();
  });
});

describe('API keys', () => {
  const read = async (baseUrl: string, answer: unknown, status = 200) => {
    const vendor = balanceVendor(baseUrl);
    if (!vendor) throw new Error('no vendor');
    const calls: { url: string; init: RequestInit }[] = [];
    const usage = await readBalance(vendor, 'sk-1', async (url, init) => {
      calls.push({ url, init });
      return Response.json(answer, { status });
    });
    return { usage: fits(usage), calls };
  };

  test('only the vendor itself is asked, over https and without following redirects', async () => {
    for (const url of [
      'http://api.deepseek.com',
      'https://api.deepseek.com.example.org',
      'https://example.org/api.deepseek.com',
      'https://api.deepseek.com:8443',
      'not an address',
    ]) {
      expect(balanceVendor(url)).toBeUndefined();
    }
    const { calls } = await read('https://api.deepseek.com/anthropic', {
      is_available: true,
      balance_infos: [{ currency: 'USD', total_balance: '1' }],
    });
    expect(calls[0]?.url).toBe('https://api.deepseek.com/user/balance');
    expect(calls[0]?.init).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer sk-1' },
    });
  });

  test('DeepSeek shows the currency that holds money, and zero when there is none', async () => {
    const infos = (cny: string, usd: string) => ({
      balance_infos: [
        { currency: 'CNY', total_balance: cny },
        { currency: 'USD', total_balance: usd },
      ],
    });
    const url = 'https://api.deepseek.com';
    expect((await read(url, infos('0.00', '4.20'))).usage).toEqual({
      balance: { amount: 4.2, currency: 'USD' },
    });
    expect((await read(url, infos('0.00', '0.00'))).usage).toEqual({
      balance: { amount: 0, currency: 'CNY' },
    });
  });

  test('Kimi: each site has its own currency', async () => {
    const answer = { data: { available_balance: 49.5 } };
    expect((await read('https://api.moonshot.ai/v1', answer)).usage).toEqual({
      balance: { amount: 49.5, currency: 'USD' },
    });
    expect((await read('https://api.moonshot.cn/v1', answer)).usage).toEqual({
      balance: { amount: 49.5, currency: 'CNY' },
    });
  });

  test('OpenRouter: only a key with a limit has something to show', async () => {
    const url = 'https://openrouter.ai/api/v1';
    expect((await read(url, { data: { limit: 10, limit_remaining: -1 } })).usage).toEqual({
      balance: { amount: 0, of: 10, currency: 'USD' },
    });
    expect((await read(url, { data: { limit: null, limit_remaining: null } })).usage).toBeNull();
  });

  test('a refused key is a failure, not an empty account', async () => {
    await expect(read('https://api.moonshot.ai/v1', {}, 401)).rejects.toThrow('no_answer');
  });
});
