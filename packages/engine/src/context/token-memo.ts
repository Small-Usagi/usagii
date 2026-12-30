/** Shorter texts are counted faster than they are looked up. */
const MIN_CHARS = 64;

/**
 * @primitive memoizeTokenCounts
 * @invariants Counts each text once and remembers only its length, hash and count, never the text.
 *   Past `max` texts, the one unused for longest is forgotten.
 * @consumers `ContextItems`, which counts a whole chat again on every list and every change
 */
export function memoizeTokenCounts(
  count: (text: string) => number,
  max = 20_000,
): (text: string) => number {
  const known = new Map<string, number>();
  return (text) => {
    if (text.length < MIN_CHARS) return count(text);
    const key = `${text.length}:${Bun.hash(text)}`;
    const tokens = known.get(key) ?? count(text);
    known.delete(key);
    known.set(key, tokens);
    if (known.size > max) known.delete(known.keys().next().value ?? '');
    return tokens;
  };
}
