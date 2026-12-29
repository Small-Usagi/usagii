import {
  type RecallBridgeToolName,
  recallArgumentsSchema,
  searchArtifactArgumentsSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';
import type { SearchArtifactResult } from '../tools/artifact-spiller';
import type { RecallHistoryRegistry, RecallThreadHistoryResult } from '../tools/recall-history';

const RECALL_RESULT_MAX_CHARS = 65_000;

function maskAndBound(raw: string, emptyFallback: string): string {
  const masked = redactSensitiveText(maskSecretsWithPlaceholders(raw).text);
  const bounded =
    masked.length > RECALL_RESULT_MAX_CHARS
      ? `${masked.slice(0, RECALL_RESULT_MAX_CHARS)}\n[truncated]`
      : masked;
  return bounded || emptyFallback;
}

/**
 * @primitive ThreadRecall (`packages/engine/src/context/thread-recall.ts`)
 * @invariants
 * - An agent is offered `recall_thread_history` once its session began without all of the chat: after
 *   a compaction, an agent switch, or in a new session for an older chat. The chat keeps the offer,
 *   so the agent's tool list changes once at most; a new chat never pays for the tool.
 * - `search_artifact` is offered whenever tool-output spilling is enabled or the thread holds spilled
 *   artifacts, so ACP harnesses can always inspect spilled `art_*` outputs JIT.
 * - Read only, and only the chat of the calling turn. Items pruned with `block_recall` and turns a
 *   rewind took back are not found. Secrets are masked as in a replay.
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
    includeArtifactSearch = false,
  ): Promise<readonly RecallBridgeToolName[]> {
    const out: RecallBridgeToolName[] = [];
    if (!this.registry.isRegistered(threadId)) {
      if (await startedLate()) this.registry.markCrossHarnessSwitch(threadId);
    }
    if (this.registry.isRegistered(threadId)) out.push('recall_thread_history');
    if (includeArtifactSearch) out.push('search_artifact');
    return out;
  }

  async call(
    threadId: string,
    args: Readonly<Record<string, unknown>>,
    tool: RecallBridgeToolName = 'recall_thread_history',
  ): Promise<{ readonly ok: boolean; readonly text: string }> {
    if (tool === 'search_artifact') {
      const parsed = searchArtifactArgumentsSchema.safeParse(args);
      if (!parsed.success) {
        return { ok: false, text: 'Pass artifactId (and optional query or startLine/endLine).' };
      }
      const found = await this.worker.contextOp<SearchArtifactResult>('searchArtifact', {
        threadId,
        ...parsed.data,
      });
      return {
        ok: found.ok,
        text: maskAndBound(found.content || found.error || '', 'Artifact not found.'),
      };
    }
    const parsed = recallArgumentsSchema.safeParse(args);
    if (!parsed.success) return { ok: false, text: 'Pass query (words) or eventId (a number).' };
    const found = await this.worker.contextOp<RecallThreadHistoryResult>('recallThreadHistory', {
      threadId,
      ...parsed.data,
    });
    return { ok: true, text: maskAndBound(found.content, 'Nothing found.') };
  }
}
