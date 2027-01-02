import {
  type ApprovalDecision,
  AUTO_VERIFY_ROW_KIND,
  autoVerifyResultPayloadSchema,
  COMPACTION_SUMMARY_MAX_CHARS,
  type CommittedRow,
  type ContextUsage,
  type InlineShellRun,
  InlineShellRunSchema,
  type PermissionLevel,
  permissionLevelSchema,
  type ReasoningEffort,
  reasoningEffortSchema,
  toolOutputRefSchema,
} from '@usagii/shared';
import { readContextUsage } from '../context-rows';
import type { GenUiBlockState } from '../genui-store';
import type {
  HydratedActivity,
  HydratedApprovalEvent,
  HydratedAutoVerifyReceipt,
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedHandoffNotice,
  HydratedPlanEntry,
  HydratedToolCall,
} from './types';
import { createTextRun, pushChunk, type TextRun } from './utf8-length';

/** A turn while its rows are folded in; `hydrate.ts` turns it into a `HydratedTurn`. */
export interface MutableTurn {
  turnId: string;
  presetId: string;
  presetVersion: number;
  route: 'fake' | 'openrouter' | 'acp';
  harnessId: string | null;
  providerId: string | null;
  startedAt?: number;
  endedAt?: number;
  firstThoughtAt?: number;
  lastThoughtAt?: number;
  firstTextAt?: number;
  lastActivityId?: string;
  model: string;
  effort: ReasoningEffort | null;
  permission: PermissionLevel | null;
  prompt: string;
  profile?: string;
  textRun: TextRun;
  thoughtRun: TextRun;
  toolOrder: string[];
  tools: Map<string, HydratedToolCall>;
  activity: Map<string, HydratedActivity>;
  plan: HydratedPlanEntry[];
  approvalOrder: string[];
  approvals: Map<string, HydratedApprovalEvent>;
  autoVerify: Map<number, HydratedAutoVerifyReceipt>;
  handoffs: HydratedHandoffNotice[];
  contextHandoff?: HydratedContextHandoff;
  compaction?: HydratedCompaction;
  contextUsage?: ContextUsage;
  genUiOrder: string[];
  genUiBlocks: Map<string, GenUiBlockState>;
  unknownVariants: string[];
  status: 'open' | 'completed' | 'stopped';
  needsReview: boolean;
  reason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  lastSeq: string;
}

type RowPayload = Record<string, unknown>;

/** Persisted inline shell runs among a thread's rows; the last row per `runId` wins. */
export function parseShellRunRows(rows: readonly CommittedRow[]): InlineShellRun[] {
  const byId = new Map<string, InlineShellRun>();
  for (const row of rows) {
    if (row.kind !== 'inline_shell_run' || !row.payloadJson) continue;
    try {
      const parsed = InlineShellRunSchema.safeParse(JSON.parse(row.payloadJson));
      if (parsed.success) byId.set(parsed.data.runId, parsed.data);
    } catch {
      // A malformed row is skipped.
    }
  }
  return [...byId.values()];
}

type ToolActivity = Extract<HydratedActivity, { kind: 'tool' }>;

const GENERIC_EXECUTE_TITLES = new Set([
  'shell',
  'bash',
  'sh',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
  'execute',
  'run',
]);

function isGenericToolTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_EXECUTE_TITLES.has(title.trim().toLowerCase());
}

