import { randomUUID } from 'node:crypto';
import type { ApprovalDecision, SubagentToolPolicy } from '@usagii/shared';
import {
  ApprovalPolicyEngine,
  type ApprovalRequestInput,
  type ApprovalResolution,
  type PendingApprovalRecord,
} from '../acp/approvals';
import {
  canonicalPermissionToolName,
  hiddenCommands,
  isMutatingPermissionTool,
  type PermissionRuleVerdict,
  type PermissionToolCall,
} from '../security/permission-rules';

const TOOL_POLICY_STRENGTH: Readonly<Record<SubagentToolPolicy, number>> = {
  inherit: 0,
  allow: 1,
  ask: 2,
  deny: 3,
};

/** The stricter of two subagent tool policies (`deny` > `ask` > `allow` > `inherit`). */
function strongestToolPolicy(a: SubagentToolPolicy, b: SubagentToolPolicy): SubagentToolPolicy {
  return TOOL_POLICY_STRENGTH[a] >= TOOL_POLICY_STRENGTH[b] ? a : b;
}

/**
 * Candidate names a declarative-rule call is looked up under in a profile's `toolPolicies`: the
 * raw name and its permission-rule canonical name (`fs/read_text_file` -> `Read` -> `read_file`).
 * A file the harness has Usagii write can be new or changed, so it counts as `write_file` and
 * `edit_file`, and a command behind another name as `run_command`.
 */
export function subagentPolicyNamesForCall(call: PermissionToolCall): readonly string[] {
  return [
    ...new Set([
      call.toolName,
      canonicalPermissionToolName(call.toolName),
      ...(call.toolName === 'fs/write_text_file' ? ['write_file'] : []),
      ...(hiddenCommands(call).length > 0 ? ['run_command'] : []),
    ]),
  ];
}

/**
 * @primitive SubagentApprovalScope
 * @invariants A write subagent's approvals go through its PARENT turn's `ApprovalPolicyEngine`:
 * `ask` parents surface each child write/command as a normal pending approval on the parent
 * `(threadId, turnId)` (via `approval.list` / `approval.respond`), `full` parents auto-allow, and
 * thread grants are shared. Exception: when the run's `gate` answers `requireApproval` (the role's
 * `toolPolicies` mark the tool `ask`), the request is forwarded with `forceAsk`, so it raises an
 * interactive card even under a `full` (Full Auto) parent or a thread grant; forced approval never
 * overrides a deny (a `deny` rule, a `read_only` ceiling or a refusing gate still rejects). Child ids never collide with the parent's: `sessionId` becomes
 * `subagent:<runId>`, `toolCallId` `subagent:<runId>:<id>`, `requestId` `apr-sub-<runId>-<uuid>`.
 * `cancelAllPending` (child stop/dispose) rejects only this child's own open requests, never the
 * parent's, and refuses (`stop`) every request whose async gate settles afterwards, so a stopped
 * child never opens a parent card; `cancelRequest(id)` cancels one of the child's own forwarded
 * requests on the parent and answers `false` for any other id. A write child's `evaluateRules` is
 * the parent's verdict tightened by the profile's explicit tool policy (`deny` refuses, `ask`
 * prompts), and its forwarded requests carry the same tightening, so a profile's `Read` restriction
 * is authoritative on the direct ACP `fs/read_text_file` path. With `readOnly: true` (read-only subagents), `isReadOnly` is `true` and:
 * - Ceiling: every mutating or unclassifiable request (no `permissionCall`, or
 *   `isMutatingPermissionTool`) is refused (`policy_deny`) before any gate or parent sees it;
 *   `evaluateRules` answers `deny` for a mutating call and `hasThreadGrant` is `false` for a
 *   mutating tool key. Nothing (parent `full`, an `allow` rule, a grant) lets the child mutate.
 * - A non-mutating call first passes the gate (a refusal keeps the gate's reason), then follows
 *   the role's effective `toolPolicies` entry (stricter of the gate's `policy` and the sync
 *   `toolPolicy` lookup): `deny` refuses (`tool_policy_deny`); `ask` is forwarded with `forceAsk`
 *   (a card on the parent); `allow` answers the question the parent's mode would ask
 *   (`tool_policy_allow`), but never lifts what the parent's `evaluateRules` says: a `deny` rule
 *   refuses, and an `ask` rule, "Ask every time" and a risky read still ask; `inherit` / unlisted
 *   is forwarded unchanged, so the parent's `deny` / `ask` / `allow` rules, approval mode and
 *   thread grants decide exactly as for a write child. `evaluateRules` mirrors this for callers
 *   that cannot await (the ACP `fs/read_text_file` rule gate): the stricter of the parent's
 *   verdict and the explicit policy.
 * @consumers `DurableChatService.handleSubagentSpawn`, `packages/engine/test/subagent-approval-scope.test.ts`, `packages/engine/test/durable-chat-subagents.integration.test.ts`
 */
export class SubagentApprovalScope extends ApprovalPolicyEngine {
  private readonly ownRequestIds = new Set<string>();
  /** Bumped by `cancelAllPending`; a request whose gate settles under a newer epoch is refused. */
  private cancelEpoch = 0;

