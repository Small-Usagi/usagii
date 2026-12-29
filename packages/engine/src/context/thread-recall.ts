import {
  RECALL_BRIDGE_TOOL_NAMES,
  type RecallBridgeToolName,
  recallArgumentsSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';
import type { RecallHistoryRegistry, RecallThreadHistoryResult } from '../tools/recall-history';

const RECALL_RESULT_MAX_CHARS = 65_000;

/**
 * @primitive ThreadRecall (`packages/engine/src/context/thread-recall.ts`)
 * @invariants
 * - An agent is offered `recall_thread_history` once its session began without all of the chat: after
 *   a compaction, an agent switch, or in a new session for an older chat. The chat keeps the offer,
 *   so the agent's tool list changes once at most; a new chat never pays for the tool.
 * - Read only, and only the chat of the calling turn. Items pruned with `block_recall` and turns a
 *   rewind took back are not found. Secrets are masked as in a replay, because this agent may not be
 *   the one that saw them.
 * @consumers `DurableChatService`, `packages/engine/test/thread-recall.test.ts`
 */
export class ThreadRecall {
  constructor(
    private readonly worker: Pick<SqliteWorkerClient, 'contextOp'>,
    private readonly registry: Pick<
      RecallHistoryRegistry,
      'isRegistered' | 'markCrossHarnessSwitch'
    >,
  ) {}

  /** The lookup tools of a turn; `startedLate`: its session begins with earlier turns behind it. */
  async tools(
    threadId: string,
    startedLate: () => Promise<boolean>,
  ): Promise<readonly RecallBridgeToolName[]> {
    if (!this.registry.isRegistered(threadId)) {
      if (!(await startedLate())) return [];
      this.registry.markCrossHarnessSwitch(threadId);
    }
    return RECALL_BRIDGE_TOOL_NAMES;
  }

  async call(
    threadId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly text: string }> {
    const parsed = recallArgumentsSchema.safeParse(args);
    if (!parsed.success) return { ok: false, text: 'Pass query (words) or eventId (a number).' };
    const found = await this.worker.contextOp<RecallThreadHistoryResult>('recallThreadHistory', {
      threadId,
      ...parsed.data,
    });
    const masked = redactSensitiveText(maskSecretsWithPlaceholders(found.content).text);
    const bounded =
      masked.length > RECALL_RESULT_MAX_CHARS
        ? `${masked.slice(0, RECALL_RESULT_MAX_CHARS)}\n[truncated]`
        : masked;
    return { ok: true, text: bounded || 'Nothing found.' };
  }
}