function toolActivityMetadata(payload: Record<string, unknown>, previous?: ToolActivity) {
  const record = (value: unknown) =>
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() || undefined : undefined;
  const strings = (value: unknown) =>
    (Array.isArray(value) ? value : [value]).flatMap((entry) => text(entry) ?? []);
  const commandText = (value: unknown): string | undefined => {
    const direct = text(value);
    if (direct) return direct;
    if (Array.isArray(value)) {
      const joined = strings(value).join(' ').trim();
      return joined || undefined;
    }
    return undefined;
  };
  const input = record(payload.rawInput);
  const locations = Array.isArray(payload.locations)
    ? payload.locations.flatMap((location) => strings(record(location)?.path ?? location))
    : [];
  const paths = [
    ...new Set([
      ...locations,
      ...strings(payload.paths),
      ...strings(input?.path ?? input?.filePath ?? input?.paths),
    ]),
  ];
  const urls = [
    ...new Set([...strings(payload.urls), ...strings(input?.url), ...strings(input?.urls)]),
  ];
  return {
    paths: paths.length > 0 ? paths : previous?.paths,
    urls: urls.length > 0 ? urls : previous?.urls,
    query: text(payload.query) ?? text(input?.query) ?? text(input?.pattern) ?? previous?.query,
    name: previous?.name ?? text(payload.title),
    command:
      text(payload.command) ??
      // Separate lookups, so an empty `command` cannot shadow a populated `cmd`/`script`.
      commandText(input?.command) ??
      commandText(input?.cmd) ??
      commandText(input?.script) ??
      previous?.command,
    description:
      text(payload.description) ??
      text(input?.description ?? input?.purpose ?? input?.reason) ??
      previous?.description,
    agent: text(payload.agent) ?? previous?.agent,
    model: text(payload.model) ?? previous?.model,
  };
}

const nonNegative = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const idOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** Reads a `handoff_event` row's `context_handoff` payload; anything malformed reads as none. */
function readContextHandoff(payload: Record<string, unknown>): HydratedContextHandoff | null {
  if (!payload || typeof payload !== 'object' || payload.kind !== 'context_handoff') return null;
  const handoff = payload.handoff;
  if (!handoff || typeof handoff !== 'object') return null;
  const h = handoff as Record<string, unknown>;
  const strategy = h.strategy;
  if (
    strategy !== 'cache-prefix-reuse' &&
    strategy !== 'lean-snapshot-replay' &&
    strategy !== 'warm-session-delta'
  ) {
    return null;
  }
  return {
    fromHarness: idOrNull(h.fromHarness),
    toHarness: idOrNull(h.toHarness),
    fromModel: idOrNull(h.fromModel),
    toModel: idOrNull(h.toModel),
    strategy,
    snapshotTokens: nonNegative(h.snapshotTokens),
    savedTokensEstimate: nonNegative(h.savedTokensEstimate),
  };
}

/** Reads a `context_compacted` row; anything malformed reads as none. */
function readCompaction(payload: Record<string, unknown>): HydratedCompaction | null {
  if (!payload || typeof payload !== 'object' || payload.kind !== 'context_compacted') return null;
  const tokens = payload.tokens;
  if (!tokens || typeof tokens !== 'object') return null;
  const tk = tokens as Record<string, unknown>;
  return {
    sourceTokens: nonNegative(payload.sourceTokens),
    // `history` is the whole checkpoint, which already holds the pinned verbatim section, so
    // `pinned` is not added again.
    keptTokens: nonNegative(tk.system) + nonNegative(tk.tools) + nonNegative(tk.history),
    pinnedTokens: nonNegative(tk.pinned),
    ...(typeof payload.summaryMd === 'string' && payload.summaryMd.trim().length > 0
      ? { summaryMd: payload.summaryMd.slice(0, COMPACTION_SUMMARY_MAX_CHARS) }
      : {}),
    ...(payload.summaryTruncated === true ? { summaryTruncated: true } : {}),
    ...(payload.stage === 'stage1' || payload.stage === 'stage2' ? { stage: payload.stage } : {}),
    ...(typeof payload.modelUsed === 'string' && payload.modelUsed.length > 0
      ? { modelUsed: payload.modelUsed.slice(0, 256) }
      : {}),
    ...(typeof payload.failedModel === 'string' && payload.failedModel.length > 0
      ? { failedModel: payload.failedModel.slice(0, 256) }
      : {}),
    ...(typeof payload.manual === 'boolean' ? { manual: payload.manual } : {}),
  };
}

