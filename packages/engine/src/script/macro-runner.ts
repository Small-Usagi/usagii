import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import {
  type InlineScriptCompletedAgentEvent,
  type InlineScriptRun,
  type InlineScriptStartedAgentEvent,
  type MacroDescriptor,
  parseUserTurnEnvelope,
  serializeUserMacroRuns,
  type UserMacroRunEnvelopeInput,
} from '@usagii/shared';
import type { EphemeralArtifactStore } from '../db/ephemeral-artifact-store';
import type { EventStoreRouter } from '../db/event-store-router';
import type { ProcessRunner } from '../process/process-runner';
import type { InlineShellRunner } from '../shell/inline-shell-runner';
import { createScriptHostBindings } from './host-bindings';
import { createPsychoscriptVm, type PsychoscriptVm } from './vm';

export type InlineScriptAgentEvent =
  | InlineScriptStartedAgentEvent
  | InlineScriptCompletedAgentEvent;

const MACRO_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const REPO_MACRO_REL_DIRS = ['.uraura/macros', '.usagii/macros'] as const;

/** Extracts a concise 1-line description from a leading JSDoc `/** ... * /` or `//` comment. */
export function extractMacroDescription(source: string): string {
  const trimmed = source.trimStart();
  if (trimmed.startsWith('/**')) {
    const end = trimmed.indexOf('*/');
    if (end !== -1) {
      const inner = trimmed
        .slice(3, end)
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*\*\s?/, '').trim())
        .filter((line) => line.length > 0 && !line.startsWith('@'));
      const first = inner[0] ?? '';
      return first.slice(0, 240);
    }
  }
  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? '';
  if (firstLine.startsWith('//')) {
    return firstLine
      .replace(/^\/\/+\s*/, '')
      .trim()
      .slice(0, 240);
  }
  return '';
}

function scanMacroDir(
  dirPath: string,
  source: 'repo' | 'global',
  into: Map<string, MacroDescriptor>,
): void {
  if (!existsSync(dirPath)) return;
  let entries: string[];
  try {
    entries = readdirSync(dirPath);
  } catch {
    return;
  }
  for (const entry of entries.sort()) {
    if (extname(entry).toLowerCase() !== '.js') continue;
    const name = basename(entry, extname(entry));
    if (!MACRO_NAME_RE.test(name)) continue;
    if (into.has(name)) continue;
    const filePath = join(dirPath, entry);
    try {
      const st = statSync(filePath);
      if (!st.isFile()) continue;
      const content = readFileSync(filePath, 'utf8');
      into.set(name, {
        name,
        description: extractMacroDescription(content),
        source,
        filePath,
      });
    } catch {
      // Skip unreadable macro files.
    }
  }
}

/**
 * Discovers user macros from `.uraura/macros/*.js` (and `.usagii/macros/*.js`) inside
 * `worktreePath`, followed by optional global macros in `~/.uraura/macros/`.
 * Repo macros take precedence over global macros with the same name.
 */
