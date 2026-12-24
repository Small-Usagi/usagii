import { z } from 'zod';

/**
 * @primitive InlineShellProtocol
 * @invariants
 * - Pure shared Zod module with zero engine/UI imports.
 * - Strict objects everywhere: rejects unknown keys and bounds output payloads to the safe UI
 *   memory ceiling (`INLINE_SHELL_MAX_UI_OUTPUT_BYTES = 256 KB`).
 * - Never carries raw secrets: all output strings serialized over IPC or into `<user_terminal_run>`
 *   envelopes must already be passed through `maskSecretsWithPlaceholders`.
 * - Wire frames (`shell:runInline`, `shell:abortInline`, `shell:setIncludeInPrompt` and their
 *   `.result` replies) are `z.strictObject` envelopes included in `MESSAGE_TYPES` and mirrored
 *   in `fixtures/protocol-v1.json` and `src-tauri/src/protocol.rs`.
 * @consumers `InlineShellRunner`, `HandoffCompiler`, `DurableChatService`, `EnginePipeServer`,
 *   `InlineShellCard`, `ComposerBar`, `packages/engine/test/inline-shell.test.ts`,
 *   `packages/ui/test/inline-shell.test.tsx`
 */

const PROTOCOL_VERSION = 1 as const;
const AGENT_EVENT_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);
const nonEmptyId = z.string().min(1).max(128);

/** Safe UI memory ceiling for inline shell output kept on a card (256 KB). */
/** Longest user message in UTF-8 bytes, attached context included (mirrored in `src-tauri/src/protocol.rs`). */
export const USER_TURN_PROMPT_MAX_BYTES = 131_072;
export const INLINE_SHELL_MAX_UI_OUTPUT_BYTES = 256 * 1024;

/** Token threshold above which final output spills into ephemeral FTS5 artifact storage. */
export const INLINE_SHELL_SPILL_TOKEN_THRESHOLD = 2_500;

export const INLINE_SHELL_STATUSES = [
  'pending_approval',
  'running',
  'completed',
  'failed',
  'aborted',
  'denied',
] as const;

export const InlineShellStatusSchema = z.enum(INLINE_SHELL_STATUSES);
export type InlineShellStatus = z.infer<typeof InlineShellStatusSchema>;

export const INLINE_SHELL_TARGETS = ['wsl2', 'powershell', 'bash', 'cmd', 'sh'] as const;

export const InlineShellTargetSchema = z.enum(INLINE_SHELL_TARGETS);
export type InlineShellTarget = z.infer<typeof InlineShellTargetSchema>;

export const InlineShellRunSchema = z.strictObject({
  runId: nonEmptyId,
  threadId: nonEmptyId,
  command: z.string().min(1).max(4096),
  cwd: z.string().min(1).max(4096),
  shellTarget: InlineShellTargetSchema.default('bash'),
  status: InlineShellStatusSchema,
  exitCode: z.int().nullable(),
  output: z.string().max(INLINE_SHELL_MAX_UI_OUTPUT_BYTES),
  outputTruncated: z.boolean().default(false),
  spilledArtifactId: nonEmptyId.nullable().default(null),
  llmExcerpt: z.string().max(65_536).optional(),
  tokenCount: z.int().nonnegative().default(0),
  maskedSecretCount: z.int().nonnegative().default(0),
  includeInNextPrompt: z.boolean().default(true),
  attachedToTurnId: nonEmptyId.nullable().default(null),
  durationMs: z.int().nonnegative().default(0),
  startedAt: z.int().nonnegative(),
  completedAt: z.int().nonnegative().nullable().default(null),
  ruleDecision: z.enum(['allow', 'ask', 'deny']).optional(),
  ruleMatcher: z.string().max(256).optional(),
  errorMessage: z.string().max(1024).optional(),
});
export type InlineShellRun = z.infer<typeof InlineShellRunSchema>;

export const InlineShellStartedAgentEventSchema = z.strictObject({
  v: z.literal(AGENT_EVENT_VERSION),
  kind: z.literal('inline_shell_started'),
  threadId: nonEmptyId,
  runId: nonEmptyId,
  command: z.string().min(1).max(4096),
  cwd: z.string().min(1).max(4096),
  shellTarget: InlineShellTargetSchema,
  startedAt: z.int().nonnegative(),
  includeInNextPrompt: z.boolean().default(true),
});
export type InlineShellStartedAgentEvent = z.infer<typeof InlineShellStartedAgentEventSchema>;

