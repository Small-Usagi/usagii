/**
 * @primitive HarnessPool
 * @invariants
 * - Bounds warm harness sessions per thread to `maxWarm` (`1..2`, default `2`) with deterministic LRU eviction and idle TTL reaping.
 * - Tracks `preSwitchSha` (the switch base: a commit of the tracked files as they were, or `HEAD`: `captureSwitchBase`) per `(threadId, harnessKey)` so an `A -> B -> A` round-trip can inject a diff-only delta (changes since the base + `<=300`-token summary) without resetting `A`'s server-side prompt cache.
 * - A session is kept for `idleTtlMs`, or longer when `recordSwitchAway` was told the provider's prompt cache lasts longer (`cacheMsLeft`): until then going back costs little, and after it a new session with a Summary costs less.
 * - `getWarmSession` refreshes LRU order and idle time, but not the end of the provider's cache; `peekWarmSession` is read-only (for previews).
 * - Eviction invokes any registered `onEvict` cleanup hook without throwing back into the hot switch path.
 * @consumers `HandoffCompiler`, `DurableChatService`, `packages/engine/test/handoff-compiler.test.ts`
 */

export const HARNESS_POOL_DEFAULT_MAX_WARM = 2;
export const HARNESS_POOL_DEFAULT_IDLE_TTL_MS = 10 * 60 * 1_000;

export interface WarmHarnessSession {
  readonly threadId: string;
  readonly harnessKey: string;
  readonly sessionId: string;
  readonly prefixHash: string | null;
  readonly preSwitchSha: string | null;
  readonly lastActiveAt: number;
  readonly switchedAwayAt: number | null;
  /** Until when the provider probably keeps the prompt cache of its last use; `0` when unknown. */
  readonly cachedUntil: number;
}

export interface HarnessPoolOptions {
  readonly maxWarm?: number;
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly onEvict?: (session: WarmHarnessSession) => void;
}

/**
 * Pool key for a harness identity: `route:harness[:provider]`, scoped by `profileId` and
 * `worktreePath` when provided so a warm slot logged into Profile A is NEVER reused by Profile B.
 */
export function buildHarnessKey(identity: {
  readonly route: string;
  readonly harnessId: string | null;
  readonly providerId?: string | null;
  readonly profileId?: string | null;
  readonly worktreePath?: string | null;
  readonly distro?: string | null;
}): string {
  const harness = identity.harnessId ?? identity.route;
  const provider = identity.providerId ?? '';
  const base = provider
    ? `${identity.route}:${harness}:${provider}`
    : `${identity.route}:${harness}`;
  const profilePrefix = identity.profileId ? `profile:${identity.profileId}|` : '';
  const worktreeSuffix = identity.worktreePath ? `|wt:${identity.worktreePath}` : '';
  const distroSuffix = identity.distro ? `|distro:${identity.distro}` : '';
  return `${profilePrefix}${base}${worktreeSuffix}${distroSuffix}`;
}

export class HarnessPool {
  readonly maxWarm: number;
  readonly idleTtlMs: number;
  private readonly now: () => number;
  private readonly onEvict?: (session: WarmHarnessSession) => void;
  /** threadId -> Map<harnessKey, WarmHarnessSession> ordered oldest-to-newest (LRU). */
  private readonly byThread = new Map<string, Map<string, WarmHarnessSession>>();

  constructor(options: HarnessPoolOptions = {}) {
    this.maxWarm = Math.max(1, Math.min(2, options.maxWarm ?? HARNESS_POOL_DEFAULT_MAX_WARM));
    this.idleTtlMs = Math.max(1_000, options.idleTtlMs ?? HARNESS_POOL_DEFAULT_IDLE_TTL_MS);
    this.now = options.now ?? Date.now;
    this.onEvict = options.onEvict;
  }

  private getThreadMap(threadId: string): Map<string, WarmHarnessSession> {
    let map = this.byThread.get(threadId);
    if (!map) {
      map = new Map();
      this.byThread.set(threadId, map);
    }
    return map;
  }

  private notifyEvict(session: WarmHarnessSession): void {
    try {
      this.onEvict?.(session);
    } catch {
      // Best-effort eviction callback; never break switch compilation.
    }
  }

  /** Looking a session up counts as activity, but doesn't refresh the provider's cache. */
  private keptUntil(session: WarmHarnessSession): number {
    return Math.max(session.lastActiveAt + this.idleTtlMs, session.cachedUntil);
  }

  /** Reaps warm sessions whose idle duration exceeded `idleTtlMs`. */
  pruneExpired(threadId?: string): number {
    const now = this.now();
    let evicted = 0;
    const targets =
      threadId !== undefined
        ? [[threadId, this.byThread.get(threadId)] as const].filter(
            (entry): entry is readonly [string, Map<string, WarmHarnessSession>] =>
              Boolean(entry[1]),
          )
        : [...this.byThread.entries()];

    for (const [tid, map] of targets) {
      for (const [key, session] of map) {
        if (this.keptUntil(session) <= now) {
          map.delete(key);
          this.notifyEvict(session);
          evicted += 1;
        }
      }
      if (map.size === 0) this.byThread.delete(tid);
    }
    return evicted;
  }