  constructor(
    private readonly parent: ApprovalPolicyEngine,
    private readonly scope: {
      readonly runId: string;
      readonly threadId: string;
      readonly turnId: string;
    },
    /**
     * Optional engine-boundary gate (the run's `AgentHookRunner.beforeToolCall`): a refused request
     * resolves `reject_once` with the gate's reason and never reaches the parent.
     */
    private readonly gate?: (request: Omit<PendingApprovalRecord, 'requestId'>) => Promise<{
      readonly allowed: boolean;
      readonly reason?: string;
      readonly requireApproval?: boolean;
      /** The profile's `toolPolicies` entry; absent is treated as `inherit`. */
      readonly policy?: SubagentToolPolicy;
    }>,
    private readonly options: {
      /**
       * Read-only subagent: every mutating or unclassifiable call is refused; a non-mutating one
       * follows its explicit tool policy (`allow` / `ask` / `deny`) or, for `inherit` / unlisted,
       * the parent's rules, mode and grants.
       */
      readonly readOnly?: boolean;
      /**
       * Sync tool-policy lookup for a declarative-rule call (the run's
       * `AgentHookRunner.toolPolicyFor`), used where the async gate cannot run (`evaluateRules`).
       * Absent means every tool inherits.
       */
      readonly toolPolicy?: (call: PermissionToolCall) => SubagentToolPolicy;
    } = {},
  ) {
    super({ defaultMode: 'deny' });
  }

  /** The profile's explicit tool policy for a declarative-rule call; `inherit` when unlisted. */
  private profilePolicy(call: PermissionToolCall): SubagentToolPolicy {
    return this.options.toolPolicy?.(call) ?? 'inherit';
  }

  /**
   * Shares the parent's thread grants. A read-only child sees them only for non-mutating tool keys
   * (an inherited read uses the parent's grants; a grant never reports a mutation as granted).
   */
  override hasThreadGrant(toolKey: string): boolean {
    if (this.options.readOnly && isMutatingPermissionTool(toolKey)) return false;
    return this.parent.hasThreadGrant(toolKey);
  }

  override listPending(threadId?: string): PendingApprovalRecord[] {
    return this.parent.listPending(threadId).filter((r) => this.ownRequestIds.has(r.requestId));
  }

  override get isReadOnly(): boolean {
    return this.options.readOnly === true || this.parent.isReadOnly;
  }

  /**
   * Write child: the parent's rules, tightened by the profile's explicit tool policy (`deny` wins;
   * `ask` raises anything but a parent `deny` to `ask`; `allow` / `inherit` keep the parent's
   * verdict), so a profile restriction is authoritative on the direct ACP read path too.
   * Read-only child: a mutating call is always `deny` (fail closed); a non-mutating one gets the
   * parent's `deny` or `ask`, else its explicit tool policy (`deny` always wins), or the parent's
   * verdict when the policy is `inherit` / unlisted.
   */
  override evaluateRules(call: PermissionToolCall): PermissionRuleVerdict {
    if (!this.options.readOnly) {
      const parentVerdict = this.parent.evaluateRules(call);
      const policy = this.profilePolicy(call);
      if (policy === 'deny') return { decision: 'deny', rule: null };
      if (policy === 'ask' && parentVerdict.decision !== 'deny') {
        return { decision: 'ask', rule: null };
      }
      return parentVerdict;
    }
    if (isMutatingPermissionTool(call.toolName)) return { decision: 'deny', rule: null };
    const policy = this.profilePolicy(call);
    if (policy === 'deny') return { decision: 'deny', rule: null };
    const verdict = this.parent.evaluateRules(call);
    const strict = verdict.decision === 'deny' || verdict.decision === 'ask';
    return strict || policy === 'inherit' ? verdict : { decision: policy, rule: null };
  }

