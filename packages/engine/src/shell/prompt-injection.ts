import {
  type InlineShellRun,
  parseUserTurnEnvelope,
  serializeUserTerminalRuns,
  type UserTerminalRunEnvelopeInput,
} from '@usagii/shared';

/** The part of `InlineShellRunner` that `DurableChatService.thread.send` needs. */
export interface InlineShellPromptSource {
  getPendingPromptRuns(threadId: string): readonly InlineShellRun[];
  markRunsAttached(threadId: string, runIds: readonly string[], turnId: string): void;
}

function toEnvelopeInput(run: InlineShellRun): UserTerminalRunEnvelopeInput {
  return {
    command: run.command,
    cwd: run.cwd,
    exitCode: run.exitCode,
    output: run.output,
    ...(run.llmExcerpt !== undefined ? { llmExcerpt: run.llmExcerpt } : {}),
    ...(run.spilledArtifactId ? { spilledArtifactId: run.spilledArtifactId } : {}),
  };
}

/**
 * Puts `runs` as `<user_terminal_run>` blocks at the head of the user turn envelope. A prompt that
 * already carries an envelope keeps it: the run blocks join it with one newline (envelope blocks
 * are contiguous); a plain prompt gets the blank line that ends the envelope. No runs: unchanged.
 */
export function prependTerminalRunsToPrompt(
  prompt: string,
  runs: readonly InlineShellRun[],
): string {
  if (runs.length === 0) return prompt;
  const blocks = serializeUserTerminalRuns(runs.map(toEnvelopeInput));
  const parsed = parseUserTurnEnvelope(prompt);
  const hasEnvelope = parsed.prompt !== prompt;
  return hasEnvelope ? `${blocks}\n${prompt.trimStart()}` : `${blocks}\n\n${prompt}`;
}
