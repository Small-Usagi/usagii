import type { ThreadAttentionSummary, ThreadListItem, ThreadReviewStatus } from '@usagii/shared';
import { createEffect, createSignal } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';

const SEEN_STORAGE_KEY = 'usagii.session.seenOutcomes.v1';
const SINCE_STORAGE_KEY = 'usagii.session.outcomesSince.v1';
const MAX_SEEN_ENTRIES = 512;

export type SeenOutcomesMap = Readonly<Record<string, number>>;

function getStorage(): Storage | undefined {
  return (
    (globalThis as { window?: { localStorage?: Storage } }).window?.localStorage ??
    globalThis.localStorage
  );
}

/** When the item's last outcome happened. `updatedAt` also moves on pin/archive, so it is only a fallback. */
const outcomeTime = (item: ThreadListItem): number => item.outcomeAt ?? item.updatedAt;

/**
 * Outcomes older than the first run of this feature count as seen, so an existing session list
 * does not light up all at once.
 */
export function readOutcomesSince(): number {
  try {
    const storage = getStorage();
    const saved = Number(storage?.getItem(SINCE_STORAGE_KEY) ?? Number.NaN);
    if (Number.isFinite(saved) && saved >= 0) return saved;
    const since = Date.now();
    storage?.setItem(SINCE_STORAGE_KEY, String(since));
    return since;
  } catch {
    return 0;
  }
}

/** Reads persisted per-thread seen outcome timestamps from localStorage. */
export function readSeenOutcomes(): SeenOutcomesMap {
  try {
    const raw = getStorage()?.getItem(SEEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Persists per-thread seen outcome timestamps, capped to the newest entries. */
export function writeSeenOutcomes(map: SeenOutcomesMap): void {
  try {
    const entries = Object.entries(map);
    const trimmed =
      entries.length > MAX_SEEN_ENTRIES
        ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_ENTRIES))
        : map;
    getStorage()?.setItem(SEEN_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or restricted environments.
  }
}

/** True when a status is a terminal outcome that clears once the user views the session. */
export function isClearableOutcomeStatus(status: ThreadReviewStatus): boolean {
  return status === 'completed' || status === 'error' || status === 'needs_review';
}

/**
 * Resolves the visible sidebar status for a session, clearing terminal outcomes (`completed`,
 * `error`, `needs_review`) once the user has viewed the session's latest outcome, or
 * when that outcome predates `since`.
 */
export function resolveVisibleThreadStatus(
  item: ThreadListItem,
  rawStatus: ThreadReviewStatus,
  seen: SeenOutcomesMap,
  viewedNow: boolean,
  since = 0,
): ThreadReviewStatus {
  if (!isClearableOutcomeStatus(rawStatus)) return rawStatus;
  if (viewedNow || outcomeTime(item) < since) return 'idle';
  const seenAt = Object.hasOwn(seen, item.threadId) ? seen[item.threadId] : undefined;
  if (seenAt !== undefined && seenAt >= outcomeTime(item)) return 'idle';
  return rawStatus;
}

/**
 * Reactive sidebar status resolver: computes each session's visible status and attention preview,
 * and marks completed/error outcomes as seen once the user views the session.
 */
export function createThreadStatusTracker(deps: {
  readonly session: ChatSession;
  readonly secondaryOpenSessionIds?: () => ReadonlySet<string>;
}) {
  const [seen, setSeen] = createSignal<SeenOutcomesMap>(readSeenOutcomes());
  const since = readOutcomesSince();

  const rawStatus = (item: ThreadListItem): ThreadReviewStatus => {
    const isActive = deps.session.activeThreadId() === item.threadId;
    if (item.reviewStatus === 'needs_input') return 'needs_input';
    if (isActive && deps.session.pendingApprovals().length > 0) return 'needs_input';
    if (item.reviewStatus) return item.reviewStatus;
    if (item.activeTurnId !== null) return 'running';
    if (!isActive) return 'idle';
    const needsReview = deps.session.activeThread()?.turns.some((turn) => turn.needsReview);
    return needsReview ? 'error' : 'idle';
  };

  const attentionFor = (item: ThreadListItem): ThreadAttentionSummary | undefined => {
    if (item.attention) return item.attention;
    if (deps.session.activeThreadId() !== item.threadId) return undefined;
    const approvals = deps.session.pendingApprovals();
    const first = approvals[0];
    if (!first) return undefined;
    const title = (first.title.trim() || first.toolKey.trim() || 'Permission needed').slice(0, 200);
    const detail =
      first.toolKey.trim() && first.toolKey.trim() !== title
        ? `${first.toolKind ? `${first.toolKind}: ` : ''}${first.toolKey.trim()}`.slice(0, 320)
        : first.toolKind.trim() || undefined;
    return {
      kind: 'permission',
      title,
      ...(detail ? { detail } : {}),
      ...(approvals.length > 1 ? { count: approvals.length } : {}),
    };
  };

  const isViewedNow = (threadId: string): boolean =>
    deps.session.activeThreadId() === threadId ||
    Boolean(deps.secondaryOpenSessionIds?.().has(threadId));

  // Mark terminal outcomes (completed / error) as seen whenever their session is viewed.
  createEffect(
    () => {
      const threads = deps.session.threads();
      const activeId = deps.session.activeThreadId();
      const secondary = deps.secondaryOpenSessionIds?.();
      const currentSeen = seen();
      const updates: Array<readonly [string, number]> = [];
      for (const item of threads) {
        const viewed = item.threadId === activeId || Boolean(secondary?.has(item.threadId));
        if (!viewed) continue;
        if (!isClearableOutcomeStatus(rawStatus(item))) continue;
        const prev = Object.hasOwn(currentSeen, item.threadId)
          ? currentSeen[item.threadId]
          : undefined;
        if (prev === undefined || prev < outcomeTime(item)) {
          updates.push([item.threadId, outcomeTime(item)]);
        }
      }
      return updates;
    },
    (updates) => {
      if (updates.length === 0) return;
      setSeen((prev) => {
        const next: Record<string, number> = { ...prev };
        for (const [id, at] of updates) next[id] = at;
        writeSeenOutcomes(next);
        return next;
      });
    },
  );

  const statusFor = (item: ThreadListItem): ThreadReviewStatus =>
    resolveVisibleThreadStatus(item, rawStatus(item), seen(), isViewedNow(item.threadId), since);

  return { statusFor, attentionFor };
}
