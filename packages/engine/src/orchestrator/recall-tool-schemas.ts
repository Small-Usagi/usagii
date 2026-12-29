import { RECALL_BRIDGE_TOOL_NAMES, type RecallBridgeToolName } from '@usagii/shared';
import { RECALL_THREAD_HISTORY_TOOL_SCHEMA } from '../tools/recall-history';

const NAMES: ReadonlySet<string> = new Set(RECALL_BRIDGE_TOOL_NAMES);

export function isRecallBridgeTool(name: unknown): name is RecallBridgeToolName {
  return typeof name === 'string' && NAMES.has(name);
}

/** `recall_thread_history` as the `usagii-subagents` bridge lists it. */
export function buildRecallMcpTools(names: readonly RecallBridgeToolName[]) {
  const { name, description, parameters } = RECALL_THREAD_HISTORY_TOOL_SCHEMA.function;
  return names.map(() => ({ name, description, inputSchema: parameters }));
}