export function discoverMacros(options: {
  readonly worktreePath?: string;
  readonly globalMacrosDir?: string;
}): readonly MacroDescriptor[] {
  const found = new Map<string, MacroDescriptor>();
  if (options.worktreePath) {
    for (const rel of REPO_MACRO_REL_DIRS) {
      scanMacroDir(resolve(options.worktreePath, rel), 'repo', found);
    }
  }
  const globalDir = options.globalMacrosDir ?? resolve(homedir(), '.uraura', 'macros');
  scanMacroDir(globalDir, 'global', found);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function toMacroEnvelopeInput(run: InlineScriptRun): UserMacroRunEnvelopeInput {
  return {
    name: run.name,
    exitStatus: run.status,
    output: run.output,
    ...(run.llmExcerpt !== undefined ? { llmExcerpt: run.llmExcerpt } : {}),
    ...(run.telemetry.spilledArtifactId
      ? { spilledArtifactId: run.telemetry.spilledArtifactId }
      : {}),
  };
}

/**
 * Prepends `<user_macro_run name="..." exit_status="...">...</user_macro_run>` blocks
 * to the user turn envelope without mutating the frozen static system prompt prefix.
 */
export function prependMacroRunsToPrompt(prompt: string, runs: readonly InlineScriptRun[]): string {
  if (runs.length === 0) return prompt;
  const blocks = serializeUserMacroRuns(runs.map(toMacroEnvelopeInput));
  const parsed = parseUserTurnEnvelope(prompt);
  const hasEnvelope = parsed.prompt !== prompt;
  return hasEnvelope ? `${blocks}\n${prompt.trimStart()}` : `${blocks}\n\n${prompt}`;
}

export interface MacroRunnerOptions {
  readonly vm?: PsychoscriptVm;
  readonly inlineShellRunner: InlineShellRunner;
  readonly processRunner?: ProcessRunner;
  readonly eventStoreRouter?: EventStoreRouter;
  readonly artifactDb?: Database;
  readonly artifactStore?: EphemeralArtifactStore;
  readonly defaultWorktreePath?: string;
  readonly globalMacrosDir?: string;
  readonly homeDir?: string;
  /** Resolves the thread's shell context (worktree, distro, permission rules) before script shell calls. */
  readonly prepareShellContext?: (threadId: string) => Promise<void>;
  readonly onEvent?: (event: InlineScriptAgentEvent) => void;
}

const MAX_RETAINED_RUNS = 200;

export interface RunMacroInput {
  readonly threadId: string;
  readonly name: string;
  readonly args?: string;
  readonly worktreePath?: string;
  readonly runId?: string;
  readonly signal?: AbortSignal;
}

/**
 * @primitive MacroRunner
 * @invariants
 * - Executes user-triggered `/macro:<name> [args]` scripts in `PsychoscriptVm` with **0 LLM calls**.
 * - Passes `args` as the read-only `input` global, emits `inline_script_started` and
 *   `inline_script_completed` events, and persists 1 terminal `inline_script_run` event to
 *   `EventStoreRouter`.
 * - Tracks pending `includeInNextPrompt` runs (default `true`) for `<user_macro_run>` user-turn
 *   envelope injection without mutating the frozen static system prefix.
 * - Wires per-run `AbortController` to `abort(threadId, runId)` so the composer Stop button
 *   interrupts running scripts cleanly, and bounds retained completed runs to `MAX_RETAINED_RUNS`.
 * @consumers `ScriptService` (dormant — not yet wired into `EnginePipeServer` / `DurableChatService`), `packages/engine/test/psychoscript-vm.integration.test.ts`
 */
export class MacroRunner {
  private readonly vm: PsychoscriptVm;
  private readonly inlineShellRunner: InlineShellRunner;
  private readonly processRunner?: ProcessRunner;
  private readonly eventStoreRouter?: EventStoreRouter;
  private readonly artifactDb?: Database;
  private readonly artifactStore?: EphemeralArtifactStore;
  private readonly defaultWorktreePath?: string;
  private readonly globalMacrosDir?: string;
  private readonly homeDir?: string;
  private readonly prepareShellContext?: (threadId: string) => Promise<void>;
  private readonly onEvent?: (event: InlineScriptAgentEvent) => void;

  private readonly runs = new Map<string, InlineScriptRun>();
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: MacroRunnerOptions) {
    this.vm = options.vm ?? createPsychoscriptVm();
    this.inlineShellRunner = options.inlineShellRunner;
    this.processRunner = options.processRunner;
    this.eventStoreRouter = options.eventStoreRouter;
    this.artifactDb = options.artifactDb;
    this.artifactStore = options.artifactStore;
    this.defaultWorktreePath = options.defaultWorktreePath;
    this.globalMacrosDir = options.globalMacrosDir;
    this.homeDir = options.homeDir;
    this.prepareShellContext = options.prepareShellContext;
    this.onEvent = options.onEvent;
  }

  private recordRun(run: InlineScriptRun): void {
    this.runs.set(run.runId, run);
    if (this.runs.size <= MAX_RETAINED_RUNS) return;
    for (const [id, entry] of this.runs) {
      if (this.runs.size <= MAX_RETAINED_RUNS) break;
      if (entry.status !== 'running' && !this.activeControllers.has(id)) {
        this.runs.delete(id);
      }
    }
  }

  /** Aborts every currently running macro script. */
  abortAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
  }

  /** Aborts all active runs and clears retained in-memory run records. */
  dispose(): void {
    this.abortAll();
    this.runs.clear();
  }

  listMacros(worktreePath?: string): readonly MacroDescriptor[] {
    return discoverMacros({
      worktreePath: worktreePath ?? this.defaultWorktreePath,
      globalMacrosDir: this.globalMacrosDir,
    });
  }

  getRun(runId: string): InlineScriptRun | undefined {
    return this.runs.get(runId);
  }

  getPendingPromptRuns(threadId: string): readonly InlineScriptRun[] {
    const out: InlineScriptRun[] = [];
    for (const run of this.runs.values()) {
      if (
        run.threadId === threadId &&
        run.status !== 'running' &&
        run.includeInNextPrompt &&
        run.attachedToTurnId === null
      ) {
        out.push(run);
      }
    }
    return out;
  }

  markRunsAttached(threadId: string, runIds: readonly string[], turnId: string): void {
    for (const runId of runIds) {
      const existing = this.runs.get(runId);
      if (existing && existing.threadId === threadId && existing.attachedToTurnId === null) {
        this.runs.set(runId, { ...existing, attachedToTurnId: turnId });
      }
    }
  }

  setIncludeInPrompt(threadId: string, runId: string, includeInNextPrompt: boolean): boolean {
    const existing = this.runs.get(runId);
    if (!existing || existing.threadId !== threadId || existing.attachedToTurnId !== null) {
      return false;
    }
    this.runs.set(runId, { ...existing, includeInNextPrompt });
    return true;
  }

  abort(threadId: string, runId: string): boolean {
    const existing = this.runs.get(runId);
    const controller = this.activeControllers.get(runId);
    if (!controller || (existing && existing.threadId !== threadId)) {
      return false;
    }
    controller.abort();
    return true;
  }

  async runMacro(input: RunMacroInput): Promise<InlineScriptRun> {
    const worktreePath = input.worktreePath ?? this.defaultWorktreePath ?? process.cwd();
    const runId = input.runId ?? `macro_${randomUUID()}`;
    if (this.activeControllers.has(runId)) {
      throw new Error(`Macro run "${runId}" is already running.`);
    }

    const macro = this.listMacros(worktreePath).find((m) => m.name === input.name);
    const startedAt = Date.now();
    if (!macro) {
      const failed: InlineScriptRun = {
        runId,
        threadId: input.threadId,
        kind: 'macro',
        name: input.name,
        ...(input.args !== undefined ? { args: input.args } : {}),
        status: 'failed',
        output: '',
        outputTruncated: false,
        tokenCount: 0,
        maskedSecretCount: 0,
        includeInNextPrompt: false,
        attachedToTurnId: null,
        telemetry: {
          vmDurationMs: 0,
          hostIoDurationMs: 0,
          hostCallCount: 0,
          spilledArtifactId: null,
        },
        startedAt,
        completedAt: Date.now(),
        errorMessage: `Macro "${input.name}" not found in .uraura/macros/ or global macros.`,
      };
      this.runs.set(runId, failed);
      return failed;
    }

    const code = readFileSync(macro.filePath, 'utf8');
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    if (input.signal) {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    this.activeControllers.set(runId, controller);

    const running: InlineScriptRun = {
      runId,
      threadId: input.threadId,
      kind: 'macro',
      name: macro.name,
      ...(macro.description ? { description: macro.description } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
      status: 'running',
      output: '',
      outputTruncated: false,
      tokenCount: 0,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      telemetry: {
        vmDurationMs: 0,
        hostIoDurationMs: 0,
        hostCallCount: 0,
        spilledArtifactId: null,
      },
      startedAt,
      completedAt: null,
    };
    this.recordRun(running);

    this.onEvent?.({
      v: 1,
      kind: 'inline_script_started',
      threadId: input.threadId,
      runId,
      scriptKind: 'macro',
      name: macro.name,
      ...(macro.description ? { description: macro.description } : {}),
      ...(input.args !== undefined ? { args: input.args } : {}),
      startedAt,
      includeInNextPrompt: true,
    });

    try {
      const bindings = createScriptHostBindings({
        threadId: input.threadId,
        worktreePath,
        inlineShellRunner: this.inlineShellRunner,
        processRunner: this.processRunner,
        prepareShellContext: this.prepareShellContext,
        homeDir: this.homeDir,
      });

      const res = await this.vm.execute({
        code,
        threadId: input.threadId,
        runId,
        toolName: `macro:${macro.name}`,
        bindings,
        input: input.args ?? '',
        signal: controller.signal,
        artifactDb: this.artifactDb,
        artifactStore: this.artifactStore,
      });

      const currentInclude = this.runs.get(runId)?.includeInNextPrompt ?? true;
      const completedAt = Date.now();
      const finished: InlineScriptRun = {
        runId,
        threadId: input.threadId,
        kind: 'macro',
        name: macro.name,
        ...(macro.description ? { description: macro.description } : {}),
        ...(input.args !== undefined ? { args: input.args } : {}),
        status: res.status,
        output: res.output,
        outputTruncated: res.outputTruncated,
        ...(res.llmExcerpt !== undefined ? { llmExcerpt: res.llmExcerpt } : {}),
        tokenCount: res.tokenCount,
        maskedSecretCount: res.maskedSecretCount,
        includeInNextPrompt: currentInclude,
        attachedToTurnId: null,
        telemetry: res.telemetry,
        startedAt,
        completedAt,
        ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
      };
      this.recordRun(finished);

      if (this.eventStoreRouter) {
        try {
          this.eventStoreRouter.appendEvent({
            threadId: input.threadId,
            kind: 'inline_script_run',
            payload: finished,
          });
        } catch {
          // Non-fatal if router has no active profile/db in isolated unit tests.
        }
      }

      this.onEvent?.({
        v: 1,
        kind: 'inline_script_completed',
        threadId: input.threadId,
        runId,
        scriptKind: 'macro',
        name: macro.name,
        status: finished.status,
        output: finished.output,
        outputTruncated: finished.outputTruncated,
        tokenCount: finished.tokenCount,
        maskedSecretCount: finished.maskedSecretCount,
        includeInNextPrompt: finished.includeInNextPrompt,
        telemetry: finished.telemetry,
        completedAt,
        ...(finished.errorMessage ? { errorMessage: finished.errorMessage } : {}),
      });

      return finished;
    } finally {
      this.activeControllers.delete(runId);
      input.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
}