/** The turn a `turn.started` row opens. A repeated row keeps what `existing` already gathered. */
export function startTurn(
  turnId: string,
  row: CommittedRow,
  payload: RowPayload,
  existing?: MutableTurn,
): MutableTurn {
  const agent = (payload.agent ?? {}) as {
    route?: string;
    model?: string;
    harnessId?: string | null;
    providerId?: unknown;
    effort?: unknown;
    permission?: unknown;
  };
  const effort = reasoningEffortSchema.safeParse(agent.effort);
  const permission = permissionLevelSchema.safeParse(agent.permission);
  const nextRoute: 'fake' | 'openrouter' | 'acp' =
    agent.route === 'acp' ? 'acp' : agent.route === 'openrouter' ? 'openrouter' : 'fake';
  return {
    turnId,
    presetId: row.presetId ?? 'builder',
    presetVersion: row.presetVersion ?? 1,
    route: nextRoute,
    harnessId: typeof agent.harnessId === 'string' ? agent.harnessId : null,
    providerId: typeof agent.providerId === 'string' ? agent.providerId : null,
    startedAt: row.createdAt,
    model: typeof agent.model === 'string' ? agent.model : 'fake-v1',
    effort: effort.success ? effort.data : null,
    permission: permission.success ? permission.data : null,
    prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
    ...(typeof payload.profile === 'string' ? { profile: payload.profile } : {}),
    textRun: existing?.textRun ?? createTextRun(),
    thoughtRun: existing?.thoughtRun ?? createTextRun(),
    toolOrder: existing?.toolOrder ?? [],
    tools: existing?.tools ?? new Map(),
    activity: existing?.activity ?? new Map(),
    plan: existing?.plan ?? [],
    approvalOrder: existing?.approvalOrder ?? [],
    approvals: existing?.approvals ?? new Map(),
    autoVerify: existing?.autoVerify ?? new Map(),
    handoffs: existing?.handoffs ?? [],
    ...(existing?.contextHandoff ? { contextHandoff: existing.contextHandoff } : {}),
    ...(existing?.compaction ? { compaction: existing.compaction } : {}),
    ...(existing?.contextUsage ? { contextUsage: existing.contextUsage } : {}),
    genUiOrder: existing?.genUiOrder ?? [],
    genUiBlocks: existing?.genUiBlocks ?? new Map(),
    unknownVariants: existing?.unknownVariants ?? [],
    status: existing?.status ?? 'open',
    needsReview: existing?.needsReview ?? false,
    reason: existing?.reason ?? null,
    errorCode: existing?.errorCode ?? null,
    errorMessage: existing?.errorMessage ?? null,
    lastSeq: row.seq,
  };
}

/** Adds text to the thought or message before it, unless something else happened in between. */
function addActivityText(
  turn: MutableTurn,
  row: CommittedRow,
  kind: 'thought' | 'message',
  text: string,
): void {
  if (!text) return;
  const prev = turn.lastActivityId ? turn.activity.get(turn.lastActivityId) : undefined;
  if (prev?.kind === kind) {
    turn.activity.set(prev.id, {
      ...prev,
      text: prev.text + text,
      ...(row.createdAt === undefined ? {} : { updatedAt: row.createdAt }),
    });
    return;
  }
  const id = `:${row.seq}`;
  turn.activity.set(id, { kind, id, text, createdAt: row.createdAt });
  turn.lastActivityId = id;
}

function applyThoughtRow(turn: MutableTurn, row: CommittedRow, payload: RowPayload): void {
  const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
  const text = typeof payload.text === 'string' ? payload.text : '';
  pushChunk(turn.thoughtRun, startByte, text);
  addActivityText(turn, row, 'thought', text);
  if (text && row.createdAt !== undefined) {
    turn.firstThoughtAt ??= row.createdAt;
    turn.lastThoughtAt = row.createdAt;
  }
}

