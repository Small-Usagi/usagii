import {
  AUTOMATION_BRIDGE_TOOL_NAMES,
  type AutomationBridgeToolName,
  MAX_AUTOMATION_PROPOSALS,
} from '@usagii/shared';

const NAMES: ReadonlySet<string> = new Set(AUTOMATION_BRIDGE_TOOL_NAMES);

export interface AutomationBridgeRequest {
  readonly tool: AutomationBridgeToolName;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface AutomationBridgeReply {
  readonly ok: boolean;
  readonly text: string;
}

export type AutomationBridgeTransport = (
  request: AutomationBridgeRequest,
) => Promise<AutomationBridgeReply>;

export function isAutomationBridgeTool(name: unknown): name is AutomationBridgeToolName {
  return typeof name === 'string' && NAMES.has(name);
}

const proposal = {
  operation: { type: 'string', enum: ['create', 'update', 'toggle', 'delete'] },
  automationId: { type: 'string' },
  reason: { type: 'string' },
  rule: { type: 'object' },
};

const TOOLS = {
  automations_list: {
    name: 'automations_list',
    description: 'Lists the user’s automations in Usagii: trigger, target, agent and last run.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  automations_propose: {
    name: 'automations_propose',
    description:
      'Suggests to create, update, toggle or delete an automation (work on a schedule, event or hook). The user decides on a card; nothing changes before. See the uraura-automations skill for rules. Several at once: proposals.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...proposal,
        proposals: {
          type: 'array',
          maxItems: MAX_AUTOMATION_PROPOSALS,
          items: { type: 'object', required: ['operation', 'reason'], properties: proposal },
        },
      },
    },
  },
} as const;

/**
 * @primitive buildAutomationMcpTools
 * @invariants The `automations_*` tools as the `usagii-subagents` bridge lists them. They are in every chat's context,
 * so both descriptions together stay under 150 tokens; the skill `uraura-automations` explains the rest.
 * @consumers `createMcpSpawnBridgeHandler`
 */
export function buildAutomationMcpTools(names: readonly AutomationBridgeToolName[]) {
  return names.map((name) => TOOLS[name]);
}
