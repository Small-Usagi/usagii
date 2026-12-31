import { RECALL_BRIDGE_TOOL_NAMES, type RecallBridgeToolName } from '@usagii/shared';
import { SEARCH_ARTIFACT_TOOL_SCHEMA } from '../tools/artifact-spiller';
import { RECALL_THREAD_HISTORY_TOOL_SCHEMA } from '../tools/recall-history';

const NAMES: ReadonlySet<string> = new Set(RECALL_BRIDGE_TOOL_NAMES);

export function isRecallBridgeTool(name: unknown): name is RecallBridgeToolName {
  return typeof name === 'string' && NAMES.has(name);
}

/** `recall_thread_history` and `search_artifact` as the `usagii-subagents` bridge lists them. */
export function buildRecallMcpTools(names: readonly RecallBridgeToolName[]) {
  return names.map((toolName) => {
    const fn =
      toolName === 'search_artifact'
        ? SEARCH_ARTIFACT_TOOL_SCHEMA.function
        : RECALL_THREAD_HISTORY_TOOL_SCHEMA.function;
    const description =
      'description' in fn && typeof fn.description === 'string' ? fn.description : '';
    return { name: fn.name, description, inputSchema: fn.parameters };
  });
}
