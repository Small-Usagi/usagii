import type { DiskBlobStore } from '../blobs/disk-store';
import type { ShellArtifactSearchPort } from '../context/thread-recall';
import type { InlineShellPromptSource } from '../shell/prompt-injection';

/**
 * @primitive tool-output-fields
 * @invariants
 * - Inline tool outputs stay at or below `TOOL_OUTPUT_INLINE_MAX_BYTES` (16 KiB) when blob storage succeeds;
 *   blob IO errors fall back to inline persistence so turns never fail.
 * - `createShellArtifactSearchPort` enforces strict per-thread ownership and bounds returned text to `maxTokens`.
 * @consumers `DurableChatService`, `ThreadRecall`
 */

/**
 * Full tool outputs up to this UTF-8 size are persisted inline on the `tool.update` payload;
 * larger ones go to the text-blob store and the payload carries only an `outputRef`
 * (`{ digest, byteLength }`, fetched on demand via `blob.get` with `kind: 'text'`). Either way
 * the output is display-only: token estimation strips `output`/`outputRef` and handoff replay
 * keeps using `summary`.
 */
export const TOOL_OUTPUT_INLINE_MAX_BYTES = 16 * 1024;

export function toolOutputFields(
  blobStore: DiskBlobStore,
  output: string,
): { readonly output?: string; readonly outputRef?: { digest: string; byteLength: number } } {
  const byteLength = Buffer.byteLength(output, 'utf8');
  if (byteLength <= TOOL_OUTPUT_INLINE_MAX_BYTES) return { output };
  try {
    if (typeof blobStore.putText === 'function') {
      const ref = blobStore.putText(output);
      return { outputRef: { digest: ref.digest, byteLength: ref.byteLength } };
    }
  } catch {
    // Blob IO must never fail turn persistence: fall through to the capped inline output.
  }
  return { output };
}

/**
 * Adapts the optional `InlineShellPromptSource` artifact store to `ShellArtifactSearchPort`,
 * enforcing strict per-thread ownership, `block_recall`/rewind checks on attached turns, and
 * bounding matched output to `maxTokens`.
 */
export function createShellArtifactSearchPort(
  getSource: () => InlineShellPromptSource | undefined,
  isTurnRecallBlocked?: (threadId: string, turnId: string | null) => Promise<boolean>,
): ShellArtifactSearchPort {
  return {
    async search({ threadId, artifactId, query, maxTokens }) {
      const source = getSource();
      const store = source?.getArtifactStore?.();
      if (!store) return null;
      const artifact = store.get(artifactId);
      if (!artifact || artifact.threadId !== threadId) return null;
      if (isTurnRecallBlocked) {
        const run = source?.getRun?.(artifact.runId);
        // Unattached pending runs (`run && run.attachedToTurnId === null`) belong to no turn yet.
        // Attached runs check their turn; if run metadata is unavailable, fail closed (`null`).
        const turnToCheck = run ? run.attachedToTurnId : null;
        if (turnToCheck !== null || !run) {
          if (await isTurnRecallBlocked(threadId, turnToCheck)) return null;
        }
      }
      const hits = store.searchArtifact(artifactId, query, 20);
      if (hits.length === 0) return { ok: true, content: 'No matching lines found.' };
      const maxChars = Math.max(200, (maxTokens ?? 800) * 4);
      const lines = hits.map((hit) => `${hit.lineNo}: ${hit.text}`);
      let body = lines.join('\n');
      if (body.length > maxChars) body = `${body.slice(0, maxChars)}\n[truncated]`;
      return { ok: true, content: body };
    },
  };
}
