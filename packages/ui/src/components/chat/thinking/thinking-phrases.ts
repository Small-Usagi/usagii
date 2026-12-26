/**
 * Pool of playful, work-friendly live status phrases appended after the active model name
 * (e.g. "Claude Opus 4.6 is chewing on it").
 */
export const MODEL_THINKING_PHRASES: readonly string[] = [
  'is chewing on it',
  'is connecting the dots',
  'is simmering an idea',
  'is untangling the threads',
  'is brewing a thought',
  'is sketching the blueprint',
  'is mulling it over',
  'is piecing it together',
  'is noodling on this',
  'is working the angles',
  'is chasing a hunch',
  'is cooking up a plan',
  'is sorting out the puzzle',
  'is weighing the options',
  'is rummaging through the toolbox',
  'is polishing the gears',
  'is following a breadcrumb trail',
  'is leafing through the notes',
  'is warming up the neurons',
  'is mapping out the route',
  'is sifting through the clues',
  'is tinkering with an idea',
  'is measuring twice',
  'is lining up the dominoes',
  'is tuning the instruments',
  'is rolling up its sleeves',
  'is putting on the thinking cap',
  'is tracing the wiring',
  'is folding the origami',
  'is checking the compass',
  'is testing a theory',
  'is stirring the cauldron',
  'is sharpening the pencil',
  'is consulting the rubber duck',
  'is assembling the pieces',
  'is reading between the lines',
];

const MAX_CACHED_TURNS = 200;
const turnPhraseCache = new Map<string, number>();
let lastPickedIndex = -1;

/** Picks a random index from `MODEL_THINKING_PHRASES`, avoiding an immediate repeat. */
export function pickRandomThinkingPhraseIndex(random: () => number = Math.random): number {
  const count = MODEL_THINKING_PHRASES.length;
  if (count <= 1) return 0;
  let index = Math.floor(Math.min(0.9999999, Math.max(0, random())) * count);
  if (index === lastPickedIndex) {
    index = (index + 1) % count;
  }
  lastPickedIndex = index;
  return index;
}

/**
 * Returns a random phrase pinned to `turnId` so streaming re-renders keep the same phrase
 * throughout a turn while each new turn gets a fresh random one.
 */
export function thinkingPhraseForTurn(turnId: string, random: () => number = Math.random): string {
  let index = turnPhraseCache.get(turnId);
  if (index === undefined) {
    index = pickRandomThinkingPhraseIndex(random);
    if (turnPhraseCache.size >= MAX_CACHED_TURNS) {
      const oldest = turnPhraseCache.keys().next().value;
      if (oldest !== undefined) turnPhraseCache.delete(oldest);
    }
    turnPhraseCache.set(turnId, index);
  }
  return MODEL_THINKING_PHRASES[index] ?? MODEL_THINKING_PHRASES[0] ?? 'is thinking';
}

/** Formats `"{model} {phrase}"` for the live model status pill. */
export function formatModelThinkingLabel(
  modelName: string,
  turnId: string,
  random: () => number = Math.random,
): string {
  const trimmedModel = modelName.trim();
  const phrase = thinkingPhraseForTurn(turnId, random);
  return trimmedModel.length > 0 ? `${trimmedModel} ${phrase}` : `Assistant ${phrase}`;
}

/** Clears cached turn phrases (for deterministic unit tests). */
export function resetThinkingPhraseCacheForTest(): void {
  turnPhraseCache.clear();
  lastPickedIndex = -1;
}
