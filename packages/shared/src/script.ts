import { z } from 'zod';

/**
 * @primitive ScriptProtocol
 * @invariants
 * - Pure shared Zod module with zero engine/UI imports.
 * - Strict objects everywhere: bounds UI output to `INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES` (256 KB)
 *   and carries `ScriptTelemetrySchema` (`vmDurationMs`, `hostIoDurationMs`, `hostCallCount`,
 *   `spilledArtifactId`).
 * - Never carries raw secrets: all output and error strings serialized over IPC or into
 *   `<user_macro_run>` envelopes must already be passed through `maskSecretsWithPlaceholders`.
 * - Wire frames (`script:listMacros`, `script:runMacro`, `script:abort`,
 *   `script:setIncludeInPrompt`, their `.result` replies, and `script:event`) are `z.strictObject`
 *   envelopes registered in `MESSAGE_TYPES` and mirrored in `src-tauri/src/protocol.rs`.
 * @consumers `PsychoscriptVm`, `MacroRunner`, `ScriptService`, `InlineScriptCard`,
 *   `bindMacroSlashCommands`, `packages/engine/test/psychoscript-vm.test.ts`,
 *   `packages/ui/test/inline-script-card.test.tsx`
 */

const PROTOCOL_VERSION = 1 as const;
const AGENT_EVENT_VERSION = 1 as const;
const messageId = z.string().min(1).max(64);
const nonEmptyId = z.string().min(1).max(128);

/** Safe UI memory ceiling for inline script output kept on a card (256 KB). */
export const INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES = 256 * 1024;

/** Token threshold above which final script return values spill into ephemeral FTS5 storage. */
export const INLINE_SCRIPT_SPILL_TOKEN_THRESHOLD = 2_500;

export const INLINE_SCRIPT_STATUSES = ['running', 'completed', 'failed', 'aborted'] as const;
export const InlineScriptStatusSchema = z.enum(INLINE_SCRIPT_STATUSES);
export type InlineScriptStatus = z.infer<typeof InlineScriptStatusSchema>;

export const ScriptTelemetrySchema = z.strictObject({
  vmDurationMs: z.number().nonnegative().default(0),
  hostIoDurationMs: z.number().nonnegative().default(0),
  hostCallCount: z.int().nonnegative().default(0),
  spilledArtifactId: nonEmptyId.nullable().optional(),
});
export type ScriptTelemetry = z.infer<typeof ScriptTelemetrySchema>;

export const MacroDescriptorSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  description: z.string().max(240).default(''),
  source: z.enum(['repo', 'global']),
  filePath: z.string().min(1).max(4096),
});
export type MacroDescriptor = z.infer<typeof MacroDescriptorSchema>;

export const InlineScriptRunSchema = z.strictObject({
  runId: nonEmptyId,
  threadId: nonEmptyId,
  kind: z.enum(['macro', 'run_script']),
  /** Macro name (without `/macro:`) or `run_script` label. */
  name: z.string().min(1).max(128),
  description: z.string().max(240).optional(),
  args: z.string().max(4096).optional(),
  status: InlineScriptStatusSchema,
  output: z.string().max(INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES),
  outputTruncated: z.boolean().default(false),
  llmExcerpt: z.string().max(65_536).optional(),
  tokenCount: z.int().nonnegative().default(0),
  maskedSecretCount: z.int().nonnegative().default(0),
  includeInNextPrompt: z.boolean().default(true),
  attachedToTurnId: nonEmptyId.nullable().default(null),
  telemetry: ScriptTelemetrySchema,
  startedAt: z.int().nonnegative(),
  completedAt: z.int().nonnegative().nullable().default(null),
  errorMessage: z.string().max(1024).optional(),
});
export type InlineScriptRun = z.infer<typeof InlineScriptRunSchema>;

export const InlineScriptStartedAgentEventSchema = z.strictObject({
  v: z.literal(AGENT_EVENT_VERSION),
  kind: z.literal('inline_script_started'),
  threadId: nonEmptyId,
  runId: nonEmptyId,
  scriptKind: z.enum(['macro', 'run_script']),
  name: z.string().min(1).max(128),
  description: z.string().max(240).optional(),
  args: z.string().max(4096).optional(),
  startedAt: z.int().nonnegative(),
  includeInNextPrompt: z.boolean().default(true),
});
export type InlineScriptStartedAgentEvent = z.infer<typeof InlineScriptStartedAgentEventSchema>;

