import { basename } from 'node:path';
import type {
  SubagentAdvanceStepInput,
  SubagentExecutionMode,
  SubagentRoleKind,
  SubagentRunState,
  SubagentStep,
} from '@usagii/shared';
import { SUBAGENT_HARNESS_DEFAULT_MODEL_ID, subagentAdvanceStepInputSchema } from '@usagii/shared';

export const STEP_TRACKER_BATCH_MS = 16;
export const STEP_TRACKER_MAX_STEPS = 5;

export interface StepTrackerTimers {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export interface StepTrackerOptions {
  readonly runId: string;
  readonly profileId: string;
  readonly profileName?: string;
  readonly roleKind?: SubagentRoleKind;
  readonly parentThreadId?: string;
  readonly parentTurnId?: string;
  readonly executionMode?: SubagentExecutionMode;
  readonly stepLabels: readonly string[];
  readonly batchIntervalMs?: number;
  readonly now?: () => number;
  readonly timers?: StepTrackerTimers;
  /** Coalesced 16ms IPC emitter; receives the latest in-memory snapshot. */
  readonly onEmit?: (state: SubagentRunState) => void;
  /** Terminal persistence hook invoked exactly once on complete/fail/cancel. */
  readonly onFlushTerminal?: (state: SubagentRunState) => void;
}

/** Tool schema exposed to subagent workers so they can explicitly advance `1/5 -> 5/5` steps. */
export const ADVANCE_STEP_TOOL_DEFINITION = Object.freeze({
  type: 'function' as const,
  function: Object.freeze({
    name: 'advance_step',
    description:
      'Marks the current roadmap step complete and advances the subagent step tracker (1/5 -> 5/5).',
    parameters: Object.freeze({
      type: 'object',
      properties: Object.freeze({
        stepIndex: Object.freeze({
          type: 'integer',
          minimum: 1,
          maximum: 5,
          description: 'Optional 1-based target step index (defaults to next sequential step).',
        }),
        summary: Object.freeze({
          type: 'string',
          maxLength: 400,
          description: 'Concise summary of what was completed in the finishing step.',
        }),
        nextLabel: Object.freeze({
          type: 'string',
          maxLength: 160,
          description: 'Optional refined label for the next active step.',
        }),
      }),
      additionalProperties: false,
    }),
  }),
});

function extractTargetBasename(args?: Readonly<Record<string, unknown>>): string | null {
  if (!args) return null;
  for (const key of ['filePath', 'file_path', 'path', 'targetFile', 'target', 'file']) {
    const raw = args[key];
    if (typeof raw === 'string' && raw.trim()) {
      const normalized = raw.replaceAll('\\', '/').trim();
      const base = basename(normalized);
      if (base) return base;
    }
  }
  return null;
}

/**
 * Formats a subagent's live tool invocation into a compact, human-scannable status phrase
 * (e.g. `Editing protocol.ts…`, `Reading ast-ledger.ts…`, `Running tests…`).
 */
export function formatToolActivity(
  toolName: string,
  args?: Readonly<Record<string, unknown>>,
): string {
  const name = toolName.trim().toLowerCase();
  const file = extractTargetBasename(args);

  if (
    name.includes('edit') ||
    name.includes('write') ||
    name.includes('patch') ||
    name.includes('replace')
  ) {
    return file ? `Editing ${file}…` : 'Editing file…';
  }
  if (name.includes('read') || name.includes('view') || name.includes('open')) {
    return file ? `Reading ${file}…` : 'Reading file…';
  }
  if (name.includes('grep') || name.includes('search') || name.includes('find')) {
    const query = typeof args?.query === 'string' ? args.query.trim().slice(0, 32) : '';
    return query ? `Searching "${query}"…` : 'Searching codebase…';
  }
  if (name.includes('list') || name.includes('ls') || name.includes('glob')) {
    return file ? `Listing ${file}…` : 'Listing files…';
  }
  if (name.includes('test') || name.includes('verify')) {
    return 'Running tests…';
  }
  if (name.includes('typecheck') || name.includes('tsc')) {
    return 'Typechecking…';
  }
  if (name.includes('diff')) {
    return file ? `Diffing ${file}…` : 'Inspecting diff…';
  }
  if (name.includes('git')) {
    return 'Checking git history…';
  }
  if (
    name.includes('command') ||
    name.includes('shell') ||
    name.includes('exec') ||
    name.includes('bash')
  ) {
    const cmd = typeof args?.command === 'string' ? args.command.trim().split(/\s+/)[0] : '';
    return cmd ? `Running ${cmd}…` : 'Running command…';
  }
  if (name.includes('ast') || name.includes('outline') || name.includes('symbol')) {
    return file ? `Indexing ${file}…` : 'Indexing symbols…';
  }
  const safeName = toolName.trim().slice(0, 40) || 'tool';
  return file ? `Running ${safeName} on ${file}…` : `Running ${safeName}…`;
}

/** One step as the tracker keeps it; times are epoch ms from the tracker's clock. */
interface TrackedStep {
  index: number;
  label: string;
  status: SubagentStep['status'];
  summary?: string;
  startedAt?: number;
  finishedAt?: number;
}

/**
 * @primitive StepTracker
 * @invariants
 * - Memory-buffered `1/5 -> 5/5` progress tracker with `Next:` lookahead (`nextStepLabel`) and zero per-step SQLite writes during live execution.
 * - Coalesces rapid tool/step updates onto a `16ms` IPC batch timer (`STEP_TRACKER_BATCH_MS`) and flushes synchronously exactly once to `onFlushTerminal` on completion, failure, or cancellation. The terminal flush runs before the final `onEmit`, and a throwing `onEmit` is contained, so a UI listener can never lose the persisted record.
 * - Supports explicit `advance_step` tool calls and deterministic `currentTurn / maxTurns` proportional fallback when a worker does not invoke `advance_step`.
 * @consumers `SubagentOrchestrator`, `<SubagentCard />`, `packages/engine/test/subagents.test.ts`
 */
export class StepTracker {
  readonly runId: string;
  readonly profileId: string;
  readonly totalSteps: number;
  private readonly profileName?: string;
  private readonly roleKind?: SubagentRoleKind;
  private readonly parentThreadId?: string;
  private readonly parentTurnId?: string;
  private readonly executionMode?: SubagentExecutionMode;
  private readonly batchIntervalMs: number;
  private readonly now: () => number;
  private readonly timers: StepTrackerTimers;
  private readonly onEmit?: (state: SubagentRunState) => void;
  private readonly onFlushTerminal?: (state: SubagentRunState) => void;

