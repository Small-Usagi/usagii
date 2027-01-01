import { fileRefPath, parseUserTurnEnvelope } from '@usagii/shared';
import type { SessionReadHashTracker, StagedRead } from '../tools/read-hashes';

/** Markers the resolver, the file source and `fitEnvelopeToBytes` leave on cut content. */
const CUT_CONTENT_RE =
  /\n\[… (?:\d+ bytes omitted|truncated|trimmed to fit the prompt limit)\]\s*$/;
const BINARY_PLACEHOLDER = '[binary file omitted]';

/**
 * @primitive dedupeAttachedFiles (`packages/engine/src/composer/attachment-read-dedupe.ts`)
 * @invariants
 * - Rewrites only the prompt text handed to one live agent session. The journaled prompt keeps the
 *   full attachment, so retry, handoff, compaction and `<prior_conversation>` replays stay complete.
 * - Replaces only complete `@file:` contents (`!file:` in older chats) in the envelope at the head of the prompt. Cut and
 *   binary attachments are neither replaced nor recorded; everything else stays byte-identical.
 * - Baselines commit through `commit()`, which the caller runs once the agent finished the prompt.
 * @consumers `DurableChatService` (`AcpAdapter` `preparePrompt`), `packages/engine/test/read-hashes.test.ts`
 */
export function dedupeAttachedFiles(input: {
  readonly tracker: SessionReadHashTracker;
  readonly threadId: string;
  readonly turnId: number;
  readonly worktreeRoot?: string;
  readonly prompt: string;
}): { readonly prompt: string; readonly commit: () => void } {
  const staged: StagedRead[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const ref of parseUserTurnEnvelope(input.prompt).refs) {
    if (ref.content === undefined) continue;
    const path = fileRefPath(ref.ref);
    // `ref.content` is a verbatim slice and refs come in order, so this finds that very entry.
    const at = input.prompt.indexOf(`>\n${ref.content}\n</context>`, cursor);
    if (at < 0) break;
    const start = at + 2;
    const end = start + ref.content.length;
    if (
      ref.kind === 'file' &&
      path !== null &&
      ref.content !== BINARY_PLACEHOLDER &&
      !CUT_CONTENT_RE.test(ref.content)
    ) {
      const read = input.tracker.stageRead({
        threadId: input.threadId,
        filePath: path,
        ...(input.worktreeRoot ? { worktreeRoot: input.worktreeRoot } : {}),
        content: ref.content,
        turnId: input.turnId,
      });
      staged.push(read);
      if (read.mode !== 'full') {
        parts.push(input.prompt.slice(cursor, start), read.text);
        cursor = end;
        continue;
      }
    }
    parts.push(input.prompt.slice(cursor, end));
    cursor = end;
  }
  parts.push(input.prompt.slice(cursor));
  return {
    prompt: parts.join(''),
    commit: () => {
      for (const read of staged) read.commit();
    },
  };
}
