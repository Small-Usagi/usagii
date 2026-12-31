import {
  CONTEXT_ITEM_LIST_CAP,
  type ContextExclusionResult,
  type ContextItemPreview,
  type ContextItemsListResult,
  type ContextPin,
  type ContextRecallPolicy,
  type ContextReseedResult,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { SessionReadHashTracker } from '../tools/read-hashes';
import type { AgentSessions } from '../turns/agent-sessions';
import { type AttachedImage, buildContextItems, type ItemDetail } from './build-context-items';
import { previewOf, readTurnImages } from './context-item-text';
import { type ContextExclusion, pruneStub, resolveExcludedAbsolutePaths } from './exclusions';
import { type CachePrices, evaluatePruneCacheImpact } from './prune-economics';
import { memoizeTokenCounts } from './token-memo';

/** Later turns a pruned item is assumed to be read again in; nothing knows how long a chat gets. */
export const EXPECTED_REMAINING_TURNS = 10;

type Row = HandoffSourceRow;

export interface ContextItemsOptions {
  readonly worker: SqliteWorkerClient;
  readonly sessions: AgentSessions;
  readonly readHashes: SessionReadHashTracker;
  readonly countTokens: (text: string) => number;
  /** The thread's shown rows as stored, without exclusions applied. */
  readonly readRows: (threadId: string) => Promise<readonly Row[]>;
  readonly readImages: (threadId: string, turnId: string) => Promise<readonly AttachedImage[]>;
  /** A long tool output, stored outside its event. */
  readonly readOutput?: (digest: string) => string | null;
  /** Whether the provider still holds the conversation in its cache, and what cached input costs. */
  readonly cacheState: (
    threadId: string,
    rows: readonly Row[],
  ) => Promise<{ readonly warm: boolean; readonly prices: CachePrices }>;
  readonly worktreeRoot: (threadId: string) => Promise<string | undefined>;
  /** Drops the thread's agent sessions, so its next turn replays the conversation. */
  readonly restartSession: (threadId: string) => Promise<void>;
  /** Most tokens of conversation a restarted session gets. */
  readonly reseedTokens: number;
  /** Marks thread recall history available when a pruned item becomes active with allow_recall. */
  readonly onRecallablePrune?: (threadId: string) => void;
  /** Runs whenever one or more exclusions become active (e.g. to clear cached AST working sets). */
  readonly onExclusionActivated?: (threadId: string) => void;
}

/**
 * @primitive ContextItems
 * @invariants
 * - Pruning is an overlay (`context_exclusions`): no event is changed, and `restore` brings the exact
 *   item back.
 * - Refused without changes: a pinned item (unless `forceUnpin`), the first message (unless
 *   `confirmRootGoal`) and an item a compaction summary already replaced.
 * - While the provider's cache is warm and pruning now would cost more than it saves, an item is
 *   `staged` and becomes active on the next cold boundary (`activateStaged`), unless `applyNow`.
 * - An external agent keeps its own copy of the conversation: a change to what is active is reported
 *   as `pending_reseed` until its session is started again, never as already applied.
 * - Whenever an exclusion becomes active, the read-hash baselines of the files it held are dropped.
 * @consumers `DurableChatService`, `ContextService` (`context.items.list`, `context.item.*`,
 *   `context.reseed`), `packages/engine/test/context-items.test.ts`
 */
export class ContextItems {
  private readonly pendingInvalidation = new Set<string>();
  private readonly countTokens: (text: string) => number;

  constructor(private readonly options: ContextItemsOptions) {
    this.countTokens = memoizeTokenCounts(options.countTokens);
  }

  private async load(threadId: string) {
    const { worker } = this.options;
    const [rows, exclusions, pins, checkpoint] = await Promise.all([
      this.options.readRows(threadId),
      worker.contextOp<ContextExclusion[]>('listContextExclusions', { threadId }),
      worker.contextOp<ContextPin[]>('listContextPins', { threadId }),
      worker.contextOp<{ readonly upToTurnId: string } | null>('getLatestCompactionCheckpoint', {
        threadId,
      }),
    ]);
    const turnIds = rows.flatMap((r) => (r.kind === 'turn.started' && r.turnId) || []);
    const images = await readTurnImages(turnIds, (id) => this.options.readImages(threadId, id));
    const items = buildContextItems({
      rows,
      images,
      exclusions,
      pinnedItemIds: new Set(pins.filter((p) => p.kind === 'message').map((p) => p.target)),
      compactedUpTo: checkpoint?.upToTurnId ?? null,
      countTokens: this.countTokens,
    });
    return { rows, exclusions, items };
  }

  private appliedMode(threadId: string): 'next_turn' | 'pending_reseed' {
    return this.options.sessions.isOutOfDate(threadId) ? 'pending_reseed' : 'next_turn';
  }

  async hasStaged(threadId: string): Promise<boolean> {
    const live = await this.options.worker.contextOp<ContextExclusion[]>('listContextExclusions', {
      threadId,
    });
    return live.some((e) => e.state === 'staged');
  }

  async isCacheWarm(threadId: string): Promise<boolean> {
    const rows = await this.options.readRows(threadId);
    return (await this.options.cacheState(threadId, rows)).warm;
  }

  async list(threadId: string): Promise<ContextItemsListResult> {
    const { items } = await this.load(threadId);
    const sum = (of: readonly ItemDetail[]): number => of.reduce((n, i) => n + i.tokens, 0);
    const inContext = items.filter((i) => !i.compacted);
    const pruned = (state: string) =>
      inContext.reduce(
        (n, i) => n + (i.exclusion?.state === state ? i.exclusion.tokensSaved : 0),
        0,
      );
    return {
      threadId,
      items: items
        .slice(-CONTEXT_ITEM_LIST_CAP)
        .map(
          ({
            seq: _seq,
            events: _events,
            paths: _paths,
            text: _text,
            outputDigest: _digest,
            ownExclusion: _own,
            ...item
          }) => item,
        ),
      truncated: items.length > CONTEXT_ITEM_LIST_CAP,
      totalTokens: sum(inContext),
      fileTokens: sum(
        inContext.filter((i) => i.kind === 'attachment' && i.exclusion?.state !== 'active'),
      ),
      prunedTokens: pruned('active'),
      stagedTokens: pruned('staged'),
      appliedMode: this.appliedMode(threadId),
      reseedTokens: Math.max(
        0,
        Math.min(this.options.reseedTokens, sum(inContext) - pruned('active')),
      ),
    };
  }

  /** The start of one item's text, for a person who wants to know what it is. */
  async preview(at: {
    readonly threadId: string;
    readonly eventId: string;
    readonly partKey: string;
  }): Promise<ContextItemPreview> {
    const { items } = await this.load(at.threadId);
    const item = items.find((i) => i.partKey === at.partKey && i.events.includes(at.eventId));
    const output = item?.outputDigest ? this.options.readOutput?.(item.outputDigest) : null;
    return { ...at, ...previewOf([item?.text, output].filter(Boolean).join('\n\n')) };
  }

  async exclude(input: {
    readonly threadId: string;
    readonly eventId: string;
    readonly partKey: string;
    readonly recallPolicy: ContextRecallPolicy;
    readonly reason?: string | undefined;
    readonly forceUnpin: boolean;
    readonly confirmRootGoal: boolean;
    readonly applyNow: boolean;
  }): Promise<ContextExclusionResult> {
    const { threadId, eventId, partKey } = input;
    const at = { threadId, eventId, partKey };
    const { rows, items } = await this.load(threadId);
    const item = items.find((i) => i.partKey === partKey && i.events.includes(eventId));
    const refuse = (refusalReason: NonNullable<ContextExclusionResult['refusalReason']>) => ({
      ...at,
      outcome: 'refused' as const,
      refusalReason,
    });
    if (!item) return refuse('not_found');
    if (item.compacted && !item.ownExclusion) return refuse('compacted');
    if (item.pinned && !input.forceUnpin && !item.ownExclusion) return refuse('pinned');
    if (item.rootGoal && !input.confirmRootGoal && !item.ownExclusion) return refuse('root_goal');

    const stubTokens = this.countTokens(pruneStub(item.tokens, item.seq, input.recallPolicy));
    // A message's attachments go with it when the whole message is pruned. Count already-active
    // attachments out of cache economics (incremental), but keep them in `tokenSavedEst` because
    // `buildContextItems` suppresses child estimates once the parent prompt is active.
    const whole = items.filter(
      (i) =>
        i === item || (partKey === '' && item.kind === 'prompt' && i.events[0] === item.events[0]),
    );
    const wholeTokens = whole.reduce((n, i) => n + i.tokens, 0);
    const incrementalTokens = whole
      .filter((i) => i === item || i.ownExclusion?.state !== 'active')
      .reduce((n, i) => n + i.tokens, 0);
    const { warm, prices } = await this.options.cacheState(threadId, rows);
    const impact = evaluatePruneCacheImpact({
      itemTokens: incrementalTokens,
      suffixTokens: this.reReadTokens(threadId, items, item, incrementalTokens),
      expectedRemainingTurns: EXPECTED_REMAINING_TURNS,
      cacheWarm: warm,
      cacheReadMultiplier: prices.read,
      cacheWriteMultiplier: prices.write,
      stubTokens,
    });
    const staged = warm && impact.recommendation === 'stage_for_cold' && !input.applyNow;
    // Changing whether a pruned item may be looked up does not change when it goes.
    const kept = input.applyNow ? undefined : item.ownExclusion?.state;
    const state = kept ?? (staged ? 'staged' : 'active');
    const saved = await this.options.worker.contextOp<ContextExclusion>('putContextExclusion', {
      threadId,
      eventId: item.eventId,
      partKey,
      state,
      recallPolicy: input.recallPolicy,
      unpinned: input.forceUnpin && item.pinned,
      tokenSavedEst: Math.max(0, wholeTokens - stubTokens),
      ...(input.reason ? { reason: input.reason } : {}),
    });
    if (
      state === 'active' &&
      (item.ownExclusion?.state !== 'active' || this.pendingInvalidation.has(threadId))
    ) {
      this.markActivationCommitted(threadId, [input]);
      await this.becameActive(threadId, [{ item, eventId: item.eventId }]);
    } else if (state === 'active' && input.recallPolicy === 'allow_recall') {
      this.options.onRecallablePrune?.(threadId);
    }
    return {
      ...at,
      outcome: 'excluded',
      state,
      appliedMode: this.appliedMode(threadId),
      tokensSaved: saved.tokenSavedEst,
      impact,
    };
  }

  /**
   * What the provider has to read again uncached. A running external agent only forgets an item in a
   * new session, which is given the whole (bounded) conversation again.
   */
  private reReadTokens(
    threadId: string,
    items: readonly ItemDetail[],
    item: ItemDetail,
    itemTokens: number,
  ): number {
    const kept = items.filter((i) => !i.compacted && i.exclusion?.state !== 'active');
    if (this.options.sessions.isLive(threadId)) {
      const rest = kept.reduce((n, i) => n + i.tokens, 0) - itemTokens;
      return Math.max(0, Math.min(this.options.reseedTokens, rest));
    }
    const after = kept.filter((i) => BigInt(i.seq) > BigInt(item.seq));
    return after.reduce((n, i) => n + i.tokens, 0);
  }

  async restore(input: {
    readonly threadId: string;
    readonly eventId: string;
    readonly partKey: string;
  }): Promise<ContextExclusionResult> {
    const { threadId, eventId, partKey } = input;
    const { items } = await this.load(threadId);
    const item = items.find((i) => i.partKey === partKey && i.events.includes(eventId));
    const ended = await this.options.worker.contextOp<ContextExclusion | null>(
      'endContextExclusion',
      { threadId, eventId: item?.eventId ?? eventId, partKey },
    );
    if (!ended) {
      return { threadId, eventId, partKey, outcome: 'refused', refusalReason: 'not_excluded' };
    }
    // The running session may have been started without the item.
    if (ended.state === 'active') await this.conversationChanged(threadId);
    return {
      threadId,
      eventId,
      partKey,
      outcome: 'restored',
      appliedMode: this.appliedMode(threadId),
      tokensSaved: ended.tokenSavedEst,
    };
  }

  /**
   * A cold boundary (cache expired, another harness, a compaction, a new session): what waited for
   * one becomes active. Returns how many did.
   */
  async activateStaged(threadId: string): Promise<number> {
    const activated = await this.options.worker.contextOp<ContextExclusion[]>(
      'activateStagedExclusions',
      { threadId },
    );
    if (activated.length === 0) {
      await this.finishPendingInvalidation(threadId);
      return 0;
    }
    this.markActivationCommitted(threadId, activated);
    const { items } = await this.load(threadId);
    await this.becameActive(
      threadId,
      activated.map((e) => ({
        eventId: e.eventId,
        item: items.find((i) => i.partKey === e.partKey && i.events.includes(e.eventId)),
      })),
    );
    return activated.length;
  }

  /** Finishes an activation whose invalidation did not run because a later step failed. */
  async finishPendingInvalidation(threadId: string): Promise<void> {
    if (!this.pendingInvalidation.has(threadId)) return;
    this.markActivationCommitted(threadId);
    await this.conversationChanged(threadId);
    this.pendingInvalidation.delete(threadId);
  }

  /** Starts a new agent session with the next message, with everything pruned left out. */
  async reseed(threadId: string): Promise<ContextReseedResult> {
    const activated = await this.activateStaged(threadId);
    await this.options.restartSession(threadId);
    return { threadId, reseeded: true, activated };
  }

  /** Runs before any step that can fail, so what is active now can be looked up even when one does. */
  private markActivationCommitted(
    threadId: string,
    activated: readonly Pick<ContextExclusion, 'recallPolicy'>[] = [],
  ): void {
    this.pendingInvalidation.add(threadId);
    this.options.onExclusionActivated?.(threadId);
    if (activated.some((e) => e.recallPolicy === 'allow_recall')) {
      this.options.onRecallablePrune?.(threadId);
    }
  }

  private async becameActive(
    threadId: string,
    changes: readonly { readonly item: ItemDetail | undefined; readonly eventId: string }[],
  ): Promise<void> {
    const root = await this.options.worktreeRoot(threadId);
    for (const { item, eventId } of changes) {
      this.options.readHashes.onContextItemPruned(
        threadId,
        eventId,
        resolveExcludedAbsolutePaths(item?.paths ?? [], root),
      );
    }
    await this.conversationChanged(threadId);
    this.pendingInvalidation.delete(threadId);
  }

  private async conversationChanged(threadId: string): Promise<void> {
    this.options.sessions.markOutOfDate(threadId);
    // A replay waiting for the next turn was made from the old conversation.
    await this.options.worker.acpOp('discardPendingHandoffs', { threadId });
  }
}
