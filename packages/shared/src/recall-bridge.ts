import { z } from 'zod';

/**
 * @primitive recall bridge (`recall-bridge.ts`)
 * @invariants
 * - `recall_thread_history` looks up earlier parts of the caller's own chat. The call carries the
 *   turn's bridge token, never a thread id, and is webview-forbidden in `src-tauri/src/protocol.rs`.
 * @consumers `text-tool-bridge.ts`, `ThreadRecall`, `contextMessageSchema`
 */
export const RECALL_BRIDGE_TOOL_NAMES = ['recall_thread_history', 'search_artifact'] as const;
export type RecallBridgeToolName = (typeof RECALL_BRIDGE_TOOL_NAMES)[number];

/**
 * What an agent sends: words to look for, the number a stub or an earlier result names (with the
 * `offset` to go on from), or nothing for the newest.
 */
export const recallArgumentsSchema = z.strictObject({
  query: z.string().max(1_024).optional(),
  eventId: z.int().positive().optional(),
  offset: z.int().nonnegative().optional(),
});

/** What an agent sends when searching a spilled tool output artifact. */
export const searchArtifactArgumentsSchema = z.strictObject({
  artifactId: z.string().min(1).max(128),
  query: z.string().trim().min(1).max(1_024),
  maxTokens: z.int().positive().max(800).optional(),
});

export const RECALL_BRIDGE_MESSAGES = {
  'context.recall.call': z.strictObject({
    token: z.string().regex(/^[0-9a-f]{64}$/),
    tool: z.enum(RECALL_BRIDGE_TOOL_NAMES),
    arguments: z.record(z.string(), z.unknown()),
  }),
  'context.recall.result': z.strictObject({ ok: z.boolean(), text: z.string().max(65_536) }),
} as const;
