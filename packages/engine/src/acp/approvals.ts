import { createHash, randomUUID } from 'node:crypto';
import {
  APPROVAL_TITLE_MAX_BYTES,
  type ApprovalDecision,
  type PendingApprovalItem,
  type SettingsChange,
  type SubagentToolPolicy,
  type ToolPermissionRule,
} from '@usagii/shared';
import {
  type AcpPermissionToolCallShape,
  COMMAND_KEYS,
  permissionCallFromAcpToolCall,
} from '../security/acp-permission-call';
import {
  evaluatePermissionRules,
  hiddenCommands,
  isMutatingPermissionTool,
  type PermissionRuleVerdict,
  type PermissionToolCall,
} from '../security/permission-rules';
import { isRiskyCall } from '../security/risky-actions';

const TOOL_KEY_TITLE_CHARS = 48;

/**
 * What a thread grant covers. The readable title is shortened and has local paths removed, so a command also carries
 * a digest of its exact text: allowing one command never allows another that merely starts the same, or that comes
 * under the same title.
 */
export function approvalToolKey(
  toolCall: AcpPermissionToolCallShape | undefined,
  toolKind: string,
  title: string,
): string {
  const key = `${toolKind}:${title.slice(0, TOOL_KEY_TITLE_CHARS)}`;
  const call = permissionCallFromAcpToolCall(toolCall, null);
  // A kind the harness reports (read, search, …) is no reason to leave a command out here: a grant has no rules to
  // fall back on. Only a title that is nothing but a tool's name stands for whatever the tool is given.
  const hides = hiddenCommands({ ...call, nameFromTitle: true }).length > 0;
  if (toolKind !== 'execute' && !hides) return key;
  const input = Object(toolCall?.rawInput) as Record<string, unknown>;
  const named = COMMAND_KEYS.flatMap((name) =>
    input[name] === undefined ? [] : [[name, input[name]]],
  );
  const only = named.length > 0 ? named[0]?.[1] : (toolCall?.title ?? title);
  const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  // Marked, so that no command written like this list can have the same key.
  if (named.length > 1 || typeof only !== 'string') {
    return `${key}#json-${digest(JSON.stringify(named))}`;
  }
  if (only === title && title.length <= TOOL_KEY_TITLE_CHARS) return key;
  return `${key}#${digest(only)}`;
}

/** Fits one request into the `approval.list.result` limits: a single oversized item would void the whole list. */
export function toPendingApprovalItem(record: PendingApprovalRecord): PendingApprovalItem {
  return {
    requestId: record.requestId,
    turnId: record.turnId,
    toolCallId: record.toolCallId.slice(0, 128),
    toolKey: record.toolKey.slice(0, 128),
    title: fitTitle(record.title || record.toolKey),
    toolKind: record.toolKind.slice(0, 64),
    ...(record.change ? { change: record.change } : {}),
  };
}

function fitTitle(title: string): string {
  const bytes = Buffer.from(title);
  if (bytes.length <= APPROVAL_TITLE_MAX_BYTES) return title;
  // The replacement character of a cut code point and the mark both take three bytes.
  return `${bytes
    .subarray(0, APPROVAL_TITLE_MAX_BYTES - 6)
    .toString('utf8')
    .replace(/\uFFFD$/, '')}…`;
}

/** `always` asks for every call, `ask` unless a rule or grant allows it, `risky` only for what `isRiskyCall` names. */
export type ApprovalMode = 'deny' | 'always' | 'ask' | 'risky' | 'allow';

export interface PendingApprovalRecord {
  readonly requestId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly toolKey: string;
  readonly title: string;
  readonly toolKind: string;
  /** What would change in Usagii's settings. */
  readonly change?: SettingsChange;
}

/**
 * One approval request. `permissionCall` (tool name + primary argument) opts the request into the
 * declarative rule gate; without it only the mode/grant policy applies.
 */
export type ApprovalRequestInput = Omit<PendingApprovalRecord, 'requestId'> & {
  readonly requestId?: string;
  readonly permissionCall?: PermissionToolCall;
  /**
   * Forces an interactive approval prompt even when the parent thread is in `allow` (Full Auto),
   * has a thread grant, or matches a declarative `allow` rule (used by subagent `ask` tool
   * policies). Never overrides `deny` rules or a `read_only` (`defaultMode: 'deny'`) ceiling.
   */
  readonly forceAsk?: boolean;
  /** The call is known to change nothing, whatever its name: a forced ask may open a card in a read-only turn. */
  readonly reads?: boolean;
};

