import { randomUUID } from 'node:crypto';
import {
  AUTOMATION_BRIDGE_TOOL_NAMES,
  GENUI_BRIDGE_TOOL_NAMES,
  RECALL_BRIDGE_TOOL_NAMES,
} from '@usagii/shared';
import type { ApprovalPolicyEngine, ApprovalResolution } from '../acp/approvals';
import { SUBAGENT_BRIDGE_SERVER_NAME } from './mcp-spawn-bridge';

const SPAWN_TOOL = 'spawn_subagent';
const TITLE_RE = new RegExp(
  `^(?:mcp__${SUBAGENT_BRIDGE_SERVER_NAME}__|${SUBAGENT_BRIDGE_SERVER_NAME}[_./:]+ ?)([\\w.-]+)$`,
  'i',
);
const ASKS_ITSELF: ReadonlySet<string> = new Set([
  SPAWN_TOOL,
  ...GENUI_BRIDGE_TOOL_NAMES,
  ...AUTOMATION_BRIDGE_TOOL_NAMES,
  ...RECALL_BRIDGE_TOOL_NAMES,
]);

type BridgeRules = Pick<ApprovalPolicyEngine, 'evaluateRules'>;

function ruleFor(rules: BridgeRules, tool: string) {
  return rules.evaluateRules({
    toolName: `mcp__${SUBAGENT_BRIDGE_SERVER_NAME}__${tool}`,
    argument: null,
  });
}

/**
 * @primitive bridgeToolAsksItself
 * @invariants True only when a harness's permission request names a `usagii-subagents` tool that needs no card of
 *   its own: `spawn_subagent` (see {@link approveSubagentSpawn}) and the question tools, whose question is the card,
 *   and the automation tools, which only list rules or put up a card of their own, and the lookup in the agent's own
 *   chat, which only reads.
 *   Side chat and browser tools have no gate behind them, so they keep the harness's request. A rule that denies the
 *   tool, or asks for a question tool by name, is left to the normal approval path.
 * @consumers `DurableChatService.launchTurnExecution`, `packages/engine/test/subagent-spawn-approval.test.ts`
 */
export function bridgeToolAsksItself(title: string, rules: BridgeRules): boolean {
  const tool = TITLE_RE.exec(title.trim())?.[1]?.toLowerCase();
  if (!tool || !ASKS_ITSELF.has(tool)) return false;
  const verdict = ruleFor(rules, tool);
  if (verdict.decision === 'deny') return false;
  return tool === SPAWN_TOOL || verdict.decision !== 'ask' || verdict.rule === null;
}

/**
 * @primitive approveSubagentSpawn
 * @invariants The one approval for starting a subagent an agent asked for; `null` means no approval was needed.
 *   A role that can write always goes through the chat's permission. A read-only role asks only when a rule or
 *   "Ask every time" wants it. A rule that denies `spawn_subagent` refuses both.
 * @consumers `DurableChatService.runSubagentForParent`, `packages/engine/test/subagent-spawn-approval.test.ts`
 */
export async function approveSubagentSpawn(
  parent: {
    readonly threadId: string;
    readonly turnId: string;
    readonly approvals: Pick<ApprovalPolicyEngine, 'evaluateRules' | 'requestApproval'>;
  },
  profile: { readonly id: string; readonly name: string },
  writes: boolean,
): Promise<ApprovalResolution | null> {
  const verdict = ruleFor(parent.approvals, SPAWN_TOOL);
  if (verdict.decision === 'deny') {
    return { decision: 'reject_once', optionId: null, reason: 'rule_deny' };
  }
  const asks = verdict.decision === 'ask';
  if (!writes && !asks) return null;
  return parent.approvals.requestApproval({
    threadId: parent.threadId,
    turnId: parent.turnId,
    sessionId: 'subagent-bridge',
    toolCallId: `subspawn-${randomUUID().slice(0, 12)}`,
    toolKey: `subagent.spawn:${profile.id}`,
    title: `${writes ? 'Spawn write subagent' : 'Spawn subagent'}: ${profile.name}`,
    toolKind: 'subagent',
    ...(asks ? { forceAsk: true } : {}),
    ...(writes ? {} : { reads: true }),
  });
}
