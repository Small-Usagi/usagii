import { THINKING_PHRASES_EN } from '../../../i18n/locales/thinking-phrases';
import type { CatalogKey } from '../../../i18n/types';
import type { PrimitiveTranslateFn } from '../../../primitives/shared';

/**
 * Catalog keys of the playful live status lines (e.g. "Claude Opus 4.6 is chewing on it").
 * Each line takes the model's name as `{model}`.
 */
export const MODEL_THINKING_PHRASE_KEYS = Object.keys(
  THINKING_PHRASES_EN,
) as readonly (keyof typeof THINKING_PHRASES_EN)[];

const MAX_CACHED_TURNS = 200;
const turnPhraseCache = new Map<string, number>();
let lastPickedIndex = -1;

/** Picks a random index from {@link MODEL_THINKING_PHRASE_KEYS}, avoiding an immediate repeat. */
export function pickRandomThinkingPhraseIndex(random: () => number = Math.random): number {
  const count = MODEL_THINKING_PHRASE_KEYS.length;
  let index = Math.floor(Math.min(0.9999999, Math.max(0, random())) * count);
  if (index === lastPickedIndex) {
    index = (index + 1) % count;
  }
  lastPickedIndex = index;
  return index;
}

/**
 * Returns a random phrase key pinned to `turnId` so streaming re-renders keep the same phrase
 * throughout a turn while each new turn gets a fresh random one.
 */
export function thinkingPhraseKeyForTurn(
  turnId: string,
  random: () => number = Math.random,
): CatalogKey {
  let index = turnPhraseCache.get(turnId);
  if (index === undefined) {
    index = pickRandomThinkingPhraseIndex(random);
    if (turnPhraseCache.size >= MAX_CACHED_TURNS) {
      const oldest = turnPhraseCache.keys().next().value;
      if (oldest !== undefined) turnPhraseCache.delete(oldest);
    }
    turnPhraseCache.set(turnId, index);
  }
  return MODEL_THINKING_PHRASE_KEYS[index] ?? 'chat.thinking.phrase.chewing';
}

/** The live model status pill's line for a turn, in the language of `t`. */
export function formatModelThinkingLabel(
  t: PrimitiveTranslateFn,
  modelName: string,
  turnId: string,
  random: () => number = Math.random,
): string {
  return t(thinkingPhraseKeyForTurn(turnId, random), {
    model: modelName.trim() || t('chat.composer.model.default'),
  });
}

/** Clears cached turn phrases (for deterministic unit tests). */
export function resetThinkingPhraseCacheForTest(): void {
  turnPhraseCache.clear();
  lastPickedIndex = -1;
}