export interface ApprovalResolution {
  readonly decision: ApprovalDecision;
  readonly optionId: string | null;
  readonly reason: string;
}

interface InternalPending {
  readonly record: PendingApprovalRecord;
  readonly resolve: (res: ApprovalResolution) => void;
  readonly permissionCall?: PermissionToolCall;
  readonly reads?: boolean;
  readonly forceAsk?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  settled: boolean;
}

/** Observes interactive (pending) requests only; policy auto-decisions never open a gate. */
export interface ApprovalObserver {
  readonly onPending?: (record: PendingApprovalRecord) => void;
  readonly onSettled?: (record: PendingApprovalRecord, resolution: ApprovalResolution) => void;
}

export interface ApprovalPolicyOptions {
  readonly defaultMode?: ApprovalMode;
  readonly timeoutMs?: number;
  readonly initialThreadGrants?: ReadonlySet<string>;
  readonly observer?: ApprovalObserver;
  /** Declarative user/project tool rules evaluated ahead of the mode/grant policy. */
  readonly rules?: readonly ToolPermissionRule[];
  /** What the chat's agent says about a tool. The stricter of it and `rules` counts. */
  readonly toolPolicy?: (call: PermissionToolCall) => SubagentToolPolicy;
}

/**
 * @primitive ApprovalPolicyEngine
 * @invariants
 * - Engine-owned Deny/Ask/Allow policy and single-resolution latch for ACP
 *   `session/request_permission` and worktree mutation authorization (R8).
 * - Declarative rule gate (requests carrying `permissionCall`), in this order:
 *   1. a matching `deny` rule rejects (`rule_deny`) — never overridden by `allow` or Full Auto;
 *   2. a `read_only` turn (`defaultMode: 'deny'`) rejects every mutating call (`policy_deny`)
 *      whatever the rules say; non-mutating calls (Read/Search/WebFetch) may still `ask`/`allow`
 *      through a matching rule or a `forceAsk` request (which opens a card), and are otherwise
 *      denied;
 *   3. a matching `ask` rule always opens an interactive card, ignoring Full Auto and thread grants;
 *   4. a matching `allow` rule auto-allows (`rule_allow`);
 *   Mode `always` turns every verdict but `deny` into `ask`, reads included, so neither `allow` rules nor thread
 *   grants answer for the user. Mode `risky` opens a card only for what `isRiskyCall` names.
 *   5. otherwise the existing thread-grant / mode policy applies unchanged.
 * - Ids resolve exactly once; unknown/stale ids fail closed.
 * - The observer's `onPending` fires only for a request still awaiting a decision after
 *   `onRequested` ran (one that callback cancelled gets `onSettled` alone).
 * @consumers `AcpAdapter`, `WorktreeBroker` (via `AcpAdapter`), `SubagentApprovalScope`,
 *   `DurableChatService`, `packages/engine/test/permission-rules.test.ts`
 */
export class ApprovalPolicyEngine {
  private defaultMode: ApprovalMode;
  private readonly timeoutMs: number;
  private readonly threadToolGrants: Set<string>;
  private readonly pending = new Map<string, InternalPending>();
  private readonly retiredIds = new Set<string>();
  private readonly observer: ApprovalObserver | undefined;
  private readonly rules: readonly ToolPermissionRule[];
  private readonly toolPolicy: ApprovalPolicyOptions['toolPolicy'];

  constructor(options: ApprovalPolicyOptions = {}) {
    this.observer = options.observer;
    this.rules = options.rules ?? [];
    this.toolPolicy = options.toolPolicy;
    this.defaultMode = options.defaultMode ?? 'ask';
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.threadToolGrants = new Set(options.initialThreadGrants ?? []);
  }

  hasThreadGrant(toolKey: string): boolean {
    return this.threadToolGrants.has(toolKey);
  }

  seedThreadGrants(grants: Iterable<string>): void {
    for (const g of grants) {
      this.threadToolGrants.add(g);
    }
  }

  /** True when this engine forbids every mutating call (a `read_only` turn). */
  get isReadOnly(): boolean {
    return this.defaultMode === 'deny';
  }

  /** Current effective approval mode (updates live via `setDefaultMode`). */
  get currentMode(): ApprovalMode {
    return this.defaultMode;
  }

