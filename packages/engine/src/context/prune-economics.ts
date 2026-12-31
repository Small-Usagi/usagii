import type { PruneCacheImpact } from '@usagii/shared';

export interface PruneCacheImpactInput {
  /** Tokens of the pruned item (`S_k`). */
  readonly itemTokens: number;
  /** Tokens after the item that have to be read again uncached if it goes now (`M`). */
  readonly suffixTokens: number;
  /** Turns still to come, the next one included (`R`). */
  readonly expectedRemainingTurns: number;
  readonly cacheWarm: boolean;
  /** Price of a cached input token, as a share of the plain input price (`c_r`). */
  readonly cacheReadMultiplier: number;
  /** Price of a token written to the cache, as a share of the plain input price (`c_w`). */
  readonly cacheWriteMultiplier: number;
  /** Tokens of the line left in the item's place (`ε`). */
  readonly stubTokens: number;
}

/**
 * @primitive evaluatePruneCacheImpact
 * @invariants
 * - Pure. `netDeltaTokens = R·c_r·(S_k − ε) − (c_w − c_r)·(M + ε)`: what every later turn saves on
 *   reading the item, less what writing the text after it to the cache again costs once. In tokens
 *   at the plain input price; positive means pruning now pays off.
 * - With a cold cache everything is read again anyway, so nothing is lost: the second term is zero
 *   and the recommendation is `prune_now` whenever pruning saves tokens (`itemTokens > stubTokens`),
 *   or `stage_for_cold` if replacing the item with its stub would not shrink it.
 * @consumers `ContextItems`, `packages/engine/test/prune-economics.test.ts`
 */
export function evaluatePruneCacheImpact(input: PruneCacheImpactInput): PruneCacheImpact {
  const turns = Math.max(0, input.expectedRemainingTurns);
  const deltaPerTurn = input.itemTokens - input.stubTokens;
  const saved = turns * input.cacheReadMultiplier * deltaPerTurn;
  if (!input.cacheWarm) {
    return {
      recommendation: deltaPerTurn > 0 ? 'prune_now' : 'stage_for_cold',
      netDeltaTokens: saved,
      cacheBustSuffixTokens: 0,
    };
  }
  const bust = input.suffixTokens + input.stubTokens;
  const lost = (input.cacheWriteMultiplier - input.cacheReadMultiplier) * bust;
  const net = saved - lost;
  return {
    recommendation: net > 0 ? 'prune_now' : 'stage_for_cold',
    netDeltaTokens: net,
    cacheBustSuffixTokens: input.suffixTokens,
  };
}

/** What cached input costs, as shares of the plain input price. */
export interface CachePrices {
  readonly read: number;
  readonly write: number;
}

/**
 * Published prices, read on 2026-12-29. Only the recommendation to wait depends on them; the user can
 * always prune at once. First match wins.
 *
 * - Anthropic: writes 1.25 (5 minutes), reads 0.1, with lower reads for some models.
 * - OpenAI: from GPT-5.6 writes 1.25 and reads 0.1; earlier models have no write charge.
 * - Google: no write charge for implicit caching, reads 0.25.
 * - DeepSeek: no write charge, reads 0.02 to 0.034.
 */
const CACHE_PRICES: readonly (readonly [RegExp, CachePrices])[] = [
  [/(?:fable|mythos)-5[-.][12]/, { read: 0.025, write: 1.25 }],
  [/(?:opus|sonnet)-5[-.][56]/, { read: 0.05, write: 1.25 }],
  [/claude|anthropic/, { read: 0.1, write: 1.25 }],
  [/gpt-(?:5(?:$|-(?!\d)|[-.][0-5](?!\d))|[34])|\bo[134]\b/, { read: 0.1, write: 1 }],
  [/openai|chatgpt|codex|gpt/, { read: 0.1, write: 1.25 }],
  [/google|gemini|antigravity|astra/, { read: 0.25, write: 1 }],
  [/deepseek/, { read: 0.03, write: 1 }],
];

/** For providers that publish no price this knows of: a common discount, no write charge. */
const DEFAULT_CACHE_PRICES: CachePrices = { read: 0.25, write: 1 };

export function cachePricesFor(endpoint: {
  readonly providerId?: string | null;
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
}): CachePrices {
  // The model says most: a harness can run another vendor's.
  for (const name of [endpoint.modelId, endpoint.providerId, endpoint.harnessId]) {
    if (!name) continue;
    const found = CACHE_PRICES.find(([pattern]) => pattern.test(name.toLowerCase()));
    if (found) return found[1];
  }
  return DEFAULT_CACHE_PRICES;
}