/** Updates a tool in the place it first appeared. */
function applyToolRow(turn: MutableTurn, row: CommittedRow, payload: RowPayload): void {
  const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
  if (!toolCallId) return;
  const id = `tool:${toolCallId}`;
  const previous = turn.activity.get(id);
  const previousTool = previous?.kind === 'tool' ? previous : undefined;
  const prev = turn.tools.get(toolCallId);
  if (!prev) turn.toolOrder.push(toolCallId);
  const nextTitle =
    typeof payload.title === 'string' && payload.title.trim().length > 0
      ? !prev?.title || !isGenericToolTitle(payload.title) || isGenericToolTitle(prev.title)
        ? payload.title.trim()
        : prev.title
      : (prev?.title ?? toolCallId);
  const incomingOutput =
    typeof payload.output === 'string' && payload.output.length > 0 ? payload.output : undefined;
  const outputRefParsed = toolOutputRefSchema.safeParse(payload.outputRef);
  const incomingOutputRef = outputRefParsed.success ? outputRefParsed.data : undefined;
  const tool: HydratedToolCall = {
    toolCallId,
    title: nextTitle,
    toolKind: typeof payload.toolKind === 'string' ? payload.toolKind : (prev?.toolKind ?? 'other'),
    status: (() => {
      const prevTerminal = prev?.status === 'completed' || prev?.status === 'failed';
      const incoming = typeof payload.status === 'string' ? payload.status : undefined;
      if (row.kind === 'tool.update' && prevTerminal) {
        return incoming === 'completed' || incoming === 'failed' ? incoming : prev.status;
      }
      if (
        typeof payload.exitCode === 'number' &&
        (!incoming || incoming === 'pending' || incoming === 'in_progress')
      ) {
        return payload.exitCode === 0 ? 'completed' : 'failed';
      }
      return incoming ?? prev?.status ?? (row.kind === 'tool.call' ? 'pending' : 'in_progress');
    })(),
    summary: typeof payload.summary === 'string' ? payload.summary : prev?.summary,
    // Inline output supersedes any earlier ref; a new ref supersedes earlier inline output.
    // A later update carrying neither keeps the previous full output/ref (old payloads
    // without either field simply leave both undefined).
    ...(incomingOutput !== undefined
      ? { fullOutput: incomingOutput }
      : incomingOutputRef
        ? {}
        : prev?.fullOutput
          ? { fullOutput: prev.fullOutput }
          : {}),
    ...(incomingOutputRef
      ? { outputRef: incomingOutputRef }
      : incomingOutput !== undefined
        ? {}
        : prev?.outputRef
          ? { outputRef: prev.outputRef }
          : {}),
    exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : prev?.exitCode,
  };
  turn.tools.set(toolCallId, tool);
  turn.activity.set(id, {
    ...tool,
    ...toolActivityMetadata(payload, previousTool),
    kind: 'tool',
    id,
    createdAt: previousTool?.createdAt ?? (row.kind === 'tool.call' ? row.createdAt : undefined),
    updatedAt: row.createdAt ?? previousTool?.updatedAt,
  });
  // An update changes a tool in its old place, so text around it still belongs together.
  if (!previousTool) turn.lastActivityId = id;
}