  /**
   * Changes the turn's approval mode live and re-evaluates open prompts.
   * Refuses to loosen a `read_only` (`deny`) ceiling. Never overrides `deny`/`ask` rules or `forceAsk`.
   */
  setDefaultMode(nextMode: ApprovalMode): { readonly applied: boolean; readonly settled: number } {
    if (this.defaultMode === 'deny' && nextMode !== 'deny') {
      return { applied: false, settled: 0 };
    }
    this.defaultMode = nextMode;
    let settled = 0;
    for (const [requestId, entry] of [...this.pending.entries()]) {
      if (entry.settled) continue;
      const verdict = entry.permissionCall ? this.evaluateOwnRules(entry.permissionCall) : null;
      if (verdict?.decision === 'deny') continue;
      const mutating =
        !entry.reads &&
        (entry.permissionCall ? isMutatingPermissionTool(entry.permissionCall.toolName) : true);
      if (nextMode === 'deny') {
        if (mutating || (!verdict?.decision && !entry.forceAsk)) {
          if (this.settleInternal(requestId, 'reject_once', null, 'policy_deny')) settled += 1;
        }
        continue;
      }
      if (entry.forceAsk || verdict?.decision === 'ask') continue;
      if (
        nextMode === 'allow' ||
        (nextMode === 'risky' &&
          !isRiskyCall(entry.permissionCall, {
            toolKind: entry.record.toolKind,
            reads: entry.reads,
          }))
      ) {
        if (this.settleInternal(requestId, 'allow_once', 'allow_once', 'policy_allow')) {
          settled += 1;
        }
      }
    }
    return { applied: true, settled };
  }

  /**
   * What the rules say about a call, before grants. A caller that only acts on `ask` and `deny` (reads, MCP tools)
   * learns here that the mode wants a card as well.
   */
  evaluateRules(call: PermissionToolCall): PermissionRuleVerdict {
    const verdict = this.evaluateOwnRules(call);
    if (verdict.decision === 'deny' || verdict.decision === 'ask') return verdict;
    const asks =
      this.defaultMode === 'always' ||
      // Reads and searches are otherwise never brought to `requestApproval`; secrets and other folders are.
      (this.defaultMode === 'risky' &&
        verdict.decision === null &&
        !isMutatingPermissionTool(call.toolName) &&
        isRiskyCall(call));
    return asks ? { decision: 'ask', rule: null } : verdict;
  }

  private evaluateOwnRules(call: PermissionToolCall): PermissionRuleVerdict {
    const verdict = evaluatePermissionRules(this.rules, call);
    const policy = this.toolPolicy?.(call) ?? 'inherit';
    if (policy === 'inherit' || verdict.decision === policy) return verdict;
    const stricter = (['deny', 'ask', 'allow'] as const).find(
      (decision) => decision === policy || decision === verdict.decision,
    );
    return stricter === policy ? { decision: policy, rule: null } : verdict;
  }

  listPending(threadId?: string): PendingApprovalRecord[] {
    const out: PendingApprovalRecord[] = [];
    for (const entry of this.pending.values()) {
      if (!entry.settled && (!threadId || entry.record.threadId === threadId)) {
        out.push(entry.record);
      }
    }
    return out;
  }