  private readonly steps: TrackedStep[];
  private currentStep = 1;
  private status: SubagentRunState['status'] = 'running';
  private ranOn?: SubagentRunState['ranOn'];
  private activeToolActivity?: string;
  private returnEnvelope?: string;
  private readonly startedAt: number;
  private finishedAt?: number;
  private hasExplicitAdvance = false;
  private terminalFlushed = false;
  private dirty = false;
  private timerHandle: ReturnType<typeof setTimeout> | undefined;

  constructor(options: StepTrackerOptions) {
    this.runId = options.runId;
    this.profileId = options.profileId;
    this.profileName = options.profileName;
    this.roleKind = options.roleKind;
    this.parentThreadId = options.parentThreadId;
    this.parentTurnId = options.parentTurnId;
    this.executionMode = options.executionMode;
    this.batchIntervalMs = Math.max(1, options.batchIntervalMs ?? STEP_TRACKER_BATCH_MS);
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (handle) => clearTimeout(handle),
    };
    this.onEmit = options.onEmit;
    this.onFlushTerminal = options.onFlushTerminal;
    this.startedAt = this.now();

    const cleanedLabels = options.stepLabels
      .map((label) => label.trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, STEP_TRACKER_MAX_STEPS);
    const finalLabels = cleanedLabels.length > 0 ? cleanedLabels : ['Execute task'];
    this.totalSteps = finalLabels.length;
    this.steps = finalLabels.map((label, idx) =>
      idx === 0
        ? { index: 1, label, status: 'running' as const, startedAt: this.startedAt }
        : { index: idx + 1, label, status: 'pending' as const },
    );
  }

