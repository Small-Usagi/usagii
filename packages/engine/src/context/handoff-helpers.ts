import type { ContextPin } from '@usagii/shared';
import type { HandoffReplayItem, HandoffSourceRow } from '../acp/handoff';
import { redactSensitiveText } from '../preview/trace-redaction';
import type { TokenCounter } from './tokenizer';

/**
 * @primitive handoff-helpers
 * @invariants
 * - Pure, side-effect-free helpers for compaction and handoff replay deduplication.
 * - Never drops an explicit user pin absent from the rendered snapshot text.
 * - Matches only complete summary blocks (never arbitrary substrings) when deduplicating pins.
 * - Reserves space for the latest outcome before prepending older warm-delta turns.
 * @consumers `HandoffCompiler`, `BackgroundCompactor`, `DurableChatService`
 */

/**
 * Finds the root goal prompt from the earliest `turn.started` row with a non-empty prompt.
 * Used during multi-compaction cuts so later slices never overwrite Turn 1's original goal.
 */
export function findRootGoalPrompt(rows: readonly HandoffSourceRow[]): string | undefined {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
  for (const row of ordered) {
    if (row.kind !== 'turn.started') continue;
    try {
      const payload = JSON.parse(row.payloadJson) as { prompt?: unknown };
      if (typeof payload.prompt === 'string' && payload.prompt.trim().length > 0) {
        return payload.prompt.trim();
      }
    } catch {
      // Skip malformed rows when scanning for Turn 1's goal.
    }
  }
  return undefined;
}

function clipTokens(
  text: string,
  maxTokens: number,
  counter: TokenCounter,
  targetFamily?: string,
): string {
  const cleaned = redactSensitiveText(text).trim();
  if (!cleaned) return '';
  if (counter.countTokens(cleaned, targetFamily) <= maxTokens) return cleaned;
  let lo = 0;
  let hi = cleaned.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${cleaned.slice(0, mid).trimEnd()}...`;
    if (counter.countTokens(candidate, targetFamily) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${cleaned.slice(0, lo).trimEnd()}...` : '';
}

/**
 * Extracts a multi-turn summary for `warm-session-delta` covering recent non-thought user and
 * assistant turns since the previous switch (up to the last 4 turns). When `budget` is given,
 * reserves space for the latest outcome first so a long earlier user prompt never truncates it.
 */
export function extractWarmDeltaSummary(
  items: readonly HandoffReplayItem[],
  budget?: {
    readonly maxTokens: number;
    readonly tokenCounter: TokenCounter;
    readonly targetFamily?: string;
  },
): string {
  const conversational = items.filter(
    (item) =>
      (item.role === 'assistant' || item.role === 'user') &&
      item.kind !== 'thought' &&
      item.text.trim().length > 0,
  );
  if (conversational.length === 0) {
    const fallback = items
      .slice(-2)
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n');
    return budget
      ? clipTokens(fallback, budget.maxTokens, budget.tokenCounter, budget.targetFamily)
      : fallback;
  }
  const turnIds: string[] = [];
  const seen = new Set<string>();
  for (let i = conversational.length - 1; i >= 0; i -= 1) {
    const match = /^turn:([^:]+):/.exec(conversational[i]?.itemId ?? '');
    const tid = match?.[1];
    if (tid && !seen.has(tid)) {
      seen.add(tid);
      turnIds.unshift(tid);
      if (turnIds.length >= 4) break;
    }
  }
  const windowIds = new Set(turnIds);
  const selected =
    windowIds.size > 0
      ? conversational.filter((item) => {
          const match = /^turn:([^:]+):/.exec(item.itemId);
          return match?.[1] ? windowIds.has(match[1]) : false;
        })
      : conversational.slice(-2);
  if (selected.length === 1) {
    const only = selected[0]?.text.trim() ?? '';
    return budget
      ? clipTokens(only, budget.maxTokens, budget.tokenCounter, budget.targetFamily)
      : only;
  }
  if (!budget) {
    return selected.map((item) => `[${item.role}] ${item.text.trim()}`).join('\n');
  }
  // Reserve the latest assistant reply (or final conversational item) first, then prepend earlier
  // turns newest-first only while the combined chronological summary fits within `maxTokens`.
  const latestIdx =
    selected.findLastIndex((item) => item.role === 'assistant') >= 0
      ? selected.findLastIndex((item) => item.role === 'assistant')
      : selected.length - 1;
  const latest = selected[latestIdx];
  if (!latest) return '';
  const latestLine = clipTokens(
    `[${latest.role}] ${latest.text.trim()}`,
    budget.maxTokens,
    budget.tokenCounter,
    budget.targetFamily,
  );
  const kept: Array<{ readonly index: number; readonly line: string }> = [
    { index: latestIdx, line: latestLine },
  ];
  for (let i = selected.length - 1; i >= 0; i -= 1) {
    if (i === latestIdx) continue;
    const item = selected[i];
    if (!item) continue;
    const line = `[${item.role}] ${redactSensitiveText(item.text).trim()}`;
    const candidate = [...kept, { index: i, line }].sort((a, b) => a.index - b.index);
    if (
      budget.tokenCounter.countTokens(
        candidate.map((entry) => entry.line).join('\n'),
        budget.targetFamily,
      ) <= budget.maxTokens
    ) {
      kept.splice(0, kept.length, ...candidate);
    }
  }
  return kept.map((entry) => entry.line).join('\n');
}