  /** Evaluates non-interactive policy or pauses cleanly on an engine-correlated pending request. */
  requestApproval(
    input: ApprovalRequestInput,
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const requestId = input.requestId ?? `apr-${randomUUID()}`;
    if (this.pending.has(requestId) || this.retiredIds.has(requestId)) {
      return Promise.resolve({
        decision: 'reject_once',
        optionId: null,
        reason: 'duplicate_or_reused_id',
      });
    }

    const autoResolve = (res: ApprovalResolution): Promise<ApprovalResolution> => {
      this.retiredIds.add(requestId);
      callbacks?.onResolved?.(requestId, res);
      return Promise.resolve(res);
    };
    const call = input.permissionCall;
    const verdict = call ? this.evaluateOwnRules(call) : null;
    const asksAlways = this.defaultMode === 'always';
    const mutating = !input.reads && (call ? isMutatingPermissionTool(call.toolName) : true);

    if (verdict?.decision === 'deny') {
      return autoResolve({ decision: 'reject_once', optionId: null, reason: 'rule_deny' });
    }

    // A forced ask (a hook's `requireApproval`, e.g. forwarded from a subagent) may still open a
    // card for a non-mutating call in a read-only turn; mutations stay refused.
    if (this.defaultMode === 'deny' && (mutating || (!verdict?.decision && !input.forceAsk))) {
      return autoResolve({ decision: 'reject_once', optionId: null, reason: 'policy_deny' });
    }

    if (!input.forceAsk && !asksAlways && verdict?.decision === 'allow') {
      return autoResolve({ decision: 'allow_once', optionId: 'allow_once', reason: 'rule_allow' });
    }

    const forceAsk = input.forceAsk === true || verdict?.decision === 'ask' || asksAlways;
    if (
      !forceAsk &&
      (this.threadToolGrants.has(input.toolKey) ||
        this.defaultMode === 'allow' ||
        (this.defaultMode === 'risky' && !isRiskyCall(call, input)))
    ) {
      const res: ApprovalResolution = {
        decision: 'allow_once',
        optionId: 'allow_once',
        reason: this.threadToolGrants.has(input.toolKey) ? 'thread_grant' : 'policy_allow',
      };
      this.retiredIds.add(requestId);
      callbacks?.onResolved?.(requestId, res);
      return Promise.resolve(res);
    }

    const record: PendingApprovalRecord = {
      requestId,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      toolKey: input.toolKey,
      title: input.title,
      toolKind: input.toolKind,
      ...(input.change ? { change: input.change } : {}),
    };

    return new Promise<ApprovalResolution>((resolve) => {
      const entry: InternalPending = {
        record,
        ...(call ? { permissionCall: call } : {}),
        ...(input.reads !== undefined ? { reads: input.reads } : {}),
        ...(input.forceAsk !== undefined ? { forceAsk: input.forceAsk } : {}),
        settled: false,
        resolve: (res) => {
          resolve(res);
          callbacks?.onResolved?.(requestId, res);
        },
      };

      entry.timer = setTimeout(() => {
        this.settleInternal(requestId, 'reject_once', null, 'timeout');
      }, this.timeoutMs);

      this.pending.set(requestId, entry);
      callbacks?.onRequested?.(record);
      // `onRequested` may cancel the request at once (a harness cancel that raced the parent
      // assigning its id): observers then already saw `onSettled`, never announce it as pending.
      if (this.pending.get(requestId) === entry && !entry.settled) {
        this.notify(() => this.observer?.onPending?.(record));
      }
    });
  }

  /** Resolves a pending request exactly once; unknown/stale/already-resolved IDs fail closed. */
  resolveRequest(
    requestId: string,
    decision: ApprovalDecision,
    threadId?: string,
  ):
    | {
        readonly ok: true;
        readonly record: PendingApprovalRecord;
        readonly resolution: ApprovalResolution;
      }
    | { readonly ok: false; readonly code: 'not_found' | 'already_resolved' } {
    if (this.retiredIds.has(requestId)) {
      return { ok: false, code: 'already_resolved' };
    }
    const entry = this.pending.get(requestId);
    if (!entry || entry.settled) {
      return { ok: false, code: 'not_found' };
    }
    if (threadId && entry.record.threadId !== threadId) {
      return { ok: false, code: 'not_found' };
    }

    if (decision === 'allow_tool_in_thread') {
      this.threadToolGrants.add(entry.record.toolKey);
    }
    const optionId =
      decision === 'reject_once'
        ? 'reject_once'
        : decision === 'allow_tool_in_thread'
          ? 'allow_always'
          : 'allow_once';
    const resolution = this.settleInternal(requestId, decision, optionId, 'user_decision');
    if (!resolution) {
      return { ok: false, code: 'already_resolved' };
    }
    return { ok: true, record: entry.record, resolution };
  }

  /** Cancels a single open approval request with an explicit non-user reason (e.g. subagent stop). */
  cancelRequest(
    requestId: string,
    reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop',
  ): boolean {
    return this.settleInternal(requestId, 'reject_once', null, reason) !== null;
  }

  /** Cancels every open approval request on abort, timeout, harness switch, or engine shutdown. */
  cancelAllPending(reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop'): number {
    let count = 0;
    for (const requestId of [...this.pending.keys()]) {
      if (this.settleInternal(requestId, 'reject_once', null, reason)) {
        count += 1;
      }
    }
    return count;
  }

  private settleInternal(
    requestId: string,
    decision: ApprovalDecision,
    optionId: string | null,
    reason: string,
  ): ApprovalResolution | null {
    const entry = this.pending.get(requestId);
    if (!entry || entry.settled) {
      return null;
    }
    entry.settled = true;
    this.pending.delete(requestId);
    this.retiredIds.add(requestId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const resolution: ApprovalResolution = { decision, optionId, reason };
    entry.resolve(resolution);
    this.notify(() => this.observer?.onSettled?.(entry.record, resolution));
    return resolution;
  }

  /** Observer failures never affect the approval latch. */
  private notify(fn: () => void): void {
    try {
      fn();
    } catch {
      // Swallowed by design: observers are best-effort mirrors.
    }
  }
}