  /** Returns an immutable snapshot of current `1/5 -> 5/5` progress with `nextStepLabel`. */
  snapshot(): SubagentRunState {
    const nextStep = this.steps[this.currentStep]; // 0-based index of (currentStep + 1)
    const nextStepLabel =
      this.status === 'running' || this.status === 'pending' ? nextStep?.label : undefined;

    return {
      runId: this.runId,
      profileId: this.profileId,
      ...(this.profileName ? { profileName: this.profileName } : {}),
      ...(this.roleKind ? { roleKind: this.roleKind } : {}),
      ...(this.parentThreadId ? { parentThreadId: this.parentThreadId } : {}),
      ...(this.parentTurnId ? { parentTurnId: this.parentTurnId } : {}),
      ...(this.executionMode ? { executionMode: this.executionMode } : {}),
      ...(this.ranOn ? { ranOn: { ...this.ranOn } } : {}),
      status: this.status,
      currentStep: this.currentStep,
      totalSteps: this.totalSteps,
      steps: this.steps.map((step) => ({
        index: step.index,
        label: step.label,
        status: step.status,
        ...(step.summary !== undefined ? { summary: step.summary } : {}),
        ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}),
        ...(step.finishedAt !== undefined ? { finishedAt: step.finishedAt } : {}),
      })),
      ...(this.activeToolActivity ? { activeToolActivity: this.activeToolActivity } : {}),
      ...(nextStepLabel ? { nextStepLabel } : {}),
      ...(this.returnEnvelope !== undefined ? { returnEnvelope: this.returnEnvelope } : {}),
      startedAt: this.startedAt,
      ...(this.finishedAt !== undefined ? { finishedAt: this.finishedAt } : {}),
    };
  }

  /** Records what the worker starts on (`null`: the harness's default model); called again for a backup model. */
  useModel(harnessId: string, modelId: string | null): void {
    if (this.terminalFlushed) return;
    this.ranOn = { harnessId, modelId: modelId ?? SUBAGENT_HARNESS_DEFAULT_MODEL_ID };
    this.scheduleEmit();
  }

  /** Records live tool activity (e.g., `Editing protocol.ts…`) and coalesces emission on 16ms cadence. */
  recordToolActivity(toolName: string, args?: Readonly<Record<string, unknown>>): SubagentRunState {
    if (this.terminalFlushed) return this.snapshot();
    this.activeToolActivity = formatToolActivity(toolName, args).slice(0, 160);
    this.scheduleEmit();
    return this.snapshot();
  }

  /**
   * Explicit `advance_step` tool handler: marks current step completed (with optional summary)
   * and transitions to the next step (or requested `stepIndex`).
   */
  advanceStep(rawInput: SubagentAdvanceStepInput = {}): SubagentRunState {
    if (this.terminalFlushed) return this.snapshot();
    const input = subagentAdvanceStepInputSchema.parse(rawInput);
    this.hasExplicitAdvance = true;

    const currentIdx = this.currentStep - 1;
    const current = this.steps[currentIdx];
    const at = this.now();
    if (current) {
      this.finishStep(current, 'completed', at);
      if (input.summary !== undefined) current.summary = input.summary;
    }

    const targetStep =
      input.stepIndex !== undefined
        ? Math.max(this.currentStep, Math.min(this.totalSteps, input.stepIndex))
        : Math.min(this.totalSteps, this.currentStep + 1);

    for (let i = currentIdx + 1; i < targetStep - 1; i += 1) {
      const skipped = this.steps[i];
      if (skipped && skipped.status === 'pending') {
        skipped.status = 'completed';
      }
    }

    if (targetStep > this.currentStep) {
      this.currentStep = targetStep;
      const next = this.steps[targetStep - 1];
      if (next) {
        this.startStep(next, at);
        if (input.nextLabel) next.label = input.nextLabel;
      }
      this.activeToolActivity = undefined;
    } else if (input.nextLabel && current) {
      current.label = input.nextLabel;
    }

    this.scheduleEmit();
    return this.snapshot();
  }

  /**
   * Fallback step progression based on `currentTurn / maxTurns` when a worker has not explicitly
   * called `advance_step`. Never regresses the current step.
   */
  recordTurnProgress(currentTurn: number, maxTurns: number): SubagentRunState {
    if (this.terminalFlushed || this.hasExplicitAdvance) return this.snapshot();
    const safeMax = Math.max(1, maxTurns);
    const clampedTurn = Math.max(1, Math.min(safeMax, currentTurn));
    const ratio = (clampedTurn - 1) / safeMax;
    const targetStep = Math.max(
      this.currentStep,
      Math.min(this.totalSteps, Math.floor(ratio * this.totalSteps) + 1),
    );
    if (targetStep > this.currentStep) {
      const at = this.now();
      for (let i = 0; i < targetStep - 1; i += 1) {
        const prev = this.steps[i];
        if (prev && prev.status !== 'completed') this.finishStep(prev, 'completed', at);
      }
      this.currentStep = targetStep;
      const active = this.steps[targetStep - 1];
      if (active) this.startStep(active, at);
      this.scheduleEmit();
    }
    return this.snapshot();
  }

  /** Marks all steps completed, flushes IPC immediately, and invokes `onFlushTerminal` once. */
  complete(returnEnvelope?: string): SubagentRunState {
    if (this.terminalFlushed) return this.snapshot();
    const at = this.now();
    for (const step of this.steps) {
      if (step.status === 'running' || step.status === 'pending') {
        this.finishStep(step, 'completed', at);
      }
    }
    this.currentStep = this.totalSteps;
    this.status = 'completed';
    this.activeToolActivity = undefined;
    if (returnEnvelope !== undefined) this.returnEnvelope = returnEnvelope;
    this.finishedAt = at;
    return this.flushTerminal();
  }

  /** Marks the current step failed and remaining steps skipped, flushing once. */
  fail(errorSummary?: string): SubagentRunState {
    if (this.terminalFlushed) return this.snapshot();
    const at = this.now();
    const current = this.steps[this.currentStep - 1];
    if (current) {
      this.finishStep(current, 'failed', at);
      if (errorSummary) current.summary = errorSummary.slice(0, 400);
    }
    for (let i = this.currentStep; i < this.steps.length; i += 1) {
      const rest = this.steps[i];
      if (rest && rest.status === 'pending') rest.status = 'skipped';
    }
    this.status = 'failed';
    this.activeToolActivity = undefined;
    if (errorSummary) this.returnEnvelope = errorSummary.slice(0, 1200);
    this.finishedAt = at;
    return this.flushTerminal();
  }

  /** Marks the run cancelled, skipping remaining steps, and flushes once. */
  cancel(): SubagentRunState {
    if (this.terminalFlushed) return this.snapshot();
    const at = this.now();
    for (let i = this.currentStep - 1; i < this.steps.length; i += 1) {
      const rest = this.steps[i];
      if (rest && (rest.status === 'running' || rest.status === 'pending')) {
        this.finishStep(rest, 'skipped', at);
      }
    }
    this.status = 'cancelled';
    this.activeToolActivity = undefined;
    this.finishedAt = at;
    return this.flushTerminal();
  }

  /** Marks a step running and stamps when it started (kept if it already started). */
  private startStep(step: TrackedStep, at: number): void {
    step.status = 'running';
    step.startedAt ??= at;
    step.finishedAt = undefined;
  }

  /**
   * Moves a step to a finished status. Only a step that actually ran gets a finish time, so a
   * step that was jumped over carries no timing and the Inspector's progress bar leaves it off.
   */
  private finishStep(
    step: TrackedStep,
    status: 'completed' | 'failed' | 'skipped',
    at: number,
  ): void {
    const ran = step.status === 'running';
    step.status = status;
    if (ran && step.startedAt !== undefined) step.finishedAt = at;
  }

  /** Flushes any pending coalesced IPC emission immediately. */
  flushPendingEmit(): void {
    if (this.timerHandle !== undefined) {
      this.timers.clearTimeout(this.timerHandle);
      this.timerHandle = undefined;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.onEmit?.(this.snapshot());
  }

  /** Stops any pending 16ms batch timer without emitting. */
  dispose(): void {
    if (this.timerHandle !== undefined) {
      this.timers.clearTimeout(this.timerHandle);
      this.timerHandle = undefined;
    }
    this.dirty = false;
  }

  private scheduleEmit(): void {
    this.dirty = true;
    if (this.timerHandle !== undefined) return;
    this.timerHandle = this.timers.setTimeout(() => {
      this.timerHandle = undefined;
      if (!this.dirty) return;
      this.dirty = false;
      this.onEmit?.(this.snapshot());
    }, this.batchIntervalMs);
  }

  private flushTerminal(): SubagentRunState {
    this.terminalFlushed = true;
    if (this.timerHandle !== undefined) {
      this.timers.clearTimeout(this.timerHandle);
      this.timerHandle = undefined;
    }
    this.dirty = false;
    const finalState = this.snapshot();
    // Persist before notifying: the once-only guard above means a throwing UI callback must
    // never be able to skip the single terminal flush.
    this.onFlushTerminal?.(finalState);
    try {
      this.onEmit?.(finalState);
    } catch {
      // A failing live-update listener (IPC) cannot undo a finished run.
    }
    return finalState;
  }
}
