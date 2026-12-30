/** Which profile the plain keys belong to, and one entry with everything another profile had. */
const OWNER_KEY = 'usagii.storageProfile';
const KEPT_PREFIX = 'usagii.storageOf:';
/** Read before anything else can be known about the profile, only so the window doesn't flash. */
const COMMON_KEYS: ReadonlySet<string> = new Set([OWNER_KEY, 'usagii.theme.mode.v1']);
const DEFAULT_PROFILE = 'default';

type ProfileStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function ownKeys(storage: ProfileStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key !== null && !COMMON_KEYS.has(key) && !key.startsWith(KEPT_PREFIX)) keys.push(key);
  }
  return keys;
}

/** Whether the open profile has stored anything, so it was used before. */
export const hasProfileState = (storage: ProfileStorage): boolean => ownKeys(storage).length > 0;

/** The profile the window's stored state belongs to; `undefined` while there has only been Default. */
export function storageProfile(storage: Pick<Storage, 'getItem'>): string | undefined {
  return storage.getItem(OWNER_KEY)?.replace(/^>/, '') || undefined;
}

/**
 * @primitive openProfileStorage
 * @invariants
 * - `localStorage` belongs to the whole app, so its keys are exchanged when another profile opens: what the old one had
 *   is kept in one entry, what the new one had comes back. Code that stores something needs to know nothing about
 *   profiles, and a new key is separate from the start.
 * - Runs before the app reads any of it, and does nothing when the profile is still the same.
 * - An exchange that was interrupted is finished the next time: the old profile's entry is written first, and until the
 *   end the owner is marked with `>`, so half-restored keys are never saved as anyone's state.
 * - Storage that is full or unavailable leaves everything as it was.
 * @consumers `index.tsx`, `packages/ui/test/profile-storage.test.ts`
 */
export function openProfileStorage(storage: ProfileStorage, profileId: string): void {
  const owner = storage.getItem(OWNER_KEY) ?? DEFAULT_PROFILE;
  if (owner === profileId) return;
  if (!owner.startsWith('>')) {
    const kept = Object.fromEntries(ownKeys(storage).map((key) => [key, storage.getItem(key)]));
    storage.setItem(`${KEPT_PREFIX}${owner}`, JSON.stringify(kept));
  }
  storage.setItem(OWNER_KEY, `>${profileId}`);
  for (const key of ownKeys(storage)) storage.removeItem(key);
  const saved: unknown = JSON.parse(storage.getItem(`${KEPT_PREFIX}${profileId}`) ?? '{}');
  // Makes room first; both copies may not fit.
  for (const [key, value] of Object.entries(saved ?? {})) {
    if (typeof value === 'string') storage.setItem(key, value);
  }
  storage.setItem(OWNER_KEY, profileId);
  storage.removeItem(`${KEPT_PREFIX}${profileId}`);
}

/** Drops what a deleted profile had stored. */
export function forgetProfileStorage(storage: ProfileStorage, existing: readonly string[]): void {
  const keep = new Set(existing.map((id) => `${KEPT_PREFIX}${id}`));
  const gone: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(KEPT_PREFIX) && !keep.has(key)) gone.push(key);
  }
  for (const key of gone) storage.removeItem(key);
}
