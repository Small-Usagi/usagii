import { createHash } from 'node:crypto';
import type { ThemeSnapshot } from '@usagii/shared';

/**
 * The normalized digest of an imported theme: slot kind, colour tokens and TextMate rules, in fixed key order.
 * The importer and the store both use it, so a stored digest always describes the tokens stored beside it,
 * and re-importing identical inputs gives the same digest.
 */
export function computeThemeDigest(
  theme: Pick<ThemeSnapshot, 'slotKind' | 'tokens' | 'tokenColors'>,
): string {
  const json = JSON.stringify({
    slotKind: theme.slotKind,
    tokens: theme.tokens,
    tokenColors: theme.tokenColors,
  });
  return createHash('sha256').update(json, 'utf8').digest('hex');
}