/** Folds one row into its turn. `ui.*` rows are not handled here: they can belong to an earlier turn. */
export function applyTurnRow(turn: MutableTurn, row: CommittedRow, payload: RowPayload): void {
  if (row.kind === 'text.range') {
    const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
    const text = typeof payload.text === 'string' ? payload.text : '';
    pushChunk(turn.textRun, startByte, text);
    addActivityText(turn, row, 'message', text);
    if (text && row.createdAt !== undefined) {
      turn.firstTextAt ??= row.createdAt;
    }
  } else if (row.kind === 'thought.range') {
    applyThoughtRow(turn, row, payload);
  } else if (row.kind === 'turn.steer') {
    const itemId = typeof payload.itemId === 'string' ? payload.itemId : row.seq;
    const text = typeof payload.prompt === 'string' ? payload.prompt : '';
    const id = `steer:${itemId}`;
    if (text) turn.activity.set(id, { kind: 'steer', id, itemId, text, createdAt: row.createdAt });
    turn.lastActivityId = id;
  } else if (row.kind === 'tool.call' || row.kind === 'tool.update') {
    applyToolRow(turn, row, payload);
  } else if (row.kind === AUTO_VERIFY_ROW_KIND) {
    const parsed = autoVerifyResultPayloadSchema.safeParse(payload);
    if (parsed.success) {
      const r = parsed.data;
      turn.autoVerify.set(r.attempt, {
        status: r.status,
        passed: r.passed,
        attempt: r.attempt,
        maxRetries: r.maxRetries,
        command: r.command,
        summary: r.summary,
        ...(r.willRetry !== undefined ? { willRetry: r.willRetry } : {}),
        ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}),
        ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
        ...(r.diagnostics !== undefined ? { diagnostics: r.diagnostics } : {}),
        ...(r.status === 'running' && row.createdAt !== undefined
          ? { startedAt: row.createdAt }
          : {}),
      });
    }
  } else if (row.kind === 'plan.update' && Array.isArray(payload.entries)) {
    turn.plan = payload.entries
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .map((e) => ({
        content: typeof e.content === 'string' ? e.content : '',
        status: typeof e.status === 'string' ? e.status : 'pending',
        priority: typeof e.priority === 'string' ? e.priority : 'medium',
      }))
      .filter((e) => e.content.length > 0);
  } else if (row.kind === 'approval.requested') {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (!requestId) return;
    if (!turn.approvals.has(requestId)) {
      turn.approvalOrder.push(requestId);
    }
    const existing = turn.approvals.get(requestId);
    turn.approvals.set(requestId, {
      requestId,
      toolCallId: typeof payload.toolCallId === 'string' ? payload.toolCallId : '',
      toolKey: typeof payload.toolKey === 'string' ? payload.toolKey : '',
      title: typeof payload.title === 'string' ? payload.title : requestId,
      toolKind: typeof payload.toolKind === 'string' ? payload.toolKind : 'other',
      decision: existing?.decision,
      reason: existing?.reason,
    });
  } else if (row.kind === 'approval.resolved') {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (!requestId) return;
    if (!turn.approvals.has(requestId)) {
      turn.approvalOrder.push(requestId);
    }
    const existing = turn.approvals.get(requestId);
    const dec = payload.decision;
    const validDecision: ApprovalDecision | undefined =
      dec === 'allow_once' || dec === 'allow_tool_in_thread' || dec === 'reject_once'
        ? dec
        : undefined;
    turn.approvals.set(requestId, {
      requestId,
      toolCallId: existing?.toolCallId ?? '',
      toolKey: existing?.toolKey ?? '',
      title: existing?.title ?? requestId,
      toolKind: existing?.toolKind ?? 'other',
      decision: validDecision,
      reason: typeof payload.reason === 'string' ? payload.reason : undefined,
    });
  } else if (row.kind === 'handoff.packet') {
    const packetId = typeof payload.packetId === 'string' ? payload.packetId : '';
    if (!packetId) return;
    turn.handoffs.push({
      packetId,
      digest: typeof payload.digest === 'string' ? payload.digest : '',
      selectedCount: typeof payload.selectedCount === 'number' ? payload.selectedCount : 0,
      omittedCount: typeof payload.omittedCount === 'number' ? payload.omittedCount : 0,
      targetRoute: typeof payload.targetRoute === 'string' ? payload.targetRoute : 'acp',
      targetHarnessId: typeof payload.targetHarnessId === 'string' ? payload.targetHarnessId : null,
      ...(typeof payload.targetProviderId === 'string' || payload.targetProviderId === null
        ? { targetProviderId: payload.targetProviderId }
        : {}),
    });
  } else if (row.kind === 'handoff_event') {
    const handoff = readContextHandoff(payload);
    if (handoff) turn.contextHandoff = handoff;
  } else if (row.kind === 'context_compacted') {
    const compaction = readCompaction(payload);
    if (compaction) turn.compaction = compaction;
  } else if (row.kind === 'context_usage') {
    turn.contextUsage = readContextUsage(payload) ?? turn.contextUsage;
  } else if (row.kind === 'acp.unknown') {
    const variant = typeof payload.variant === 'string' ? payload.variant : 'unknown';
    turn.unknownVariants.push(variant);
  } else if (row.kind === 'turn.ended') {
    turn.endedAt = row.createdAt;
    const status = payload.status;
    turn.status = status === 'stopped' ? 'stopped' : 'completed';
    turn.needsReview = Boolean(payload.needsReview);
    turn.reason = typeof payload.reason === 'string' ? payload.reason : null;
    turn.errorCode = typeof payload.errorCode === 'string' ? payload.errorCode : null;
    turn.errorMessage = typeof payload.errorMessage === 'string' ? payload.errorMessage : null;
  }
}