export const InlineShellChunkAgentEventSchema = z.strictObject({
  v: z.literal(AGENT_EVENT_VERSION),
  kind: z.literal('inline_shell_chunk'),
  threadId: nonEmptyId,
  runId: nonEmptyId,
  seq: z.int().nonnegative(),
  stream: z.enum(['stdout', 'stderr']).default('stdout'),
  chunk: z.string().max(16_384),
});
export type InlineShellChunkAgentEvent = z.infer<typeof InlineShellChunkAgentEventSchema>;

export const InlineShellCompletedAgentEventSchema = z.strictObject({
  v: z.literal(AGENT_EVENT_VERSION),
  kind: z.literal('inline_shell_completed'),
  threadId: nonEmptyId,
  runId: nonEmptyId,
  status: InlineShellStatusSchema,
  exitCode: z.int().nullable(),
  durationMs: z.int().nonnegative(),
  tokenCount: z.int().nonnegative(),
  maskedSecretCount: z.int().nonnegative(),
  outputTruncated: z.boolean(),
  spilledArtifactId: nonEmptyId.nullable(),
  includeInNextPrompt: z.boolean(),
  completedAt: z.int().nonnegative(),
  output: z.string().max(INLINE_SHELL_MAX_UI_OUTPUT_BYTES).optional(),
  errorMessage: z.string().max(1024).optional(),
});
export type InlineShellCompletedAgentEvent = z.infer<typeof InlineShellCompletedAgentEventSchema>;

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

export const shellMessageSchema = z.discriminatedUnion('type', [
  envelope(
    'shell:runInline',
    z.strictObject({
      threadId: nonEmptyId,
      command: z.string().min(1).max(4096),
      cwd: z.string().min(1).max(4096).optional(),
      runId: nonEmptyId.optional(),
      approved: z.boolean().optional(),
    }),
  ),
  envelope(
    'shell:runInline.result',
    z.strictObject({
      run: InlineShellRunSchema,
    }),
  ),
  envelope(
    'shell:abortInline',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
    }),
  ),
  envelope(
    'shell:abortInline.result',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      aborted: z.boolean(),
    }),
  ),
  envelope(
    'shell:setIncludeInPrompt',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      includeInNextPrompt: z.boolean(),
    }),
  ),
  envelope(
    'shell:setIncludeInPrompt.result',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      includeInNextPrompt: z.boolean(),
    }),
  ),
  // Unsolicited engine push carrying one live inline shell agent event to every connection.
  envelope(
    'shell:event',
    z.strictObject({
      event: z.discriminatedUnion('kind', [
        InlineShellStartedAgentEventSchema,
        InlineShellChunkAgentEventSchema,
        InlineShellCompletedAgentEventSchema,
      ]),
    }),
  ),
]);

export type ShellMessage = z.infer<typeof shellMessageSchema>;
export type ShellMessageType = ShellMessage['type'];

export const SHELL_MESSAGE_TYPES: readonly ShellMessageType[] = [
  'shell:runInline',
  'shell:runInline.result',
  'shell:abortInline',
  'shell:abortInline.result',
  'shell:setIncludeInPrompt',
  'shell:setIncludeInPrompt.result',
  'shell:event',
];

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function fenceTerminalRunBody(body: string): string {
  return body.replace(/<\/user_terminal_run>/gi, '<\\/user_terminal_run>');
}

export interface UserTerminalRunEnvelopeInput {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly llmExcerpt?: string;
  readonly spilledArtifactId?: string | null;
}

/**
 * Serializes a single inline shell run into a prompt-cache-safe `<user_terminal_run>` block
 * intended for the user turn envelope (never the static system prompt prefix).
 */
export function serializeUserTerminalRunBlock(run: UserTerminalRunEnvelopeInput): string {
  const exitAttr = run.exitCode === null ? 'null' : String(run.exitCode);
  const attrs = [
    `command="${escapeXmlAttr(run.command)}"`,
    `cwd="${escapeXmlAttr(run.cwd)}"`,
    `exit_code="${exitAttr}"`,
    ...(run.spilledArtifactId ? [`artifact_id="${escapeXmlAttr(run.spilledArtifactId)}"`] : []),
  ].join(' ');
  const body = fenceTerminalRunBody(run.llmExcerpt ?? run.output);
  return body.length > 0
    ? `<user_terminal_run ${attrs}>\n${body}\n</user_terminal_run>`
    : `<user_terminal_run ${attrs}></user_terminal_run>`;
}

/**
 * Serializes one or more inline shell runs into contiguous `<user_terminal_run>` blocks.
 */
export function serializeUserTerminalRuns(runs: readonly UserTerminalRunEnvelopeInput[]): string {
  if (runs.length === 0) return '';
  return runs.map(serializeUserTerminalRunBlock).join('\n');
}
