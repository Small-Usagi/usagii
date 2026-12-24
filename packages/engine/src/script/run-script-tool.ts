import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import type { EphemeralArtifactStore } from '../db/ephemeral-artifact-store';
import type { SemanticUiTool } from '../genui/catalog-compiler';
import type { ProcessRunner } from '../process/process-runner';
import type { InlineShellRunner } from '../shell/inline-shell-runner';
import type { SessionReadHashTracker, StagedRead } from '../tools/read-hashes';
import { createScriptHostBindings } from './host-bindings';
import { createPsychoscriptVm, type PsychoscriptVm, type ScriptExecuteResult } from './vm';

export const RUN_SCRIPT_TOOL_NAME = 'run_script' as const;

/**
 * Compact Swamp-style `.d.ts`-documented frozen tool definition for 1-turn
 * multi-step local chaining inside `PsychoscriptVm`.
 */
export const RUN_SCRIPT_TOOL_SCHEMA: SemanticUiTool = Object.freeze({
  type: 'function' as const,
  function: Object.freeze({
    name: RUN_SCRIPT_TOOL_NAME,
    description:
      'Run a confined JS script in PsychoscriptVm to chain local read/grep/git/shell checks in 1 turn and return compact JSON.\n' +
      'Globals (.d.ts):\n' +
      'declare function sh(tpl: TemplateStringsArray, ...v: unknown[]): Promise<{ exitCode: number|null; output: string; status: string }>;\n' +
      'declare const shell: { run(cmd: string, opts?: { cwd?: string }): Promise<{ exitCode: number|null; output: string; status: string }> };\n' +
      'declare function rg(tpl: TemplateStringsArray, ...v: unknown[]): Promise<{ file: string; line: number; text: string }[]>;\n' +
      'declare namespace rg { function search(pattern: string, opts?: { path?: string; glob?: string; maxResults?: number; ignoreCase?: boolean }): Promise<{ file: string; line: number; text: string }[]>; }\n' +
      'declare const git: { status(): Promise<string>; diff(opts?: { statOnly?: boolean; path?: string }): Promise<string> };\n' +
      'declare const fs: {\n' +
      '  /** Exact file text. Use when the script parses or processes it. */\n' +
      '  read(path: string, opts?: { startLine?: number; endLine?: number }): Promise<string>;\n' +
      '  /** For text you return to yourself: a file you already saw comes back as an "[Unchanged ...]" receipt or a unified diff. Never parse it; forceFull returns the text. */\n' +
      '  readDelta(path: string, opts?: { startLine?: number; endLine?: number; forceFull?: boolean }): Promise<string>;\n' +
      '};',
    parameters: Object.freeze({
      type: 'object' as const,
      required: Object.freeze(['code', 'description']),
      properties: Object.freeze({
        code: Object.freeze({
          type: 'string',
          description:
            'JavaScript body to execute (top-level await supported; return final JSON value).',
        }),
        description: Object.freeze({
          type: 'string',
          description: 'Short 1-line label describing what this script checks.',
        }),
      }),
      additionalProperties: false,
    }),
  }),
});

export const runScriptToolArgsSchema = z.strictObject({
  code: z
    .string()
    .min(1)
    .max(64 * 1024),
  description: z.string().min(1).max(240),
});
export type RunScriptToolArgs = z.infer<typeof runScriptToolArgsSchema>;

export interface RunScriptToolContext {
  readonly vm?: PsychoscriptVm;
  readonly inlineShellRunner: InlineShellRunner;
  readonly processRunner?: ProcessRunner;
  readonly artifactDb?: Database;
  readonly artifactStore?: EphemeralArtifactStore;
  readonly prepareShellContext?: (threadId: string) => Promise<void>;
  readonly homeDir?: string;
  /** Enables `fs.readDelta` deduplication (with a `turnNumber` on `execute`). */
  readonly readHashTracker?: SessionReadHashTracker;
}

/** True when the script's own output carries `text` verbatim, as is or inside a JSON string. */
function outputCarries(output: string, text: string): boolean {
  return output.includes(text) || output.includes(JSON.stringify(text).slice(1, -1));
}

/**
 * @primitive createRunScriptTool
 * @invariants
 * - Registers the compact `.d.ts`-documented `run_script({ code, description })`
 *   tool for 1-turn multi-step agent chaining inside `PsychoscriptVm`.
 * - Enforces the exact same 4 jailed host bindings (`sh`/`shell.run`, `rg`, `git`, `fs.read`),
 *   secret masking, `Host.observe` telemetry, and `>2,500`-token FTS5 spilling as `/macro:<name>`.
 * - Commits an `fs.readDelta` baseline only when the script completed and its complete, unspilled
 *   output carries that text: a discarded, truncated or FTS5-spilled read never counts as in context.
 * @consumers Dormant (not yet wired into the `DurableChatService` tool catalog), `packages/engine/test/psychoscript-vm.integration.test.ts`
 */
export function createRunScriptTool(ctx: RunScriptToolContext): {
  readonly schema: SemanticUiTool;
  execute(input: {
    readonly threadId: string;
    readonly worktreePath: string;
    readonly args: unknown;
    readonly signal?: AbortSignal;
    readonly runId?: string;
    /** 1-based number of the calling turn; without it `fs.readDelta` returns the file text. */
    readonly turnNumber?: number;
  }): Promise<ScriptExecuteResult>;
} {
  const vm = ctx.vm ?? createPsychoscriptVm();
  return {
    schema: RUN_SCRIPT_TOOL_SCHEMA,
    async execute({
      threadId,
      worktreePath,
      args,
      signal,
      runId,
      turnNumber,
    }): Promise<ScriptExecuteResult> {
      const parsed = runScriptToolArgsSchema.safeParse(args);
      if (!parsed.success) {
        const msg = `Invalid run_script arguments: ${parsed.error.issues.map((i) => i.message).join('; ')}`;
        return {
          ok: false,
          status: 'failed',
          output: '',
          outputTruncated: false,
          tokenCount: 0,
          maskedSecretCount: 0,
          telemetry: {
            vmDurationMs: 0,
            hostIoDurationMs: 0,
            hostCallCount: 0,
            spilledArtifactId: null,
          },
          errorMessage: msg.length <= 1024 ? msg : `${msg.slice(0, 1023)}…`,
          cacheHit: false,
        };
      }
      const stagedReads: StagedRead[] = [];
      const bindings = createScriptHostBindings({
        threadId,
        worktreePath,
        inlineShellRunner: ctx.inlineShellRunner,
        processRunner: ctx.processRunner,
        prepareShellContext: ctx.prepareShellContext,
        homeDir: ctx.homeDir,
        ...(ctx.readHashTracker && turnNumber !== undefined
          ? {
              readDelta: {
                tracker: ctx.readHashTracker,
                turnNumber,
                onStaged: (read: StagedRead) => stagedReads.push(read),
              },
            }
          : {}),
      });
      const result = await vm.execute({
        code: parsed.data.code,
        threadId,
        runId,
        toolName: RUN_SCRIPT_TOOL_NAME,
        bindings,
        signal,
        artifactDb: ctx.artifactDb,
        artifactStore: ctx.artifactStore,
      });
      const deliveredWhole =
        result.ok &&
        !result.outputTruncated &&
        result.llmExcerpt === undefined &&
        result.telemetry.spilledArtifactId === null;
      if (deliveredWhole) {
        for (const read of stagedReads) {
          if (outputCarries(result.output, read.text)) read.commit();
        }
      }
      return result;
    },
  };
}
