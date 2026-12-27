import { z } from 'zod';
import { resolvedTargetSchema } from './automation-target';
import { automationRuleDraftSchema } from './automations';

/**
 * @primitive Automation proposals (`automationProposalSchema`, `automation_proposal`, `automations.bridge.*`)
 * @invariants
 * - A proposal is what an agent wants to do to one automation. It holds the whole resulting rule, so what the user
 *   approves is what is saved, and does nothing until then.
 * - `before` is the rule the agent saw. When it changed since, the proposal can't be approved any more.
 * - `warnings` are judged on the resulting rule, so switching an old shell rule on warns too.
 * - `automations.bridge.call` carries the turn's bridge token and is webview-forbidden in
 *   `src-tauri/src/protocol.rs`.
 * @consumers `AutomationAgentService`, `mcp-spawn-bridge.ts`, `packages/shared/src/app/automations.ts`
 */
export const AUTOMATION_BRIDGE_TOOL_NAMES = ['automations_list', 'automations_propose'] as const;
export type AutomationBridgeToolName = (typeof AUTOMATION_BRIDGE_TOOL_NAMES)[number];

/** Proposals in one call. */
export const MAX_AUTOMATION_PROPOSALS = 5;

const operationSchema = z.enum(['create', 'update', 'toggle', 'delete']);
export type AutomationOperation = z.infer<typeof operationSchema>;

/** What an agent sends. `rule` may leave out everything that has a default, or that an update keeps. */
export const automationProposalInputSchema = z
  .strictObject({
    operation: operationSchema,
    automationId: z.uuid('Use an id from automations_list.').optional(),
    reason: z.string().trim().min(1).max(500),
    rule: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine(({ operation, automationId, rule }, ctx) => {
    const issue = (path: string, message: string): void => {
      ctx.addIssue({ code: 'custom', path: [path], message });
    };
    if (operation === 'create' && automationId) {
      issue('automationId', 'Leave it out for create.');
    }
    if (operation !== 'create' && !automationId)
      issue('automationId', 'Needed for this operation.');
    if ((operation === 'create' || operation === 'update') && !rule) {
      issue('rule', 'Needed for this operation.');
    }
    if ((operation === 'toggle' || operation === 'delete') && rule) {
      issue('rule', 'Leave it out for this operation.');
    }
  });

export const automationWarningSchema = z.enum(['shell', 'script', 'full_access']);
export type AutomationWarning = z.infer<typeof automationWarningSchema>;

export const automationProposalSchema = z.strictObject({
  id: z.uuid(),
  threadId: z.string().min(1).max(64),
  turnId: z.string().min(1).max(64),
  operation: operationSchema,
  automationId: z.uuid().nullable(),
  reason: z.string().max(600),
  /** The rule after approval; null for a delete. */
  rule: automationRuleDraftSchema.nullable(),
  before: automationRuleDraftSchema.nullable(),
  /** The names in `rule`, or in `before` for a delete. */
  resolved: resolvedTargetSchema,
  nextRuns: z.array(z.int()).max(3),
  warnings: z.array(automationWarningSchema).max(3),
  status: z.enum(['pending', 'approved', 'dismissed']),
  createdAt: z.int().nonnegative(),
  resolvedAt: z.int().nonnegative().nullable(),
});
export type AutomationProposal = z.infer<typeof automationProposalSchema>;

/** Sent for a new proposal and again when it is approved or dismissed. */
export const automationProposalAgentEventSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('automation_proposal'),
  turnId: z.string().min(1).max(64),
  threadId: z.string().min(1).max(64),
  proposal: automationProposalSchema,
});
export type AutomationProposalAgentEvent = z.infer<typeof automationProposalAgentEventSchema>;

const envelope = <const T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.strictObject({
    v: z.literal(1),
    id: z.string().min(1).max(64),
    type: z.literal(type),
    payload,
  });

export const automationBridgeMessageSchema = z.discriminatedUnion('type', [
  envelope(
    'automations.bridge.call',
    z.strictObject({
      token: z.string().regex(/^[0-9a-f]{64}$/),
      tool: z.enum(AUTOMATION_BRIDGE_TOOL_NAMES),
      arguments: z.record(z.string(), z.unknown()),
    }),
  ),
  envelope(
    'automations.bridge.result',
    z.strictObject({ ok: z.boolean(), text: z.string().max(131_072) }),
  ),
]);

export const AUTOMATION_BRIDGE_MESSAGE_TYPES = [
  'automations.bridge.call',
  'automations.bridge.result',
] as const;
