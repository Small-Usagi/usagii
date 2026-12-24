import { randomUUID } from 'node:crypto';
import {
  canReplaceThreadTitle,
  type Profile,
  type ProfileHandoffAgentEvent,
  type ResourceScope,
  type ThreadTitleSource,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import type {
  CompiledSwitchResult,
  HandoffCompiler,
  RouteEndpointIdentity,
} from '../context/handoff-compiler';
import { buildHarnessKey, type HarnessPool } from '../context/harness-pool';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import type {
  GlobalStore,
  ScopedChecklistItemRow,
  ScopedCompactionCheckpointRow,
  ScopedEventRow,
  ScopedThreadRow,
  ScopedTurnCheckpointRow,
} from './global-store';
import type { ProfileStore, UsageEventRow } from './profile-store';

/**
 * @primitive EventStoreRouter
 * @invariants
 * - Routes every thread read/write to its ONE canonical SQLite store (`global.db` when
 *   `scope === 'global'`, else the active `profile.db`), guaranteeing a single monotonic `serverSeq`
 *   ledger per thread with zero replication or sync conflicts.
 * - `recordUsageEvent` ALWAYS writes to the active profile's `profile.db`, even when the thread
 *   itself lives in `global.db`.
 * - `setThreadScope(threadId, 'global')` enforces the Promotion Safety Gate:
 *   1. Scans every event payload with zero-dependency `maskSecretsWithPlaceholders` (aborting or
 *      redacting per `onSecretsDetected`).
 *   2. Strips all vendor `acpSessionId` / `acpSessionIds` fields from migrated events.
 *   3. Automatically promotes a profile-only parent project to `'global'` when `autoPromoteProject`
 *      is true.
 *   4. Moves the thread plus its `events`, `checklist_items`, `turn_checkpoints`, and
 *      `compaction_checkpoints` atomically.
 * - `setThreadTitle` applies the monotonic `title_source` rules (`'user'` is permanently locked).
 * - `prepareCrossProfileTurn` enforces Mandatory Cold Cross-Profile Handoff: whenever an active
 *   profile differs from a global thread's `lastActiveProfileId`, it NEVER reuses the prior
 *   profile's `HarnessPool` slot, `acpSessionId`, or vendor thinking blocks; it forces
 *   `HandoffCompiler` onto `lean-snapshot-replay` (`forceColdCrossProfile: true`) and appends a
 *   `profile_handoff` divider event (`Continued in <Profile B> · Cold Handoff`).
 * @consumers `ProfileManager`, `DurableChatService`, `packages/engine/test/profiles.test.ts`
 */

export class ThreadPromotionBlockedError extends Error {
  readonly code = 'secrets_detected_in_thread' as const;
  readonly findingCount: number;

  constructor(findingCount: number) {
    super(`Thread promotion to global blocked: detected ${findingCount} secret(s) in event log.`);
    this.name = 'ThreadPromotionBlockedError';
    this.findingCount = findingCount;
  }
}

export interface SetThreadScopeOptions {
  readonly onSecretsDetected?: 'abort' | 'redact';
  readonly autoPromoteProject?: boolean;
}

export interface SetThreadScopeResult {
  readonly threadId: string;
  readonly scope: ResourceScope;
  readonly movedEventCount: number;
  readonly strippedAcpSessionCount: number;
  readonly redactedSecretCount: number;
  readonly promotedProjectId?: string;
}

export interface CrossProfileTurnPreparation {
  readonly coldHandoffTriggered: boolean;
  readonly fromProfileId: string;
  readonly toProfileId: string;
  readonly harnessKey: string;
  readonly handoffResult: CompiledSwitchResult | null;
  readonly dividerEvent: ProfileHandoffAgentEvent | null;
}

const ACP_SESSION_KEY_RE = /^acp[_-]?session[_-]?ids?$/i;

function stripAcpSessionIds(value: unknown): {
  readonly value: unknown;
  readonly stripped: number;
} {
  if (Array.isArray(value)) {
    let stripped = 0;
    const next = value.map((item) => {
      const res = stripAcpSessionIds(item);
      stripped += res.stripped;
      return res.value;
    });
    return { value: next, stripped };
  }
  if (value && typeof value === 'object') {
    let stripped = 0;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (ACP_SESSION_KEY_RE.test(k)) {
        stripped += 1;
        continue;
      }
      const res = stripAcpSessionIds(v);
      stripped += res.stripped;
      next[k] = res.value;
    }
    return { value: next, stripped };
  }
  return { value, stripped: 0 };
}

