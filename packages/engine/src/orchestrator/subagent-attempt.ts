import type { AdapterContract, AdapterEvent } from '../adapters/contract';

/**
 * Whether `event` shows the model at work. Once one has arrived the run stays on its model, so
 * nothing is done twice. What a harness says about itself, and the end of its stream, do not count.
 */
export function isSubagentWork(event: AdapterEvent): boolean {
  return event.kind !== 'unknown_update' && event.kind !== 'session_info' && event.kind !== 'done';
}

/**
 * @primitive assertSubagentRan (`packages/engine/src/orchestrator/subagent-attempt.ts`)
 * @invariants
 * - Call it when the stream ended without {@link isSubagentWork}. An ACP adapter ends its stream
 *   normally and reports the failure through `settle()`; this throws it, so the caller can go on to
 *   the role's next backup model.
 * - A stop before the task was sent (the harness wants a sign-in) throws too. A stop after it does
 *   not: that is an answer, such as a refusal, and no other model is asked instead.
 * @consumers `DurableChatService.runSubagentForParent`,
 *   `packages/engine/test/durable-chat-subagents.integration.test.ts`
 */
export async function assertSubagentRan(adapter: AdapterContract): Promise<void> {
  const { outcome } = await adapter.settle();
  if (outcome === 'stopped' && adapter.promptSent === false) {
    throw new Error('The harness stopped before it got the task. It may need you to sign in.');
  }
}