  /** Marks a harness session warm and refreshes its LRU position, evicting the oldest beyond `maxWarm`. */
  markWarm(input: {
    readonly threadId: string;
    readonly harnessKey: string;
    readonly sessionId: string;
    readonly prefixHash?: string | null;
    readonly preSwitchSha?: string | null;
  }): WarmHarnessSession {
    this.pruneExpired(input.threadId);
    const map = this.getThreadMap(input.threadId);
    const existing = map.get(input.harnessKey);
    const ts = this.now();
    const record: WarmHarnessSession = {
      threadId: input.threadId,
      harnessKey: input.harnessKey,
      sessionId: input.sessionId,
      prefixHash: input.prefixHash ?? existing?.prefixHash ?? null,
      preSwitchSha:
        input.preSwitchSha !== undefined ? input.preSwitchSha : (existing?.preSwitchSha ?? null),
      lastActiveAt: ts,
      switchedAwayAt: existing?.switchedAwayAt ?? null,
      cachedUntil: existing?.cachedUntil ?? 0,
    };
    map.delete(input.harnessKey);
    map.set(input.harnessKey, record);

    while (map.size > this.maxWarm) {
      const oldest = map.entries().next();
      if (oldest.done) break;
      const [evictedKey, evictedSession] = oldest.value;
      map.delete(evictedKey);
      this.notifyEvict(evictedSession);
    }
    return record;
  }

  /** Records the switch base (`preSwitchSha`) when switching away from `harnessKey` so round-trips can diff from it. */
  recordSwitchAway(input: {
    readonly threadId: string;
    readonly harnessKey: string;
    readonly sessionId?: string;
    readonly prefixHash?: string | null;
    readonly preSwitchSha: string | null;
    /** How much longer the provider probably keeps the session's prompt cache. */
    readonly cacheMsLeft?: number;
  }): WarmHarnessSession {
    this.pruneExpired(input.threadId);
    const map = this.getThreadMap(input.threadId);
    const existing = map.get(input.harnessKey);
    const ts = this.now();
    const record: WarmHarnessSession = {
      threadId: input.threadId,
      harnessKey: input.harnessKey,
      sessionId: input.sessionId ?? existing?.sessionId ?? `warm-${input.harnessKey}`,
      prefixHash: input.prefixHash ?? existing?.prefixHash ?? null,
      preSwitchSha: input.preSwitchSha,
      lastActiveAt: ts,
      switchedAwayAt: ts,
      cachedUntil: ts + (input.cacheMsLeft ?? 0),
    };
    map.delete(input.harnessKey);
    map.set(input.harnessKey, record);

    while (map.size > this.maxWarm) {
      const oldest = map.entries().next();
      if (oldest.done) break;
      const [evictedKey, evictedSession] = oldest.value;
      map.delete(evictedKey);
      this.notifyEvict(evictedSession);
    }
    return record;
  }

  /** Returns a live warm session for `(threadId, harnessKey)` if present and not expired. */
  getWarmSession(threadId: string, harnessKey: string): WarmHarnessSession | null {
    this.pruneExpired(threadId);
    const map = this.byThread.get(threadId);
    const session = map?.get(harnessKey);
    if (!session) return null;
    // Touch LRU order on reuse.
    const refreshed: WarmHarnessSession = {
      ...session,
      lastActiveAt: this.now(),
    };
    map?.delete(harnessKey);
    map?.set(harnessKey, refreshed);
    return refreshed;
  }

  /**
   * Read-only variant of {@link getWarmSession} for previews: no LRU refresh, no `lastActiveAt`
   * bump and no pruning, so a UI preflight can never keep a stale session warm.
   */
  peekWarmSession(threadId: string, harnessKey: string): WarmHarnessSession | null {
    const session = this.byThread.get(threadId)?.get(harnessKey);
    if (!session) return null;
    return this.keptUntil(session) <= this.now() ? null : session;
  }

  /** Evicts a single warm harness session. */
  evict(threadId: string, harnessKey: string): boolean {
    const map = this.byThread.get(threadId);
    const existing = map?.get(harnessKey);
    if (!map || !existing) return false;
    map.delete(harnessKey);
    if (map.size === 0) this.byThread.delete(threadId);
    this.notifyEvict(existing);
    return true;
  }

  /** Evicts all warm harness sessions for `threadId`. */
  clearThread(threadId: string): number {
    const map = this.byThread.get(threadId);
    if (!map) return 0;
    const evicted = [...map.values()];
    this.byThread.delete(threadId);
    for (const session of evicted) this.notifyEvict(session);
    return evicted.length;
  }

  /** Lists active warm sessions for `threadId` in LRU order (oldest first). */
  listWarm(threadId: string): readonly WarmHarnessSession[] {
    this.pruneExpired(threadId);
    return [...(this.byThread.get(threadId)?.values() ?? [])];
  }
}
