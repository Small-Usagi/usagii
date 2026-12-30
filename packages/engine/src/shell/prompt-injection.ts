import {
  type InlineShellRun,
  parseUserTurnEnvelope,
  serializeUserTerminalRuns,
  USER_TURN_PROMPT_MAX_BYTES,
  type UserTerminalRunEnvelopeInput,
} from '@usagii/shared';

/** The part of `InlineShellRunner` that `DurableChatService.thread.send` needs. */
export interface InlineShellPromptSource {
  getPendingPromptRuns(threadId: string): readonly InlineShellRun[];
  markRunsAttached(threadId: string, runIds: readonly string[], turnId: string): void;
  getRun?(runId: string): { readonly attachedToTurnId: string | null } | null;
  getArtifactStore?(): {
    get(
      artifactId: string,
    ): { readonly threadId: string; readonly runId: string; readonly content: string } | null;
    searchArtifact(
      artifactId: string,
      query: string,
      limit?: number,
    ): ReadonlyArray<{ readonly lineNo: number; readonly text: string }>;
  };
}

/** Maximum persisted user-turn prompt size in UTF-8 bytes (matches `turn-store.ts`). */
export const MAX_TURN_PROMPT_BYTES = USER_TURN_PROMPT_MAX_BYTES;

const BUDGET_TRUNCATION_SUFFIX = '\n[... truncated to fit turn prompt budget ...]';

function truncateUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8');
  let end = Math.min(maxBytes, buf.length);
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString('utf8');
}

function toEnvelopeInput(run: InlineShellRun, maxBodyBytes?: number): UserTerminalRunEnvelopeInput {
  const rawBody = run.llmExcerpt !== undefined ? run.llmExcerpt : run.output;
  if (maxBodyBytes === undefined) {
    return {
      command: run.command,
      cwd: run.cwd,
      exitCode: run.exitCode,
      output: run.output,
      ...(run.llmExcerpt !== undefined ? { llmExcerpt: run.llmExcerpt } : {}),
      ...(run.spilledArtifactId ? { spilledArtifactId: run.spilledArtifactId } : {}),
    };
  }
  const suffixBytes = Buffer.byteLength(BUDGET_TRUNCATION_SUFFIX, 'utf8');
  let trimmedBody = rawBody;
  if (Buffer.byteLength(rawBody, 'utf8') > maxBodyBytes) {
    if (maxBodyBytes > suffixBytes) {
      trimmedBody = `${truncateUtf8ToBytes(rawBody, maxBodyBytes - suffixBytes)}${BUDGET_TRUNCATION_SUFFIX}`;
    } else {
      trimmedBody = truncateUtf8ToBytes(rawBody, maxBodyBytes);
    }
  }
  return {
    command: run.command,
    cwd: run.cwd,
    exitCode: run.exitCode,
    output: trimmedBody,
    ...(run.spilledArtifactId ? { spilledArtifactId: run.spilledArtifactId } : {}),
  };
}

/**
 * @primitive prependTerminalRunsToPrompt
 * @invariants
 * - Prepends `<user_terminal_run>` blocks at the head of the user turn envelope (joining an
 *   existing envelope with one newline, or a plain prompt with a blank line).
 * - Fits serialized blocks within `maxTotalBytes` (default `MAX_TURN_PROMPT_BYTES` UTF-8 bytes, matching
 *   `turn-store.ts`), truncating per-run output/excerpts proportionally and dropping oldest runs
 *   if even their headers exceed the remaining budget, so attached runs never push a valid user
 *   prompt past the persistence limit.
 * - Preserves `spilledArtifactId` attributes even when body text is trimmed to fit the budget.
 * @consumers `DurableChatService` (`packages/engine/src/turns/durable-chat.ts`),
 *   `packages/engine/test/inline-shell-prompt-injection.test.ts`
 */
export function prependTerminalRunsToPrompt(
  prompt: string,
  runs: readonly InlineShellRun[],
  maxTotalBytes: number = MAX_TURN_PROMPT_BYTES,
): string {
  if (runs.length === 0) return prompt;
  const parsed = parseUserTurnEnvelope(prompt);
  const hasEnvelope = parsed.prompt !== prompt;
  const tail = hasEnvelope ? prompt.trimStart() : prompt;
  const separator = hasEnvelope ? '\n' : '\n\n';
  const remainingBudget =
    maxTotalBytes - Buffer.byteLength(tail, 'utf8') - Buffer.byteLength(separator, 'utf8');
  if (remainingBudget <= 0) return prompt;

  const fullBlocks = serializeUserTerminalRuns(runs.map((run) => toEnvelopeInput(run)));
  if (Buffer.byteLength(fullBlocks, 'utf8') <= remainingBudget) {
    return `${fullBlocks}${separator}${tail}`;
  }

  // Keep the most recent runs whose minimal (empty-body) envelopes fit in the remaining budget,
  // then distribute the leftover byte budget evenly across their bodies.
  const kept: Array<{ readonly run: InlineShellRun; readonly overhead: number }> = [];
  let usedOverhead = 0;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i];
    if (!run) continue;
    const emptyBlock = serializeUserTerminalRuns([toEnvelopeInput(run, 0)]);
    const joinBytes = kept.length > 0 ? 1 : 0;
    const needed = Buffer.byteLength(emptyBlock, 'utf8') + joinBytes;
    if (usedOverhead + needed > remainingBudget) continue;
    usedOverhead += needed;
    kept.unshift({ run, overhead: needed });
  }
  if (kept.length === 0) return prompt;

  const bodyBudgetTotal = Math.max(0, remainingBudget - usedOverhead);
  const perRunBodyBudget = Math.floor(bodyBudgetTotal / kept.length);
  const fittedInputs = kept.map(({ run }) => toEnvelopeInput(run, perRunBodyBudget));
  let blocks = serializeUserTerminalRuns(fittedInputs);
  // Closing-tag escaping can slightly expand the body; shrink conservatively if still over.
  if (Buffer.byteLength(blocks, 'utf8') > remainingBudget) {
    const excess = Buffer.byteLength(blocks, 'utf8') - remainingBudget;
    const tighter = Math.max(0, perRunBodyBudget - Math.ceil(excess / kept.length) - 16);
    blocks = serializeUserTerminalRuns(kept.map(({ run }) => toEnvelopeInput(run, tighter)));
  }
  if (Buffer.byteLength(blocks, 'utf8') > remainingBudget) {
    blocks = serializeUserTerminalRuns(kept.map(({ run }) => toEnvelopeInput(run, 0)));
  }
  if (Buffer.byteLength(blocks, 'utf8') > remainingBudget) return prompt;
  return `${blocks}${separator}${tail}`;
}
