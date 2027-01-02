import {
  type ApprovalDecision,
  type Message,
  type PendingApprovalItem,
  type PermissionLevel,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import type { ApprovalMode, ApprovalPolicyEngine } from '../acp/approvals';
import { toPendingApprovalItem } from '../acp/approvals';
import { questionGateIds } from './thread-status';

/** Map an `ApprovalMode` back to its exact wire `PermissionLevel`. */
export function permissionLevelForApprovalMode(mode: ApprovalMode): PermissionLevel {
  if (mode === 'allow') return 'full';
  if (mode === 'deny') return 'read_only';
  return mode;
}

/**
 * @primitive Engine approval and live thread-permission command handlers (`approval-commands.ts`)
 * @invariants
 * - Extracted from `DurableChatService` to keep `durable-chat.ts` under its file-size ratchet.
 * - `handleSetThreadPermission` mutates only the active turn's `ApprovalPolicyEngine` (never
 *   map-keyed `dispatchApprovals` engines, and never loosening a `read_only` turn), echoes the
 *   engine's effective `PermissionLevel` when an active turn exists, and syncs live parent
 *   `subagentBridgeSessions` sharing that engine so subsequently spawned subagents inherit it.
 * @consumers `DurableChatService`
 */
export interface ApprovalBridgeSessionRef {
  readonly threadId: string;
  readonly approvals: ApprovalPolicyEngine;
  permission: PermissionLevel | null;
}

export interface ApprovalCommandHost {
  readonly activeApprovals: (threadId: string) => ApprovalPolicyEngine | undefined;
  readonly dispatchApprovals: (threadId: string) => readonly ApprovalPolicyEngine[];
  readonly bridgeSessions?: () => Iterable<ApprovalBridgeSessionRef>;
  readonly pendingQuestions: (threadId: string) => Parameters<typeof questionGateIds>[0];
  readonly resolveApprovalMode: (permission: PermissionLevel) => ApprovalMode;
  readonly persistThreadGrant: (threadId: string, toolKey: string) => Promise<void>;
}

export function handleApprovalList(
  host: ApprovalCommandHost,
  msgId: string,
  threadId: string,
): Extract<Message, { type: 'approval.list.result' }> {
  const active = host.activeApprovals(threadId);
  const dispatchPending = host
    .dispatchApprovals(threadId)
    .flatMap((engine) => engine.listPending(threadId));
  const pending: PendingApprovalItem[] = [
    ...(active?.listPending(threadId) ?? []),
    ...dispatchPending,
  ].map(toPendingApprovalItem);
  return {
    v: PROTOCOL_VERSION,
    id: msgId,
    type: 'approval.list.result',
    payload: {
      threadId,
      pending,
      pendingQuestionIds: questionGateIds(host.pendingQuestions(threadId)),
    },
  };
}

export async function handleApprovalRespond(
  host: ApprovalCommandHost,
  msgId: string,
  payload: {
    readonly threadId: string;
    readonly requestId: string;
    readonly decision: ApprovalDecision;
  },
): Promise<Extract<Message, { type: 'approval.resolved' }>> {
  const { threadId, requestId, decision } = payload;
  const dispatchEngine = host
    .dispatchApprovals(threadId)
    .find((engine) => engine.listPending(threadId).some((item) => item.requestId === requestId));
  const owner = dispatchEngine ?? host.activeApprovals(threadId);
  if (!owner) {
    return {
      v: PROTOCOL_VERSION,
      id: msgId,
      type: 'approval.resolved',
      payload: { threadId, requestId, decision, applied: false },
    };
  }
  const res = owner.resolveRequest(requestId, decision, threadId);
  if (!res.ok) {
    return {
      v: PROTOCOL_VERSION,
      id: msgId,
      type: 'approval.resolved',
      payload: { threadId, requestId, decision, applied: false },
    };
  }
  if (decision === 'allow_tool_in_thread') {
    await host.persistThreadGrant(threadId, res.record.toolKey);
  }
  return {
    v: PROTOCOL_VERSION,
    id: msgId,
    type: 'approval.resolved',
    payload: { threadId, requestId, decision, applied: true },
  };
}

export function handleSetThreadPermission(
  host: ApprovalCommandHost,
  msgId: string,
  payload: { readonly threadId: string; readonly permission: PermissionLevel },
): Extract<Message, { type: 'thread.permission.result' }> {
  const { threadId, permission } = payload;
  const approvals = host.activeApprovals(threadId);
  if (!approvals) {
    return {
      v: PROTOCOL_VERSION,
      id: msgId,
      type: 'thread.permission.result',
      payload: { threadId, permission, applied: false },
    };
  }
  const { applied } = approvals.setDefaultMode(host.resolveApprovalMode(permission));
  const effective = permissionLevelForApprovalMode(approvals.currentMode);
  if (applied && host.bridgeSessions) {
    for (const bridge of host.bridgeSessions()) {
      if (bridge.threadId === threadId && bridge.approvals === approvals) {
        bridge.permission = effective;
      }
    }
  }
  return {
    v: PROTOCOL_VERSION,
    id: msgId,
    type: 'thread.permission.result',
    payload: { threadId, permission: effective, applied },
  };
}
