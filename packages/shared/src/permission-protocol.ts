import { z } from 'zod';
import { approvalDecisionSchema } from './acp-manifest';
import { durableEnvelope, itemId, threadId } from './durable-primitives';
import { permissionLevelSchema } from './model-controls';
import { pendingApprovalItemSchema } from './pending-approval';

/**
 * @primitive Approval and live thread-permission durable frames (`approval.*`, `thread.permission.*`)
 * @invariants
 * - Strict objects; `thread.permission.set` updates an active writable turn's `ApprovalPolicyEngine`
 *   mode without loosening `read_only` turns (`applied: false` when no writable active turn exists).
 *   `thread.permission.result.permission` echoes the engine's effective `PermissionLevel` whenever
 *   an active turn exists (or the requested value when idle).
 * @consumers `turn-protocol.ts`, `DurableChatService`, `approval-commands.ts`,
 *   `src-tauri/src/protocol.rs`, `packages/ui/src/lib/engine-ipc/chat.ts`, `composer-selection.ts`
 */
export const approvalList = durableEnvelope('approval.list', z.strictObject({ threadId }));

export const approvalListResult = durableEnvelope(
  'approval.list.result',
  z.strictObject({
    threadId,
    pending: z.array(pendingApprovalItemSchema).max(64),
    /** An agent can have 128 requests open, and the chat its own questions besides. */
    pendingQuestionIds: z.array(itemId).max(256).optional(),
  }),
);

export const approvalRespond = durableEnvelope(
  'approval.respond',
  z.strictObject({
    threadId,
    requestId: itemId,
    decision: approvalDecisionSchema,
  }),
);

export const approvalResolved = durableEnvelope(
  'approval.resolved',
  z.strictObject({
    threadId,
    requestId: itemId,
    decision: approvalDecisionSchema,
    applied: z.boolean(),
  }),
);

export const threadPermissionSet = durableEnvelope(
  'thread.permission.set',
  z.strictObject({
    threadId,
    permission: permissionLevelSchema,
  }),
);

export const threadPermissionResult = durableEnvelope(
  'thread.permission.result',
  z.strictObject({
    threadId,
    permission: permissionLevelSchema,
    applied: z.boolean(),
  }),
);
