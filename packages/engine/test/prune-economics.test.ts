import { describe, expect, test } from 'bun:test';
import { cachePricesFor, evaluatePruneCacheImpact } from '../src/context/prune-economics';

const base = {
  itemTokens: 8_000,
  suffixTokens: 10_000,
  expectedRemainingTurns: 10,
  cacheWarm: true,
  cacheReadMultiplier: 0.1,
  cacheWriteMultiplier: 1.25,
  stubTokens: 20,
};

describe('evaluatePruneCacheImpact', () => {
  test('matches R·c_r·(S − ε) − (c_w − c_r)·(M + ε)', () => {
    const { netDeltaTokens, cacheBustSuffixTokens, recommendation } =
      evaluatePruneCacheImpact(base);
    expect(netDeltaTokens).toBeCloseTo(10 * 0.1 * 7_980 - 1.15 * 10_020, 6);
    expect(cacheBustSuffixTokens).toBe(10_000);
    expect(recommendation).toBe('stage_for_cold');
  });

  test('the last item is worth pruning at once, one early in a long chat is not', () => {
    const last = evaluatePruneCacheImpact({ ...base, suffixTokens: 0 });
    expect(last.recommendation).toBe('prune_now');
    const early = evaluatePruneCacheImpact({ ...base, itemTokens: 500, suffixTokens: 100_000 });
    expect(early.recommendation).toBe('stage_for_cold');
  });

  test('exactly break-even waits', () => {
    // 10 · 0.1 · (S − 0) = (1.1 − 0.1) · M
    const even = evaluatePruneCacheImpact({
      ...base,
      itemTokens: 4_000,
      suffixTokens: 4_000,
      cacheWriteMultiplier: 1.1,
      stubTokens: 0,
    });
    expect(even.netDeltaTokens).toBeCloseTo(0, 6);
    expect(even.recommendation).toBe(even.netDeltaTokens > 0 ? 'prune_now' : 'stage_for_cold');
  });

  test('more turns to come tip the balance', () => {
    const at = (expectedRemainingTurns: number): string =>
      evaluatePruneCacheImpact({ ...base, expectedRemainingTurns }).recommendation;
    expect(at(14)).toBe('stage_for_cold');
    expect(at(15)).toBe('prune_now');
  });

  test('a cold cache has nothing to lose', () => {
    const cold = evaluatePruneCacheImpact({ ...base, suffixTokens: 100_000, cacheWarm: false });
    expect(cold).toEqual({
      recommendation: 'prune_now',
      netDeltaTokens: 10 * 0.1 * 7_980,
      cacheBustSuffixTokens: 0,
    });
    const tiny = evaluatePruneCacheImpact({
      ...base,
      itemTokens: 10,
      stubTokens: 17,
      cacheWarm: false,
    });
    expect(tiny.recommendation).toBe('stage_for_cold');
    expect(tiny.netDeltaTokens).toBeLessThan(0);
  });

  test('prices follow the model, then the provider, then the harness', () => {
    expect(cachePricesFor({ modelId: 'claude-opus-5-6' })).toEqual({ read: 0.05, write: 1.25 });
    expect(cachePricesFor({ modelId: 'claude-haiku-4-5' })).toEqual({ read: 0.1, write: 1.25 });
    expect(cachePricesFor({ modelId: 'gpt-5-mini' }).write).toBe(1);
    expect(cachePricesFor({ modelId: 'gpt-5.4' }).write).toBe(1);
    expect(cachePricesFor({ modelId: 'gpt-5.6' }).write).toBe(1.25);
    expect(cachePricesFor({ modelId: null, harnessId: 'codex' }).write).toBe(1.25);
    // OpenCode running a DeepSeek model pays DeepSeek's prices.
    expect(cachePricesFor({ modelId: 'deepseek-v4-pro', harnessId: 'opencode' }).write).toBe(1);
    expect(cachePricesFor({})).toEqual({ read: 0.25, write: 1 });
  });
});