function scanAndSanitizePayload(
  payloadJson: string,
  mode: 'abort' | 'redact',
): {
  readonly payloadJson: string;
  readonly strippedAcpSessionCount: number;
  readonly secretCount: number;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    const masked = maskSecretsWithPlaceholders(payloadJson);
    if (masked.findings.length > 0 && mode === 'abort') {
      throw new ThreadPromotionBlockedError(masked.findings.length);
    }
    return {
      payloadJson: mode === 'redact' ? masked.text : payloadJson,
      strippedAcpSessionCount: 0,
      secretCount: masked.findings.length,
    };
  }

  const stripped = stripAcpSessionIds(parsed);
  let secretCount = 0;

  const walkStrings = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const masked = maskSecretsWithPlaceholders(node);
      if (masked.findings.length > 0) {
        secretCount += masked.findings.length;
        return mode === 'redact' ? masked.text : node;
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(walkStrings);
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walkStrings(v);
      }
      return out;
    }
    return node;
  };

  const sanitized = walkStrings(stripped.value);
  if (secretCount > 0 && mode === 'abort') {
    throw new ThreadPromotionBlockedError(secretCount);
  }

  return {
    payloadJson: JSON.stringify(sanitized),
    strippedAcpSessionCount: stripped.stripped,
    secretCount,
  };
}

function stripSeq(ev: ScopedEventRow): Omit<ScopedEventRow, 'seq'> {
  return {
    eventId: ev.eventId,
    threadId: ev.threadId,
    turnId: ev.turnId,
    kind: ev.kind,
    profileId: ev.profileId,
    payloadJson: ev.payloadJson,
    isPinned: ev.isPinned,
    pinKind: ev.pinKind,
    createdAt: ev.createdAt,
  };
}

/**
 * Maps a compaction `cutoffSeq` from the source database onto the destination's new `seq`s: the
 * new seq of the last copied event at or before the cutoff, or `0` when none precede it.
 */
function remapCutoffSeq(cutoff: number, seqMap: ReadonlyArray<readonly [number, number]>): number {
  let mapped = 0;
  for (const [oldSeq, newSeq] of seqMap) {
    if (oldSeq <= cutoff && newSeq > mapped) mapped = newSeq;
  }
  return mapped;
}

/** Scans a plain text column (title, checklist label) with the same abort/redact policy. */
function scanAndSanitizeText(
  text: string,
  mode: 'abort' | 'redact',
): { readonly text: string; readonly secretCount: number } {
  const masked = maskSecretsWithPlaceholders(text);
  if (masked.findings.length > 0 && mode === 'abort') {
    throw new ThreadPromotionBlockedError(masked.findings.length);
  }
  return {
    text: mode === 'redact' && masked.findings.length > 0 ? masked.text : text,
    secretCount: masked.findings.length,
  };
}

function toHandoffSourceRows(events: readonly ScopedEventRow[]): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  for (const ev of events) {
    // Never carry vendor thinking blocks across profiles.
    if (ev.kind === 'thinking' || ev.kind === 'reasoning' || ev.kind === 'profile_handoff') {
      continue;
    }
    let kind = ev.kind;
    let payloadJson = ev.payloadJson;
    if (ev.kind === 'user.message') {
      kind = 'turn.started';
      try {
        const parsed = JSON.parse(ev.payloadJson) as Record<string, unknown>;
        payloadJson = JSON.stringify({
          prompt: typeof parsed.prompt === 'string' ? parsed.prompt : String(parsed.text ?? ''),
        });
      } catch {
        payloadJson = JSON.stringify({ prompt: ev.payloadJson });
      }
    } else if (ev.kind === 'assistant.message') {
      kind = 'text.range';
      try {
        const parsed = JSON.parse(ev.payloadJson) as Record<string, unknown>;
        payloadJson = JSON.stringify({
          startByte: 0,
          text: String(parsed.text ?? ''),
        });
      } catch {
        payloadJson = JSON.stringify({ startByte: 0, text: ev.payloadJson });
      }
    }
    rows.push({
      seq: String(ev.seq),
      kind,
      turnId: ev.turnId,
      presetId: 'builder',
      payloadJson,
      isPinned: ev.isPinned,
      pinKind: ev.pinKind,
    });
  }
  return rows;
}

