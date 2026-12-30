import {
  CONTEXT_ITEM_LIST_CAP,
  type ContextExclusionResult,
  type ContextItem,
  type ContextItemsListResult,
  type ContextPin,
  type ContextRecallPolicy,
  type ContextReseedResult,
  decodeComposerRefArg,
  parseUserTurnEnvelope,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import { FILE_REF_PREFIX } from '../composer/attachment-read-dedupe';
import { resolveRowPin } from '../db/event-metadata';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { SessionReadHashTracker } from '../tools/read-hashes';
import type { AgentSessions } from '../turns/agent-sessions';
import {
  type ContextExclusion,
  itemKeyOf,
  parsePayload,
  promptParts,
  pruneStub,
} from './exclusions';
import { type CachePrices, evaluatePruneCacheImpact } from './prune-economics';
import { memoizeTokenCounts } from './token-memo';

/** Later turns a pruned item is assumed to be read again in; nothing knows how long a chat gets. */
export const EXPECTED_REMAINING_TURNS = 10;
const LABEL_CHARS = 160;

type Row = HandoffSourceRow;

export interface AttachedImage {
  readonly ordinal: number;
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
}

/** The list entry, with what pruning it needs to know. */
interface ItemDetail extends ContextItem {
  readonly seq: string;
  /** Events of the item, its own `eventId` first. */
  readonly events: readonly string[];
  /** Files whose text it holds, as written in the event. */
  readonly paths: readonly string[];
  /** Exclusion belonging directly to this item (not inherited from a parent prompt). */
  readonly ownExclusion: ContextExclusion | null;
}

export interface ContextItemsOptions {
  readonly worker: SqliteWorkerClient;
  readonly sessions: AgentSessions;
  readonly readHashes: SessionReadHashTracker;
  readonly countTokens: (text: string) => number;
  /** The thread's shown rows as stored, without exclusions applied. */
  readonly readRows: (threadId: string) => Promise<readonly Row[]>;
  readonly readImages: (threadId: string, turnId: string) => Promise<readonly AttachedImage[]>;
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
}

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > LABEL_CHARS ? `${line.slice(0, LABEL_CHARS - 1).trimEnd()}…` : line;
};

/** A picture's cost, by the usual tile rule; vendors differ, so this is an estimate too. */
const imageTokens = (image: AttachedImage): number =>
  Math.min(1_600, Math.ceil(((image.width ?? 1_000) * (image.height ?? 1_000)) / 750));

const outputTokens = (payload: Record<string, unknown>, count: (t: string) => number): number => {
  if (typeof payload.output === 'string') return count(payload.output);
  const ref = payload.outputRef as { byteLength?: unknown } | undefined;
  return typeof ref?.byteLength === 'number' ? Math.ceil(ref.byteLength / 4) : 0;
};

