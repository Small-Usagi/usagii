import { BUILTIN_PROVIDERS } from '@usagii/shared';
import type { Account } from './provider-data';

const VENDOR_URLS = new Map(
  BUILTIN_PROVIDERS.map((record) => [record.providerId, record.baseUrl] as const),
);

/** How many accounts the user has with a vendor, counting custom ones at the vendor's own address. */
export function countAccounts(mine: readonly Account[]): (id: string) => number {
  const ids = new Set(mine.map((account) => account.id));
  const byUrl = new Map<string, number>();
  for (const { kind, record } of mine) {
    if (kind === 'custom' && record.baseUrl) {
      byUrl.set(record.baseUrl, (byUrl.get(record.baseUrl) ?? 0) + 1);
    }
  }
  return (id) => (ids.has(id) ? 1 : 0) + (byUrl.get(VENDOR_URLS.get(id) ?? '') ?? 0);
}