export class EventStoreRouter {
  private readonly globalStore: GlobalStore;
  private activeProfileStore: ProfileStore;
  private readonly getDefaultThreadScope: () => ResourceScope;
  private readonly promoteProjectToGlobal: (projectId: string) => boolean;
  private readonly now: () => number;

  constructor(deps: {
    readonly globalStore: GlobalStore;
    readonly activeProfileStore: ProfileStore;
    readonly getDefaultThreadScope: () => ResourceScope;
    readonly promoteProjectToGlobal: (projectId: string) => boolean;
    readonly now?: () => number;
  }) {
    this.globalStore = deps.globalStore;
    this.activeProfileStore = deps.activeProfileStore;
    this.getDefaultThreadScope = deps.getDefaultThreadScope;
    this.promoteProjectToGlobal = deps.promoteProjectToGlobal;
    this.now = deps.now ?? Date.now;
  }

  /** Swaps the active `ProfileStore` handle in-process (zero restart). */
  setActiveProfileStore(store: ProfileStore): void {
    this.activeProfileStore = store;
  }

  getActiveProfileId(): string {
    return this.activeProfileStore.profileId;
  }

  /** Resolves the single canonical store owning `threadId`, or `null` if absent. */
  resolveThreadOwner(threadId: string): {
    readonly scope: ResourceScope;
    readonly store: GlobalStore | ProfileStore;
    readonly thread: ScopedThreadRow;
  } | null {
    const globalThread = this.globalStore.getThread(threadId);
    if (globalThread) {
      return { scope: 'global', store: this.globalStore, thread: globalThread };
    }
    const profileThread = this.activeProfileStore.getThread(threadId);
    if (profileThread) {
      return { scope: 'profile', store: this.activeProfileStore, thread: profileThread };
    }
    return null;
  }

  createThread(input: {
    readonly id?: string;
    readonly projectId?: string | null;
    readonly title: string;
    readonly scope?: ResourceScope;
  }): ScopedThreadRow {
    const scope = input.scope ?? this.getDefaultThreadScope();
    const now = this.now();
    const row = {
      id: input.id ?? randomUUID(),
      projectId: input.projectId ?? null,
      title: input.title,
      lastActiveProfileId: this.activeProfileStore.profileId,
      createdAt: now,
      updatedAt: now,
    };
    if (scope === 'global' && row.projectId) {
      // A global thread under a profile-only project would be orphaned in other profiles.
      this.promoteProjectToGlobal(row.projectId);
    }
    return scope === 'global'
      ? this.globalStore.upsertThread(row)
      : this.activeProfileStore.upsertThread(row);
  }