  override requestApproval(
    input: ApprovalRequestInput,
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const gate = this.gate;
    // A child stop / dispose (`cancelAllPending`) while the async gate runs has no forwarded id to
    // cancel yet; the epoch check refuses the request instead of opening a card afterwards.
    const epoch = this.cancelEpoch;
    const cancelled: ApprovalResolution = {
      decision: 'reject_once',
      optionId: null,
      reason: 'stop',
    };
    if (this.options.readOnly) {
      const call = input.permissionCall;
      // Mutations (and calls we cannot classify) are refused before any gate or parent sees them.
      // The call is stripped so the refusal is the `read_only` ceiling (`policy_deny`), never a rule.
      if (!call || isMutatingPermissionTool(call.toolName)) {
        const { permissionCall: _omit, forceAsk: _force, ...refused } = input;
        return super.requestApproval(refused, callbacks);
      }
      const decide = (decision: {
        readonly allowed: boolean;
        readonly reason?: string;
        readonly requireApproval?: boolean;
        readonly policy?: SubagentToolPolicy;
      }): Promise<ApprovalResolution> | ApprovalResolution => {
        if (!decision.allowed) {
          return {
            decision: 'reject_once',
            optionId: null,
            reason: decision.reason ?? 'blocked_by_hook',
          };
        }
        if (this.cancelEpoch !== epoch) return cancelled;
        const policy = strongestToolPolicy(
          decision.requireApproval ? 'ask' : (decision.policy ?? 'inherit'),
          this.profilePolicy(call),
        );
        if (policy === 'deny') {
          return { decision: 'reject_once', optionId: null, reason: 'tool_policy_deny' };
        }
        if (policy === 'ask') return this.forwardToParent({ ...input, forceAsk: true }, callbacks);
        const verdict = this.parent.evaluateRules(call).decision;
        if (policy === 'allow' && verdict !== 'deny' && verdict !== 'ask') {
          // The role's `allow` answers for the mode; a rule or "Ask every time" goes to the parent below.
          const res: ApprovalResolution = {
            decision: 'allow_once',
            optionId: 'allow_once',
            reason: 'tool_policy_allow',
          };
          callbacks?.onResolved?.(input.requestId ?? `apr-${randomUUID()}`, res);
          return res;
        }
        // Otherwise exactly what the parent would decide for a write child's call.
        return this.forwardToParent(input, callbacks);
      };
      if (!gate) return Promise.resolve(decide({ allowed: true }));
      return gate(input).then(decide, () => ({
        decision: 'reject_once',
        optionId: null,
        reason: 'hook_gate_failed',
      }));
    }
    // Write child: the gate's verdict, tightened by the profile's explicit policy for the
    // declarative-rule call (the same lookup `evaluateRules` uses), so `deny` / `ask` hold even when
    // the gate's tool label maps to a different policy name.
    const decideWrite = (decision: {
      readonly allowed: boolean;
      readonly reason?: string;
      readonly requireApproval?: boolean;
    }): Promise<ApprovalResolution> | ApprovalResolution => {
      if (!decision.allowed) {
        return {
          decision: 'reject_once',
          optionId: null,
          reason: decision.reason ?? 'blocked_by_hook',
        };
      }
      if (this.cancelEpoch !== epoch) return cancelled;
      const policy = input.permissionCall ? this.profilePolicy(input.permissionCall) : 'inherit';
      if (policy === 'deny') {
        return { decision: 'reject_once', optionId: null, reason: 'tool_policy_deny' };
      }
      return this.forwardToParent(
        decision.requireApproval || policy === 'ask' ? { ...input, forceAsk: true } : input,
        callbacks,
      );
    };
    if (!gate) return Promise.resolve(decideWrite({ allowed: true }));
    return gate(input).then(decideWrite, () => ({
      decision: 'reject_once',
      optionId: null,
      reason: 'hook_gate_failed',
    }));
  }

  private forwardToParent(
    input: ApprovalRequestInput,
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const { runId, threadId, turnId } = this.scope;
    const requestId = `apr-sub-${runId}-${randomUUID()}`;
    this.ownRequestIds.add(requestId);
    return this.parent.requestApproval(
      {
        requestId,
        threadId,
        turnId,
        sessionId: `subagent:${runId}`,
        toolCallId: `subagent:${runId}:${input.toolCallId}`,
        toolKey: input.toolKey,
        title: `Subagent: ${input.title}`,
        toolKind: input.toolKind,
        ...(input.permissionCall ? { permissionCall: input.permissionCall } : {}),
        ...(input.forceAsk ? { forceAsk: true } : {}),
        ...(input.reads ? { reads: true } : {}),
      },
      {
        onRequested: (record) => callbacks?.onRequested?.(record),
        onResolved: (id, resolution) => {
          this.ownRequestIds.delete(id);
          callbacks?.onResolved?.(id, resolution);
        },
      },
    );
  }

  override resolveRequest(
    requestId: string,
    decision: ApprovalDecision,
    threadId?: string,
  ): ReturnType<ApprovalPolicyEngine['resolveRequest']> {
    if (!this.ownRequestIds.has(requestId)) return { ok: false, code: 'not_found' };
    return this.parent.resolveRequest(requestId, decision, threadId);
  }

  /**
   * Cancels one of this child's own forwarded requests on the parent engine that holds it (an ACP
   * read / terminal / write gate cancelled by the harness). Ids the child does not own (a
   * sibling's or the parent's) are left alone and answer `false`.
   */
  override cancelRequest(
    requestId: string,
    reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop',
  ): boolean {
    if (!this.ownRequestIds.has(requestId)) return false;
    this.ownRequestIds.delete(requestId);
    return this.parent.cancelRequest(requestId, reason);
  }

  override cancelAllPending(reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop'): number {
    // Requests still inside the async gate are refused when it settles (see `requestApproval`); a
    // later adapter (a fallback candidate) sharing this scope starts under the new epoch.
    this.cancelEpoch += 1;
    let count = 0;
    for (const requestId of [...this.ownRequestIds]) {
      if (this.parent.cancelRequest(requestId, reason)) count += 1;
      this.ownRequestIds.delete(requestId);
    }
    return count;
  }
}