export const InlineScriptCompletedAgentEventSchema = z.strictObject({
  v: z.literal(AGENT_EVENT_VERSION),
  kind: z.literal('inline_script_completed'),
  threadId: nonEmptyId,
  runId: nonEmptyId,
  scriptKind: z.enum(['macro', 'run_script']),
  name: z.string().min(1).max(128),
  status: InlineScriptStatusSchema,
  output: z.string().max(INLINE_SCRIPT_MAX_UI_OUTPUT_BYTES),
  outputTruncated: z.boolean(),
  tokenCount: z.int().nonnegative(),
  maskedSecretCount: z.int().nonnegative(),
  includeInNextPrompt: z.boolean(),
  telemetry: ScriptTelemetrySchema,
  completedAt: z.int().nonnegative(),
  errorMessage: z.string().max(1024).optional(),
});
export type InlineScriptCompletedAgentEvent = z.infer<typeof InlineScriptCompletedAgentEventSchema>;

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

export const scriptMessageSchema = z.discriminatedUnion('type', [
  envelope(
    'script:listMacros',
    z.strictObject({
      worktreePath: z.string().min(1).max(4096).optional(),
    }),
  ),
  envelope(
    'script:listMacros.result',
    z.strictObject({
      macros: z.array(MacroDescriptorSchema),
    }),
  ),
  envelope(
    'script:runMacro',
    z.strictObject({
      threadId: nonEmptyId,
      name: z.string().min(1).max(64),
      args: z.string().max(4096).optional(),
      worktreePath: z.string().min(1).max(4096).optional(),
      runId: nonEmptyId.optional(),
    }),
  ),
  envelope(
    'script:runMacro.result',
    z.strictObject({
      run: InlineScriptRunSchema,
    }),
  ),
  envelope(
    'script:abort',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
    }),
  ),
  envelope(
    'script:abort.result',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      aborted: z.boolean(),
    }),
  ),
  envelope(
    'script:setIncludeInPrompt',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      includeInNextPrompt: z.boolean(),
    }),
  ),
  envelope(
    'script:setIncludeInPrompt.result',
    z.strictObject({
      threadId: nonEmptyId,
      runId: nonEmptyId,
      includeInNextPrompt: z.boolean(),
    }),
  ),
  envelope(
    'script:event',
    z.strictObject({
      event: z.discriminatedUnion('kind', [
        InlineScriptStartedAgentEventSchema,
        InlineScriptCompletedAgentEventSchema,
      ]),
    }),
  ),
]);

export type ScriptMessage = z.infer<typeof scriptMessageSchema>;
export type ScriptMessageType = ScriptMessage['type'];

export const SCRIPT_MESSAGE_TYPES: readonly ScriptMessageType[] = [
  'script:listMacros',
  'script:listMacros.result',
  'script:runMacro',
  'script:runMacro.result',
  'script:abort',
  'script:abort.result',
  'script:setIncludeInPrompt',
  'script:setIncludeInPrompt.result',
  'script:event',
];

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function fenceMacroRunBody(body: string): string {
  return body.replace(/<\/user_macro_run>/gi, '<\\/user_macro_run>');
}

export interface UserMacroRunEnvelopeInput {
  readonly name: string;
  readonly exitStatus: InlineScriptStatus;
  readonly output: string;
  readonly llmExcerpt?: string;
  readonly spilledArtifactId?: string | null;
}

/**
 * Serializes a single user macro run into a prompt-cache-safe `<user_macro_run>` block
 * intended for the user turn envelope (never the static system prompt prefix).
 */
export function serializeUserMacroRunBlock(run: UserMacroRunEnvelopeInput): string {
  const attrs = [
    `name="${escapeXmlAttr(run.name)}"`,
    `exit_status="${escapeXmlAttr(run.exitStatus)}"`,
    ...(run.spilledArtifactId ? [`artifact_id="${escapeXmlAttr(run.spilledArtifactId)}"`] : []),
  ].join(' ');
  const body = fenceMacroRunBody(run.llmExcerpt ?? run.output);
  return body.length > 0
    ? `<user_macro_run ${attrs}>\n${body}\n</user_macro_run>`
    : `<user_macro_run ${attrs}></user_macro_run>`;
}

/**
 * Serializes one or more user macro runs into contiguous `<user_macro_run>` blocks.
 */
export function serializeUserMacroRuns(runs: readonly UserMacroRunEnvelopeInput[]): string {
  if (runs.length === 0) return '';
  return runs.map(serializeUserMacroRunBlock).join('\n');
}