  listVisibleThreads(): ScopedThreadRow[] {
    // A scope move interrupted between its two transactions can leave one thread in both stores;
    // `global.db` wins (matching `resolveThreadOwner`) so the sidebar never shows it twice.
    const globalThreads = this.globalStore.listThreads();
    const globalIds = new Set(globalThreads.map((t) => t.id));
    const merged = [
      ...globalThreads,
      ...this.activeProfileStore.listThreads().filter((t) => !globalIds.has(t.id)),
    ];
    return merged.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getThread(threadId: string): ScopedThreadRow | null {
    return this.resolveThreadOwner(threadId)?.thread ?? null;
  }

  /**
   * Retitles a thread in its owning store when `canReplaceThreadTitle` allows `source` to replace
   * the current title. Returns false (nothing written) otherwise, e.g. on a person's rename.
   */
  setThreadTitle(threadId: string, title: string, source: ThreadTitleSource): boolean {
    const owner = this.resolveThreadOwner(threadId);
    if (!owner || !canReplaceThreadTitle(owner.thread.titleSource ?? 'default', source)) {
      return false;
    }
    owner.store.setThreadTitle(threadId, title, source);
    return true;
  }

  appendEvent(input: {
    readonly eventId?: string;
    readonly threadId: string;
    readonly turnId?: string | null;
    readonly kind: string;
    readonly payload: Record<string, unknown>;
    readonly isPinned?: boolean;
    readonly pinKind?: string | null;
  }): ScopedEventRow {
    const owner = this.resolveThreadOwner(input.threadId);
    if (!owner) {
      throw new Error(`Thread "${input.threadId}" not found in global.db or active profile.db.`);
    }
    return owner.store.appendEvent({
      eventId: input.eventId ?? randomUUID(),
      threadId: input.threadId,
      turnId: input.turnId ?? null,
      kind: input.kind,
      profileId: this.activeProfileStore.profileId,
      payloadJson: JSON.stringify(input.payload),
      isPinned: input.isPinned ?? false,
      pinKind: input.pinKind ?? null,
      createdAt: this.now(),
    });
  }

  listEvents(threadId: string): ScopedEventRow[] {
    const owner = this.resolveThreadOwner(threadId);
    if (!owner) return [];
    return owner.store.listEvents(threadId);
  }

  upsertChecklistItem(item: ScopedChecklistItemRow): void {
    const owner = this.resolveThreadOwner(item.threadId);
    if (!owner) {
      throw new Error(`Thread "${item.threadId}" not found.`);
    }
    owner.store.upsertChecklistItem(item);
  }

  listChecklistItems(threadId: string): ScopedChecklistItemRow[] {
    const owner = this.resolveThreadOwner(threadId);
    return owner ? owner.store.listChecklistItems(threadId) : [];
  }

  upsertTurnCheckpoint(cp: ScopedTurnCheckpointRow): void {
    const owner = this.resolveThreadOwner(cp.threadId);
    if (!owner) {
      throw new Error(`Thread "${cp.threadId}" not found.`);
    }
    owner.store.upsertTurnCheckpoint(cp);
  }

  listTurnCheckpoints(threadId: string): ScopedTurnCheckpointRow[] {
    const owner = this.resolveThreadOwner(threadId);
    return owner ? owner.store.listTurnCheckpoints(threadId) : [];
  }

  upsertCompactionCheckpoint(cp: ScopedCompactionCheckpointRow): void {
    const owner = this.resolveThreadOwner(cp.threadId);
    if (!owner) {
      throw new Error(`Thread "${cp.threadId}" not found.`);
    }
    owner.store.upsertCompactionCheckpoint(cp);
  }

  listCompactionCheckpoints(threadId: string): ScopedCompactionCheckpointRow[] {
    const owner = this.resolveThreadOwner(threadId);
    return owner ? owner.store.listCompactionCheckpoints(threadId) : [];
  }

  /**
   * ALWAYS records token usage in the active profile's `profile.db`, even on a `'global'` thread.
   */
  recordUsageEvent(input: {
    readonly id?: string;
    readonly threadId: string;
    readonly turnId?: string | null;
    readonly providerId: string;
    readonly modelId: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly scope?: string;
  }): UsageEventRow {
    return this.activeProfileStore.recordUsageEvent({
      id: input.id ?? randomUUID(),
      profileId: this.activeProfileStore.profileId,
      threadId: input.threadId,
      turnId: input.turnId ?? null,
      providerId: input.providerId,
      modelId: input.modelId,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      scope: input.scope,
      createdAt: this.now(),
    });
  }

  /**
   * Atomically moves a thread (+ events, checklist_items, turn_checkpoints, compaction_checkpoints)
   * between `profile.db` and `global.db`, enforcing the Promotion Safety Gate when moving to `'global'`.
   */
  setThreadScope(
    threadId: string,
    targetScope: ResourceScope,
    options: SetThreadScopeOptions = {},
  ): SetThreadScopeResult {
    const owner = this.resolveThreadOwner(threadId);
    if (!owner) {
      throw new Error(`Thread "${threadId}" not found.`);
    }
    const otherStore = owner.scope === 'global' ? this.activeProfileStore : this.globalStore;
    if (owner.scope === targetScope) {
      // Self-heal a stale copy an interrupted earlier move left in the other store.
      if (owner.scope === 'global' && otherStore.getThread(threadId)) {
        otherStore.db.transaction(() => otherStore.deleteThread(threadId))();
      }
      return {
        threadId,
        scope: targetScope,
        movedEventCount: 0,
        strippedAcpSessionCount: 0,
        redactedSecretCount: 0,
      };
    }

    const sourceStore = owner.store;
    const destStore = targetScope === 'global' ? this.globalStore : this.activeProfileStore;

    const events = sourceStore.listEvents(threadId);
    const checklist = sourceStore.listChecklistItems(threadId);
    const turnCheckpoints = sourceStore.listTurnCheckpoints(threadId);
    const compactionCheckpoints = sourceStore.listCompactionCheckpoints(threadId);

    let strippedAcpSessionCount = 0;
    let redactedSecretCount = 0;
    const preparedEvents: Array<Omit<ScopedEventRow, 'seq'>> = [];
    let title = owner.thread.title;
    let preparedChecklist: ScopedChecklistItemRow[] = [...checklist];
    let preparedTurnCheckpoints: ScopedTurnCheckpointRow[] = [...turnCheckpoints];
    let preparedCompactionCheckpoints: ScopedCompactionCheckpointRow[] = [...compactionCheckpoints];

    if (targetScope === 'global') {
      // The Promotion Safety Gate covers every text column that moves into the shared
      // `global.db`, not only event payloads: checkpoints, compaction summaries, checklist
      // labels and the title can quote a secret or carry an `acpSessionId` too.
      const secretMode = options.onSecretsDetected ?? 'abort';
      for (const ev of events) {
        const sanitized = scanAndSanitizePayload(ev.payloadJson, secretMode);
        strippedAcpSessionCount += sanitized.strippedAcpSessionCount;
        redactedSecretCount += sanitized.secretCount;
        preparedEvents.push({ ...stripSeq(ev), payloadJson: sanitized.payloadJson });
      }
      const sanitizedTitle = scanAndSanitizeText(title, secretMode);
      redactedSecretCount += sanitizedTitle.secretCount;
      title = sanitizedTitle.text;
      preparedChecklist = checklist.map((item) => {
        const label = scanAndSanitizeText(item.label, secretMode);
        redactedSecretCount += label.secretCount;
        return { ...item, label: label.text };
      });
      preparedTurnCheckpoints = turnCheckpoints.map((cp) => {
        const sanitized = scanAndSanitizePayload(cp.payloadJson, secretMode);
        strippedAcpSessionCount += sanitized.strippedAcpSessionCount;
        redactedSecretCount += sanitized.secretCount;
        return { ...cp, payloadJson: sanitized.payloadJson };
      });
      preparedCompactionCheckpoints = compactionCheckpoints.map((cp) => {
        const sanitized = scanAndSanitizePayload(cp.summaryJson, secretMode);
        strippedAcpSessionCount += sanitized.strippedAcpSessionCount;
        redactedSecretCount += sanitized.secretCount;
        return { ...cp, summaryJson: sanitized.payloadJson };
      });
    } else {
      for (const ev of events) {
        preparedEvents.push(stripSeq(ev));
      }
    }

    const modelConfig = sourceStore.getThreadModelConfig(threadId);
    const movedAt = this.now();

    // Write into destination store atomically first; only then remove from source store.
    // The copy is idempotent: any partial copy an interrupted earlier move left behind is
    // dropped first (ON DELETE CASCADE), so retrying never hits the `event_id` UNIQUE index.
    const writeDest = destStore.db.transaction(() => {
      destStore.deleteThread(threadId);
      const threadRow = {
        id: owner.thread.id,
        projectId: owner.thread.projectId,
        title,
        titleSource: owner.thread.titleSource,
        lastActiveProfileId: owner.thread.lastActiveProfileId,
        createdAt: owner.thread.createdAt,
        updatedAt: movedAt,
      };
      destStore.upsertThread(threadRow);
      // `seq` is a per-database AUTOINCREMENT shared by all threads, so copied events get new
      // values; remember the mapping to rewrite compaction `cutoffSeq`.
      const seqMap: Array<readonly [number, number]> = [];
      for (let i = 0; i < preparedEvents.length; i += 1) {
        const written = destStore.appendEvent(preparedEvents[i] as Omit<ScopedEventRow, 'seq'>);
        seqMap.push([(events[i] as ScopedEventRow).seq, written.seq]);
      }
      for (const item of preparedChecklist) {
        destStore.upsertChecklistItem(item);
      }
      for (const cp of preparedTurnCheckpoints) {
        destStore.upsertTurnCheckpoint(cp);
      }
      for (const ccp of preparedCompactionCheckpoints) {
        destStore.upsertCompactionCheckpoint({
          ...ccp,
          cutoffSeq: remapCutoffSeq(ccp.cutoffSeq, seqMap),
        });
      }
      destStore.setThreadModelConfig(threadId, modelConfig);
      // `appendEvent` touches `last_active_profile_id` / `updated_at`; restore them once at the end.
      destStore.upsertThread(threadRow);
    });
    writeDest();

    const removeSource = sourceStore.db.transaction(() => {
      sourceStore.deleteThread(threadId);
    });
    removeSource();

    let promotedProjectId: string | undefined;
    if (
      targetScope === 'global' &&
      owner.thread.projectId &&
      options.autoPromoteProject !== false
    ) {
      if (this.promoteProjectToGlobal(owner.thread.projectId)) {
        promotedProjectId = owner.thread.projectId;
      }
    }

    return {
      threadId,
      scope: targetScope,
      movedEventCount: preparedEvents.length,
      strippedAcpSessionCount,
      redactedSecretCount,
      ...(promotedProjectId ? { promotedProjectId } : {}),
    };
  }

  /**
   * Enforces Mandatory Cold Cross-Profile Handoff before running a turn on a `'global'` thread
   * whose `lastActiveProfileId` belongs to a different profile.
   */
  async prepareCrossProfileTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly activeProfile: Profile;
    readonly target: RouteEndpointIdentity;
    readonly worktreePath?: string;
    readonly harnessPool?: HarnessPool;
    readonly handoffCompiler: HandoffCompiler;
  }): Promise<CrossProfileTurnPreparation> {
    const owner = this.resolveThreadOwner(input.threadId);
    if (!owner) {
      throw new Error(`Thread "${input.threadId}" not found.`);
    }

    const fromProfileId = owner.thread.lastActiveProfileId;
    const toProfileId = input.activeProfile.id;
    const scopedTarget: RouteEndpointIdentity = {
      ...input.target,
      profileId: toProfileId,
      worktreePath: input.worktreePath ?? input.target.worktreePath ?? null,
    };
    const harnessKey = buildHarnessKey(scopedTarget);

    if (owner.scope !== 'global' || fromProfileId === toProfileId) {
      return {
        coldHandoffTriggered: false,
        fromProfileId,
        toProfileId,
        harnessKey,
        handoffResult: null,
        dividerEvent: null,
      };
    }

    // Never reuse the previous profile's HarnessPool slot or acpSessionId.
    const events = this.globalStore.listEvents(input.threadId);
    const checklist = this.globalStore.listChecklistItems(input.threadId);
    const sourceRows = toHandoffSourceRows(events);

    const handoffResult = await input.handoffCompiler.compile({
      packetId: `profile-handoff-${input.turnId}`,
      threadId: input.threadId,
      rows: sourceRows,
      checklistItems: checklist.map((item) => ({
        itemId: item.id,
        label: item.label,
        checked: item.checked,
        revision: 1,
      })),
      source: {
        ...input.target,
        profileId: fromProfileId,
        worktreePath: input.worktreePath ?? input.target.worktreePath ?? null,
      },
      target: scopedTarget,
      mode: 'lean',
      forceColdCrossProfile: true,
      warmTargetSession: null,
    });

    const dividerEvent: ProfileHandoffAgentEvent = {
      v: 1,
      kind: 'profile_handoff',
      threadId: input.threadId,
      turnId: input.turnId,
      fromProfileId,
      toProfileId,
      toProfileName: input.activeProfile.name,
      mode: 'lean-snapshot-replay',
      label: `Continued in ${input.activeProfile.name} · Cold Handoff`,
    };

    this.globalStore.appendEvent({
      eventId: randomUUID(),
      threadId: input.threadId,
      turnId: input.turnId,
      kind: 'profile_handoff',
      profileId: toProfileId,
      payloadJson: JSON.stringify(dividerEvent),
      isPinned: false,
      pinKind: null,
      createdAt: this.now(),
    });

    // Only now that the divider is written does the thread belong to the new profile.
    this.globalStore.setThreadLastActiveProfile(input.threadId, toProfileId);

    return {
      coldHandoffTriggered: true,
      fromProfileId,
      toProfileId,
      harnessKey,
      handoffResult,
      dividerEvent,
    };
  }
}