const PIN_BULLET_RE = /^- \[[^\]]+\] (.*)$/;

/**
 * Extracts complete trimmed verbatim blocks from a rendered snapshot or compaction checkpoint
 * (`### Pinned Goal` bodies and `- [...]` entries under verbatim pin blocks), never matching
 * arbitrary substrings inside longer instructions.
 */
function extractExactSummaryBlocks(markdown: string): ReadonlySet<string> {
  const blocks = new Set<string>();
  const addSections = (text: string): void => {
    const sections = text.split(/(?=^### )/m);
    for (const rawSection of sections) {
      const section = rawSection.trim();
      if (!section) continue;
      const firstNl = section.indexOf('\n');
      const heading = firstNl >= 0 ? section.slice(0, firstNl).trim() : section;
      const body = firstNl >= 0 ? section.slice(firstNl + 1).trim() : '';
      if (!body) continue;
      if (heading === '### Prior Compaction Checkpoint') {
        addSections(body);
        continue;
      }
      if (heading === '### Pinned Goal') {
        // Written as it is: only the bullets below are indented.
        blocks.add(body);
        continue;
      }
      if (
        heading === '### Pinned Plan & Decisions (Verbatim)' ||
        heading === '### Pinned Context'
      ) {
        let current: string[] = [];
        const flush = (): void => {
          if (current.length > 0) {
            blocks.add(current.join('\n').trim());
            current = [];
          }
        };
        for (const line of body.split('\n')) {
          const bullet = PIN_BULLET_RE.exec(line);
          if (bullet) {
            flush();
            current.push(bullet[1] ?? '');
          } else if (current.length > 0 && line.startsWith('  ')) {
            current.push(line.slice(2));
          } else if (current.length > 0 && line.length === 0) {
            current.push('');
          } else {
            flush();
          }
        }
        flush();
      }
    }
  };
  addSections(markdown);
  return blocks;
}

/**
 * Filters out pinned items whose exact trimmed text already appears as a complete block in
 * `snapshotText` (e.g. `Pinned Goal` or `Prior Compaction Checkpoint`), never on substring matches.
 */
export function filterUnduplicatedPins(
  pins: readonly ContextPin[],
  pinnedItems: readonly HandoffReplayItem[],
  snapshotText: string,
): readonly ContextPin[] {
  if (!snapshotText) return pins;
  const blocks = extractExactSummaryBlocks(snapshotText);
  return pins.filter((pin) => {
    const item = pinnedItems.find((entry) => entry.itemId === pin.target);
    const body = (item?.text ?? pin.target).trim();
    if (!body) return false;
    return !blocks.has(body);
  });
}

/**
 * Drops only pre-cutoff pinned messages (`index < preCutoffCount`) from `context` when their
 * exact trimmed text is already embedded as a complete block inside `checkpointSummaryMd`.
 * Post-cutoff messages are never removed.
 */
export function deduplicatePinnedContextMessages<
  T extends { readonly content: string; readonly pinned?: boolean },
>(
  messages: readonly T[],
  checkpointSummaryMd: string | undefined,
  preCutoffCount: number = messages.length,
): T[] {
  if (!checkpointSummaryMd || preCutoffCount <= 0) return [...messages];
  const blocks = extractExactSummaryBlocks(checkpointSummaryMd);
  return messages.filter((msg, index) => {
    if (index >= preCutoffCount || !msg.pinned) return true;
    const body = msg.content.trim();
    return body.length === 0 || !blocks.has(body);
  });
}

export function renderReplayItems(items: readonly HandoffReplayItem[]): string {
  return items.map((item) => `[${item.itemId} ${item.kind}/${item.role}] ${item.text}`).join('\n');
}

export function verbatimReplayItem(item: HandoffReplayItem): HandoffReplayItem {
  if (item.kind !== 'turn' || item.role !== 'assistant') return item;
  return { ...item, text: item.text.replace(/^\[(?:builder|reviewer)\] /, '') };
}

export function pruneStaleToolSummary(item: HandoffReplayItem): HandoffReplayItem {
  if (item.kind !== 'tool') return item;
  const arrow = item.text.indexOf(' -> ');
  if (arrow === -1) return item;
  return {
    ...item,
    text: `${item.text.slice(0, arrow)} -> [tool output archived]`,
  };
}

/** Appends a visible truncation notice whenever `warm-session-delta` halving drops diff lines. */
export function formatDeltaDiff(body: string, truncated: boolean): string {
  if (!truncated) return body;
  return body
    ? `${body}\n[diff truncated to fit handoff budget]`
    : '[diff truncated to fit handoff budget]';
}

/** Builds a scoped route endpoint identity sharing a common worktree and WSL distro context. */
export function buildScopedSwitchEndpoint<T extends object>(
  endpoint: T,
  worktreePath: string | undefined,
  distro: string | null,
): T & { readonly worktreePath: string | undefined; readonly distro: string | null } {
  return { ...endpoint, worktreePath, distro };
}

/** Builds the `cache-prefix-reuse` handoff record and token breakdown for a warm same-prefix turn. */
export function buildCachePrefixReuseHandoff(input: {
  readonly turnId: string;
  readonly threadId: string;
  readonly harnessId: string | null;
  readonly modelId: string | null;
  readonly systemTokens: number;
  readonly toolTokens: number;
  readonly context: readonly { readonly pinned?: boolean; readonly content: string }[];
  readonly tokenCounter: TokenCounter;
  readonly now?: number;
}): {
  readonly record: {
    readonly id: string;
    readonly threadId: string;
    readonly fromHarness: string | null;
    readonly fromModel: string | null;
    readonly toHarness: string | null;
    readonly toModel: string | null;
    readonly strategy: 'cache-prefix-reuse';
    readonly snapshotTokens: number;
    readonly savedTokensEstimate: number;
    readonly createdAt: number;
  };
  readonly tokens: {
    readonly system: number;
    readonly tools: number;
    readonly pinned: number;
    readonly history: number;
  };
} {
  return {
    record: {
      id: input.turnId,
      threadId: input.threadId,
      fromHarness: input.harnessId,
      fromModel: input.modelId,
      toHarness: input.harnessId,
      toModel: input.modelId,
      strategy: 'cache-prefix-reuse',
      snapshotTokens: 0,
      savedTokensEstimate: 0,
      createdAt: input.now ?? Date.now(),
    },
    tokens: {
      system: input.systemTokens,
      tools: input.toolTokens,
      pinned: input.tokenCounter.countTokens(
        input.context
          .filter((message) => message.pinned)
          .map((message) => message.content)
          .join('\n'),
      ),
      history: input.tokenCounter.countTokens(
        input.context
          .filter((message) => !message.pinned)
          .map((message) => message.content)
          .join('\n'),
      ),
    },
  };
}

/** Computes a SHA-256 fingerprint for a turn's static prompt prefix and route identity. */
export function computeStaticPrefixFingerprint(
  route: string,
  harnessId: string | null,
  providerId: string | null,
  modelId: string | null,
  serializedPrefix: string,
): string {
  return new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([route, harnessId, providerId, modelId, serializedPrefix]))
    .digest('hex');
}

/** Computes a session-compatibility key for the active agent and its instruction prefix. */
export function computeAgentInstructionsKey(agent: {
  readonly id: string;
  readonly instructions: string;
}): string {
  return computeStaticPrefixFingerprint('agent', agent.id, null, null, agent.instructions);
}

/** Determines whether a pending handoff packet remains valid for the next turn launch. */
export function canReusePendingHandoff(input: {
  readonly pending: {
    readonly targetRoute: string;
    readonly targetHarnessId: string | null;
  } | null;
  readonly hydrated: {
    readonly targetProviderId?: string | null;
    readonly strategy?: string;
  } | null;
  readonly route: string;
  readonly harnessId: string | null;
  readonly providerId: string | null;
  readonly warmDeltaValid: boolean;
}): boolean {
  if (!input.pending) return false;
  if (input.pending.targetRoute !== input.route) return false;
  if (input.pending.targetHarnessId !== input.harnessId) return false;
  if (input.hydrated?.strategy === 'warm-session-delta' && !input.warmDeltaValid) return false;
  const targetProvider = input.hydrated?.targetProviderId;
  return targetProvider === undefined || (targetProvider ?? null) === (input.providerId ?? null);
}

/** Builds a `HandoffRecord` from a compiled handoff packet and endpoint identities. */
export function buildCompiledHandoffRecord<TStrategy extends string>(input: {
  readonly id: string;
  readonly threadId: string;
  readonly source: { readonly harnessId: string | null; readonly modelId?: string | null };
  readonly target: { readonly harnessId: string | null; readonly modelId?: string | null };
  readonly strategy: TStrategy;
  readonly snapshotTokens: number;
  readonly savedTokensEstimate: number;
  readonly now?: number;
}) {
  return {
    id: input.id,
    threadId: input.threadId,
    fromHarness: input.source.harnessId,
    fromModel: input.source.modelId ?? null,
    toHarness: input.target.harnessId,
    toModel: input.target.modelId ?? null,
    strategy: input.strategy,
    snapshotTokens: input.snapshotTokens,
    savedTokensEstimate: input.savedTokensEstimate,
    createdAt: input.now ?? Date.now(),
  };
}

/** Builds the cold lean-replay options used when a warm-session resume cannot proceed. */
export function buildWarmFallbackCompileInput<
  TSource,
  TTarget,
  TRows,
  TPins,
  TChecklist,
  TGit,
  TCp,
>(input: {
  readonly packetId: string;
  readonly threadId: string;
  readonly rows: TRows;
  readonly pins: TPins;
  readonly checklistItems: TChecklist;
  readonly source: TSource;
  readonly target: TTarget;
  readonly budgetTokens: number;
  readonly worktreeRoot: string;
  readonly distro: string | undefined;
  readonly gitExec?: TGit;
  readonly latestCheckpoint: TCp;
}) {
  return {
    packetId: input.packetId,
    threadId: input.threadId,
    rows: input.rows,
    pins: input.pins,
    checklistItems: input.checklistItems,
    source: input.source,
    target: input.target,
    mode: 'lean' as const,
    forceColdCrossProfile: true,
    skipPoolUpdate: true,
    budgetTokens: input.budgetTokens,
    worktreeRoot: input.worktreeRoot,
    distro: input.distro,
    ...(input.gitExec ? { gitExec: input.gitExec } : {}),
    latestCheckpoint: input.latestCheckpoint,
    warmTargetSession: null,
    recordCacheSavings: false,
  };
}

/** Builds the `harness.switched.payload` sent when a switch needs no replay packet. */
export function buildDormantSwitchPayload<
  TRoute extends string,
  TMode extends string,
  TTransition extends string,
>(input: {
  readonly threadId: string;
  readonly targetRoute: TRoute;
  readonly targetHarnessId: string | null;
  readonly replayMode: TMode;
  readonly transitionKind: TTransition;
}) {
  const zeroHash = '0'.repeat(64);
  return {
    threadId: input.threadId,
    packetId: 'pkt-dormant',
    digest: zeroHash,
    prefixHash: zeroHash,
    selectedCount: 0,
    omittedCount: 0,
    targetRoute: input.targetRoute,
    targetHarnessId: input.targetHarnessId,
    replayMode: input.replayMode,
    transitionKind: input.transitionKind,
    estimatedTokens: 0,
    tokensSaved: 0,
  };
}
