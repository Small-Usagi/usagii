import {
  type RecallBridgeToolName,
  recallArgumentsSchema,
  searchArtifactArgumentsSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';
import { SEARCH_ARTIFACT_MAX_TOKENS, type SearchArtifactResult } from '../tools/artifact-spiller';
import {
  RECALL_THREAD_HISTORY_MAX_TOKENS,
  type RecallEvent,
  type RecallHistoryRegistry,
  type RecallOutputRef,
  type RecallThreadHistoryResult,
} from '../tools/recall-history';
import { maskRecallText, recallPage } from '../tools/recall-page';
import { TokenCounter } from './tokenizer';

const RECALL_RESULT_MAX_CHARS = 65_000;
const OUTPUT_REF_EXCERPT_CHARS = 4_000;

function maskAndBound(raw: string, emptyFallback: string): string {
  const masked = maskRecallText(raw);
  const bounded =
    masked.length > RECALL_RESULT_MAX_CHARS
      ? `${masked.slice(0, RECALL_RESULT_MAX_CHARS)}\n[truncated]`
      : masked;
  return bounded || emptyFallback;
}

function boundToTokens(text: string, maxTokens: number, counter: TokenCounter): string {
  if (counter.countTokens(text) <= maxTokens) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}\n[truncated]`;
    if (counter.countTokens(candidate) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo).trimEnd()}\n[truncated]` : '';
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
 *   rewind took back are not found. Only structured `outputRefs` emitted by authorized events are
 *   expanded (never bare markers in text); full blobs are masked before excerpt slicing, and final
 *   recalled text stays within `RECALL_THREAD_HISTORY_MAX_TOKENS` (800 tokens).
 * - With an `eventId` a call returns one page of that whole message, reply or tool output, and says
 *   which `offset` goes on (`recallPage`), so nothing of it is out of reach.
 * @consumers `DurableChatService`, `packages/engine/test/thread-recall.test.ts`
 */
export interface ShellArtifactSearchPort {
  search(input: {
    readonly threadId: string;
    readonly artifactId: string;
    readonly query: string;
    readonly maxTokens?: number;
  }):
    | Promise<{ readonly ok: boolean; readonly content: string } | null>
    | { readonly ok: boolean; readonly content: string }
    | null;
}

function appendAuthorizedOutputRefs(
  content: string,
  outputRefs: readonly RecallOutputRef[] | undefined,
  readTextBlob: ((digest: string) => string | null) | undefined,
): string {
  if (!readTextBlob || !outputRefs || outputRefs.length === 0) return content;
  const excerpts: string[] = [];
  for (const ref of outputRefs.slice(0, 2)) {
    try {
      const raw = readTextBlob(ref.digest);
      if (!raw) continue;
      // Mask the full blob before slicing so secrets crossing the 4,000-char boundary never leak.
      const masked = maskRecallText(raw);
      const bounded =
        masked.length > OUTPUT_REF_EXCERPT_CHARS
          ? `${masked.slice(0, OUTPUT_REF_EXCERPT_CHARS)}\n[truncated]`
          : masked;
      excerpts.push(`[event_id=${ref.eventId} output]\n${bounded}`);
    } catch {
      // Skip unreadable blobs without failing the recall call.
    }
  }
  return excerpts.length > 0 ? [content, ...excerpts].filter(Boolean).join('\n') : content;
}

export class ThreadRecall {
  private readonly tokenCounter = new TokenCounter();

  constructor(
    private readonly worker: Pick<SqliteWorkerClient, 'contextOp'>,
    private readonly registry: Pick<
      RecallHistoryRegistry,
      'isRegistered' | 'markCrossHarnessSwitch'
    >,
    private readonly options?: {
      readonly shellArtifacts?: ShellArtifactSearchPort;
      readonly readTextBlob?: (digest: string) => string | null;
    },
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
        return { ok: false, text: 'Pass artifactId and query (and optional maxTokens).' };
      }
      if (parsed.data.artifactId.startsWith('shell_art_')) {
        const shellHit = await this.options?.shellArtifacts?.search({
          threadId,
          ...parsed.data,
        });
        if (!shellHit) return { ok: false, text: 'Artifact not found.' };
        const masked = maskAndBound(shellHit.content, 'Artifact not found.');
        const tokenLimit = Math.min(
          SEARCH_ARTIFACT_MAX_TOKENS,
          Math.max(32, Math.floor(parsed.data.maxTokens ?? SEARCH_ARTIFACT_MAX_TOKENS)),
        );
        return {
          ok: shellHit.ok,
          text:
            masked === 'Artifact not found.'
              ? masked
              : boundToTokens(masked, tokenLimit, this.tokenCounter) || 'Artifact not found.',
        };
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
    if (!parsed.success || (parsed.data.offset !== undefined && !parsed.data.eventId)) {
      return { ok: false, text: 'Pass query (words), or eventId (a number) and maybe offset.' };
    }
    const { query, eventId, offset = 0 } = parsed.data;
    if (eventId) return { ok: true, text: await this.readPage(threadId, eventId, offset) };
    const found = await this.worker.contextOp<RecallThreadHistoryResult>('recallThreadHistory', {
      threadId,
      ...(query === undefined ? {} : { query }),
    });
    const expanded = appendAuthorizedOutputRefs(
      found.content,
      found.outputRefs,
      this.options?.readTextBlob,
    );
    const masked = maskAndBound(expanded, 'Nothing found.');
    const bounded =
      masked === 'Nothing found.'
        ? masked
        : boundToTokens(masked, RECALL_THREAD_HISTORY_MAX_TOKENS, this.tokenCounter) ||
          'Nothing found.';
    return { ok: true, text: bounded };
  }

  private async readPage(threadId: string, eventId: number, offset: number): Promise<string> {
    const event = await this.worker.contextOp<RecallEvent | null>('readRecallEvent', {
      threadId,
      eventId,
    });
    if (!event) return 'Nothing found.';
    let text = maskRecallText(event.text);
    if (event.outputRef) {
      try {
        const output = this.options?.readTextBlob?.(event.outputRef.digest);
        if (output) text += `\n${maskRecallText(output)}`;
      } catch {
        // The stored output can't be read: what the journal holds is still an answer.
      }
    }
    const maxTokens = RECALL_THREAD_HISTORY_MAX_TOKENS;
    const { header } = event;
    return recallPage({ eventId, header, text, offset, maxTokens, counter: this.tokenCounter });
  }
}