/** Everything of the conversation a person can prune, oldest first. */
export function buildContextItems(input: {
  readonly rows: readonly Row[];
  readonly images: ReadonlyMap<string, readonly AttachedImage[]>;
  readonly exclusions: readonly ContextExclusion[];
  readonly pinnedItemIds: ReadonlySet<string>;
  /** Last turn a compaction summary replaced. */
  readonly compactedUpTo: string | null;
  readonly countTokens: (text: string) => number;
}): ItemDetail[] {
  const { rows, countTokens } = input;
  const turnOrder = [...new Set(rows.flatMap((r) => r.turnId ?? []))];
  const compactedTurns = new Set(
    input.compactedUpTo && turnOrder.includes(input.compactedUpTo)
      ? turnOrder.slice(0, turnOrder.indexOf(input.compactedUpTo) + 1)
      : [],
  );
  const rootTurn = rows.find((r) => r.kind === 'turn.started')?.turnId ?? null;

  interface Group {
    readonly key: string;
    readonly first: Row;
    readonly turnId: string;
    readonly rows: { readonly row: Row; readonly payload: Record<string, unknown> }[];
  }
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const payload = parsePayload(row.payloadJson);
    const key = itemKeyOf({ ...row, payload });
    if (!key || !row.turnId || !row.eventId) continue;
    const group = groups.get(key) ?? { key, first: row, turnId: row.turnId, rows: [] };
    group.rows.push({ row, payload });
    groups.set(key, group);
  }

  const exclusionsOf = new Map<string, ContextExclusion[]>();
  for (const exclusion of input.exclusions) {
    const known = exclusionsOf.get(exclusion.eventId);
    if (known) known.push(exclusion);
    else exclusionsOf.set(exclusion.eventId, [exclusion]);
  }

  const items: ItemDetail[] = [];
  for (const { first, turnId, rows: members } of groups.values()) {
    const events = members.flatMap((m) => m.row.eventId ?? []);
    const excluded = events.flatMap((id) => exclusionsOf.get(id) ?? []);
    const add = (
      kind: ContextItem['kind'],
      item: { label: string; tokens: number; partKey?: string; paths?: readonly string[] },
      pinId: string,
    ): void => {
      const partKey = item.partKey ?? '';
      const byPart = (key: string) => excluded.find((e) => e.partKey === key);
      const own = byPart(partKey);
      const parent = partKey !== '' ? byPart('') : undefined;
      // Pruning a whole message prunes its attachments too; the message counts their tokens.
      const superseded = parent?.state === 'active';
      const by = superseded ? parent : (own ?? parent);
      items.push({
        eventId: by?.eventId ?? events[0] ?? '',
        partKey,
        turnId,
        kind,
        label: oneLine(item.label),
        tokens: item.tokens,
        pinned:
          !by?.unpinned &&
          (input.pinnedItemIds.has(`turn:${turnId}:${pinId}`) ||
            members.some((m) => resolveRowPin(m.row, m.payload).isPinned)),
        rootGoal: kind === 'prompt' && turnId === rootTurn,
        compacted: compactedTurns.has(turnId),
        exclusion: by
          ? {
              id: by.id,
              state: by.state,
              recallPolicy: by.recallPolicy,
              tokensSaved: own && !superseded ? by.tokenSavedEst : 0,
            }
          : null,
        seq: first.seq,
        events,
        paths: item.paths ?? [],
        ownExclusion: own ?? null,
      });
    };
    const last = members.at(-1)?.payload ?? {};
    const joined = (): string => members.map((m) => String(m.payload.text ?? '')).join('');
    if (first.kind === 'turn.started') {
      const prompt = typeof last.prompt === 'string' ? last.prompt : '';
      const parts = promptParts(prompt);
      const attached = parts.map((part) => ({
        partKey: part.key,
        label: part.label,
        tokens: countTokens(part.content),
        paths: part.ref.startsWith(FILE_REF_PREFIX)
          ? [decodeComposerRefArg(part.ref.slice(FILE_REF_PREFIX.length))]
          : [],
      }));
      const partTokens = attached.reduce((sum, part) => sum + part.tokens, 0);
      add(
        'prompt',
        {
          label: parseUserTurnEnvelope(prompt).prompt,
          tokens: Math.max(0, countTokens(prompt) - partTokens),
          paths: attached.flatMap((part) => part.paths),
        },
        'user',
      );
      for (const part of attached) add('attachment', part, 'user');
      for (const image of input.images.get(turnId) ?? []) {
        const partKey = `image:${image.ordinal}`;
        add('attachment', { partKey, label: image.label, tokens: imageTokens(image) }, 'user');
      }
    } else if (first.kind === 'text.range') {
      add('reply', { label: joined(), tokens: countTokens(joined()) }, 'assistant');
    } else if (first.kind === 'thought.range') {
      add('thinking', { label: joined(), tokens: countTokens(joined()) }, 'thought');
    } else if (first.kind === 'plan.update') {
      const text = JSON.stringify(last.entries ?? []);
      const entries = Array.isArray(last.entries) ? (last.entries as { content?: unknown }[]) : [];
      const label = entries.map((entry) => String(entry.content ?? '')).join(', ');
      add('plan', { label, tokens: countTokens(text) }, 'plan');
    } else {
      const all = members.map((m) => m.payload);
      const field = (name: string): string =>
        String(all.findLast((p) => typeof p[name] === 'string' && p[name] !== '')?.[name] ?? '');
      const shown = [field('title'), field('command'), field('summary')].filter(Boolean).join('\n');
      const output = Math.max(0, ...all.map((p) => outputTokens(p, countTokens)));
      const paths = [...new Set(all.flatMap((p) => (Array.isArray(p.paths) ? p.paths : [])))];
      const tokens = countTokens(shown) + output;
      const id = String(members[0]?.payload.toolCallId ?? '');
      add('tool', { label: field('title'), tokens, paths: paths.map(String) }, `tool:${id}`);
    }
  }
  return items;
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
    const images = new Map(
      await Promise.all(
        turnIds.map(async (id) => [id, await this.options.readImages(threadId, id)] as const),
      ),
    );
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
          ({ seq: _seq, events: _events, paths: _paths, ownExclusion: _ownExclusion, ...item }) =>
            item,
        ),
      truncated: items.length > CONTEXT_ITEM_LIST_CAP,
      totalTokens: sum(inContext),
      prunedTokens: pruned('active'),
      stagedTokens: pruned('staged'),
      appliedMode: this.appliedMode(threadId),
      reseedTokens: Math.max(
        0,
        Math.min(this.options.reseedTokens, sum(inContext) - pruned('active')),
      ),
    };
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

    const stubTokens = this.countTokens(pruneStub(item.tokens, item.seq));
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
    if (state === 'active' && item.ownExclusion?.state !== 'active') {
      await this.becameActive(threadId, [{ item, eventId: item.eventId }]);
    }
    if (state === 'active' && input.recallPolicy === 'allow_recall') {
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
    if (activated.length === 0) return 0;
    const { items } = await this.load(threadId);
    await this.becameActive(
      threadId,
      activated.map((e) => ({
        eventId: e.eventId,
        item: items.find((i) => i.partKey === e.partKey && i.events.includes(e.eventId)),
      })),
    );
    if (activated.some((e) => e.recallPolicy === 'allow_recall')) {
      this.options.onRecallablePrune?.(threadId);
    }
    return activated.length;
  }

  /** Starts a new agent session with the next message, with everything pruned left out. */
  async reseed(threadId: string): Promise<ContextReseedResult> {
    const activated = await this.activateStaged(threadId);
    await this.options.restartSession(threadId);
    return { threadId, reseeded: true, activated };
  }

  private async becameActive(
    threadId: string,
    changes: readonly { readonly item: ItemDetail | undefined; readonly eventId: string }[],
  ): Promise<void> {
    const root = await this.options.worktreeRoot(threadId);
    for (const { item, eventId } of changes) {
      const absolute = (item?.paths ?? []).map((path) =>
        root && !/^(?:[\\/]|[A-Za-z]:)/.test(path)
          ? `${root.replace(/[\\/]+$/, '')}/${path}`
          : path,
      );
      this.options.readHashes.onContextItemPruned(threadId, eventId, absolute);
    }
    await this.conversationChanged(threadId);
  }

  private async conversationChanged(threadId: string): Promise<void> {
    this.options.sessions.markOutOfDate(threadId);
    // A replay waiting for the next turn was made from the old conversation.
    await this.options.worker.acpOp('discardPendingHandoffs', { threadId });
  }
}
