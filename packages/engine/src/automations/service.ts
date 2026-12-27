import {
  type AutomationList,
  type AutomationOrigin,
  type AutomationRule,
  type AutomationRuleDraft,
  type AutomationRun,
  type ConditionTrace,
  MAX_AUTOMATION_DEPTH,
  MAX_AUTOMATIONS,
  type ProjectRecord,
} from '@usagii/shared';
import { AppError } from '../app/router';
import type { AutomationRow, BeginRunResult } from '../db/automation-store';
import type { AutomationExecutor, ExecutionResult } from './automation-executor';
import { type ConditionFacts, evaluateConditions } from './condition-evaluator';
import { AutomationScheduleRunner, planNext, type ScheduleClock } from './schedule-runner';
import { type TemplateValues, usesGitValues } from './template';

/** What set a rule off. */
export interface TriggerContext {
  /** An event or hook name, `schedule` or `manual`. */
  readonly trigger: string;
  readonly threadId?: string;
  /** Instead of the rule's own project. */
  readonly projectId?: string;
  readonly harnessId?: string;
  readonly toolName?: string;
  /** Files the trigger is about. Left out: what is uncommitted in the project. */
  readonly files?: readonly string[];
}

export interface RepositoryState {
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly files: readonly string[];
}

export interface AutomationServiceDeps {
  readonly worker: { automationOp<T>(method: string, input?: unknown): Promise<T> };
  readonly clock: ScheduleClock;
  readonly executor: Pick<AutomationExecutor, 'execute'>;
  readonly activeTurns: () => number;
  /** Lowest remaining percentage among readings already held. Must not ask a vendor. */
  readonly quotaRemainingPct: () => Promise<ConditionFacts['quotaRemainingPct']>;
  readonly project: (projectId: string) => Promise<ProjectRecord | null>;
  readonly repository: (project: ProjectRecord) => Promise<RepositoryState | null>;
  readonly threadTitle: (threadId: string) => Promise<string | undefined>;
  /** The user's own switch, kept between starts. */
  readonly paused: { get(): Promise<boolean>; set(paused: boolean): Promise<void> };
  /** A second copy of the app: starts paused, so a rule doesn't run twice. */
  readonly devInstance: boolean;
  onChanged(list: AutomationList): void;
  onRun(run: AutomationRun): void;
}

export interface FireResult {
  readonly passed: boolean;
  readonly conditions: ConditionTrace[];
  readonly run: AutomationRun | null;
}

interface LiveRun {
  readonly abort: AbortController;
  readonly done: Promise<void>;
}

/** Shutdown doesn't wait longer than this for runs to stop. */
const STOP_WAIT_MS = 5_000;

const GIT_PREDICATES: ReadonlySet<string> = new Set([
  'git_branch',
  'git_dirty',
  'modified_files_glob',
]);

/**
 * @primitive AutomationService
 * @invariants
 * - The only writer of rules and runs. Rules are held in memory after `start`, and every change is announced.
 * - A thread an automation started (`AutomationOrigin`, depth `MAX_AUTOMATION_DEPTH`) never sets off another rule.
 * - Conditions are checked before anything starts; a rule they stop leaves a `skipped` run with the reason why.
 * - Paused, nothing starts by itself; `manual` runs still do. Pausing or switching a rule off also drops its queued
 *   run, but lets a running one finish. Deleting a rule stops it.
 * - Runs an earlier process left open are closed as `interrupted`, never repeated.
 * @consumers `packages/engine/src/app/automations.ts`
 */
export class AutomationService {
  private rows: readonly AutomationRow[] = [];
  private readonly runner: AutomationScheduleRunner;
  private readonly live = new Map<string, LiveRun>();
  /** What set off a queued run. */
  private readonly queued = new Map<string, TriggerContext>();
  private userPaused = false;
  private devPaused: boolean;
  private stopped = false;

  constructor(private readonly deps: AutomationServiceDeps) {
    this.devPaused = deps.devInstance;
    this.runner = new AutomationScheduleRunner({
      clock: deps.clock,
      rows: () => this.rows,
      claim: async (rule, due, nextRunAt, disable) => {
        const input = { id: rule.id, due, nextRunAt, disable };
        const claimed = await this.op<boolean>('claim', input);
        await this.reload();
        return claimed;
      },
      fire: (id) => this.fireQuietly(id, { trigger: 'schedule' }),
    });
  }

  async start(): Promise<void> {
    await this.op('closeInterrupted', {});
    this.userPaused = await this.deps.paused.get();
    // Not announced: nothing changed, and a client that asks waits for this.
    await this.load();
    if (this.pausedBy() === null) await this.runner.start();
  }

  /** Stops what runs and waits for it, so no process outlives the engine. */
  async dispose(): Promise<void> {
    this.stopped = true;
    this.runner.stop();
    const runs = [...this.live.values()];
    for (const { abort } of runs) abort.abort();
    const { promise: tooLong, resolve } = Promise.withResolvers<void>();
    const cancel = this.deps.clock.after(STOP_WAIT_MS, resolve);
    await Promise.race([Promise.all(runs.map(({ done }) => done)), tooLong]);
    cancel();
  }

  list(): AutomationList {
    return { automations: this.rows.map(({ rule }) => rule), pausedBy: this.pausedBy() };
  }

  /** After the computer slept, timers can be late. */
  wake(): void {
    void this.runner.check();
  }

  async save(rule: AutomationRuleDraft, id?: string): Promise<AutomationRule> {
    const old = id ? this.row(id) : undefined;
    if (!old && this.rows.length >= MAX_AUTOMATIONS) throw new AppError('too_many_automations');
    const now = this.deps.clock.now();
    const same = old?.rule.enabled === true && Bun.deepEquals(old.rule.trigger, rule.trigger);
    const anchorAt = same ? old.anchorAt : now;
    const nextRunAt = planNext(rule, now, anchorAt);
    if (rule.enabled && rule.trigger.kind === 'schedule' && nextRunAt === null) {
      throw new AppError('time_passed', 'This time has already passed.');
    }
    const saved = await this.op<AutomationRow>('save', {
      id: old?.rule.id ?? crypto.randomUUID(),
      rule,
      nextRunAt,
      anchorAt,
    });
    if (!rule.enabled) await this.dropQueued(saved.rule.id);
    await this.changed();
    return saved.rule;
  }

  toggle(id: string, enabled: boolean): Promise<AutomationRule> {
    const { rule } = this.row(id);
    const { name, projectId, trigger, conditions, action, concurrencyPolicy } = rule;
    const draft = { name, projectId, trigger, conditions, action, concurrencyPolicy, enabled };
    return this.save(draft, id);
  }

  async remove(id: string): Promise<void> {
    this.row(id);
    const running = await this.listRuns(id, 100);
    await this.op('remove', { id });
    for (const run of running) {
      this.queued.delete(run.id);
      this.live.get(run.id)?.abort.abort();
    }
    await this.changed();
  }

  async pauseAll(paused: boolean): Promise<void> {
    if (!paused) this.devPaused = false;
    this.userPaused = paused;
    await this.deps.paused.set(paused);
    if (this.pausedBy() === null) await this.runner.start();
    else {
      this.runner.stop();
      for (const { rule } of this.rows) await this.dropQueued(rule.id);
    }
    this.deps.onChanged(this.list());
  }

  listRuns(automationId: string, limit: number): Promise<AutomationRun[]> {
    return this.op('listRuns', { automationId, limit });
  }

  /** Checks a rule's conditions and, unless `dryRun`, starts it. Returns as soon as it runs. */
  async fire(id: string, context: TriggerContext, dryRun = false): Promise<FireResult> {
    const { rule } = this.row(id);
    if (context.trigger !== 'manual' && (this.pausedBy() !== null || this.stopped)) {
      return { passed: false, conditions: [], run: null };
    }
    if (context.threadId) {
      const origin = await this.op<AutomationOrigin | null>('getOrigin', {
        threadId: context.threadId,
      });
      if (origin && origin.depth >= MAX_AUTOMATION_DEPTH) {
        return { passed: false, conditions: [], run: null };
      }
    }
    const { facts, values, project } = await this.look(rule, context);
    const { passed, trace: conditions } = evaluateConditions(rule.conditions, facts);
    if (dryRun) return { passed, conditions, run: null };

    const current = this.rows.find((item) => item.rule.id === id);
    if (!current) return { passed: false, conditions: [], run: null };
    if (context.trigger !== 'manual' && (this.stopped || this.pausedBy() !== null)) {
      return { passed: false, conditions: [], run: null };
    }

    const now = this.deps.clock.now();
    const run: AutomationRun = {
      id: crypto.randomUUID(),
      automationId: id,
      trigger: context.trigger,
      status: 'running',
      conditions,
      threadId: null,
      reason: null,
      output: null,
      startedAt: now,
      finishedAt: null,
    };
    if (!passed) return { passed, conditions, run: await this.skip(run, 'conditions') };

    const begun = await this.op<BeginRunResult>('beginRun', {
      run,
      policy: current.rule.concurrencyPolicy,
    });
    if (!this.rows.some((item) => item.rule.id === id)) {
      return { passed: false, conditions: [], run: null };
    }
    if (begun.decision === 'skip') {
      return { passed, conditions, run: await this.skip(run, 'still_running') };
    }
    if (begun.decision === 'queued') {
      for (const old of begun.replaced) {
        this.queued.delete(old.id);
        this.deps.onRun(old);
      }
      this.queued.set(run.id, context);
      const waiting: AutomationRun = { ...run, status: 'queued' };
      this.deps.onRun(waiting);
      return { passed, conditions, run: waiting };
    }
    for (const old of begun.cancel) this.live.get(old)?.abort.abort();
    await this.changed();
    if (this.stopped || !this.rows.some((item) => item.rule.id === id)) {
      await this.skip(run, this.stopped ? 'interrupted' : 'deleted');
      return { passed: false, conditions: [], run: null };
    }
    this.launch(current.rule, run, context, project, values);
    return { passed, conditions, run };
  }

  fireQuietly(id: string, context: TriggerContext): void {
    this.fire(id, context).catch((error: unknown) => {
      // A rule deleted a moment ago is not an error.
      if (error instanceof AppError) return;
      console.error(
        `automations: ${id} did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  private launch(
    rule: AutomationRule,
    begun: AutomationRun,
    context: TriggerContext,
    project: ProjectRecord | null,
    values: TemplateValues,
  ): void {
    let run = begun;
    let writes: Promise<unknown> = Promise.resolve();
    const update = (patch: Partial<AutomationRun>): void => {
      run = { ...run, ...patch };
      const next = run;
      writes = writes
        .then(() => this.op('putRun', next))
        .catch((error: unknown) => {
          console.error(
            `automations: run not saved: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      this.deps.onRun(next);
    };
    const abort = new AbortController();
    this.deps.onRun(run);
    const finish = async (result: ExecutionResult): Promise<void> => {
      update({ ...result, finishedAt: this.deps.clock.now() });
      await writes;
      this.live.delete(run.id);
      if (!this.stopped) await this.startQueued(rule.id);
    };
    const done = this.deps.executor
      .execute({
        name: rule.name,
        action: rule.action,
        origin: { automationId: rule.id, runId: run.id, depth: MAX_AUTOMATION_DEPTH },
        project,
        ...(context.threadId ? { activeThreadId: context.threadId } : {}),
        values,
        signal: abort.signal,
        onThread: (threadId) => update({ threadId }),
        onWaiting: (waiting) => update({ status: waiting ? 'waiting' : 'running' }),
      })
      .then(finish)
      .catch((error: unknown) => {
        this.live.delete(run.id);
        console.error(
          `automations: ${rule.id} did not finish: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    this.live.set(run.id, { abort, done });
  }

  private async startQueued(automationId: string): Promise<void> {
    if (this.stopped || this.pausedBy() !== null) return;
    const before = this.rows.find((item) => item.rule.id === automationId);
    if (!before?.rule.enabled) return;
    const run = await this.op<AutomationRun | null>('takeQueued', { automationId });
    if (!run) return;
    const context = this.queued.get(run.id) ?? { trigger: run.trigger };
    this.queued.delete(run.id);
    try {
      const current = this.rows.find((item) => item.rule.id === automationId);
      if (!current) return;
      if (this.stopped || this.pausedBy() !== null || !current.rule.enabled) {
        await this.skip(run, this.stopped ? 'interrupted' : 'paused');
        return;
      }
      const { values, project } = await this.look(current.rule, context);
      const after = this.rows.find((item) => item.rule.id === automationId);
      if (!after) return;
      if (this.stopped || this.pausedBy() !== null || !after.rule.enabled) {
        await this.skip(run, this.stopped ? 'interrupted' : 'paused');
        return;
      }
      await this.changed();
      this.launch(after.rule, run, context, project, values);
    } catch (error: unknown) {
      const failedRun: AutomationRun = {
        ...run,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
        finishedAt: this.deps.clock.now(),
      };
      await this.op('putRun', failedRun).catch(() => undefined);
      this.deps.onRun(failedRun);
    }
  }

  /** Leaves a running run alone: `takeQueued` only hands one out when none is running. */
  private async dropQueued(automationId: string): Promise<void> {
    if (this.queued.size === 0) return;
    for (const run of await this.listRuns(automationId, 100)) {
      if (run.status !== 'queued') continue;
      this.queued.delete(run.id);
      await this.skip(run, 'paused');
    }
  }

  private async skip(run: AutomationRun, reason: string): Promise<AutomationRun> {
    const skipped: AutomationRun = {
      ...run,
      status: 'skipped',
      reason,
      finishedAt: this.deps.clock.now(),
    };
    await this.op('putRun', skipped);
    this.deps.onRun(skipped);
    return skipped;
  }

  /** Gathers only what the rule asks about. */
  private async look(
    rule: AutomationRule,
    context: TriggerContext,
  ): Promise<{
    readonly facts: ConditionFacts;
    readonly values: TemplateValues;
    readonly project: ProjectRecord | null;
  }> {
    const { deps } = this;
    const { predicates } = rule.conditions;
    const { action } = rule;
    const text =
      action.type === 'prompt' ? action.prompt : action.type === 'shell' ? action.command : '';
    const wantsGit =
      action.type === 'script' ||
      usesGitValues(text) ||
      predicates.some(({ type }) => GIT_PREDICATES.has(type));
    const projectId = context.projectId ?? rule.projectId;
    const project = projectId ? await deps.project(projectId) : null;
    const [repository, quota, title] = await Promise.all([
      wantsGit && project ? deps.repository(project).catch(() => null) : null,
      predicates.some(({ type }) => type === 'min_quota_remaining_pct')
        ? deps.quotaRemainingPct()
        : () => null,
      context.threadId ? deps.threadTitle(context.threadId).catch(() => undefined) : undefined,
    ]);
    const now = deps.clock.now();
    const files = context.files ?? repository?.files;
    const harnessId =
      context.harnessId ?? (action.type === 'prompt' ? action.harnessId : undefined);
    const branch = repository?.branch;
    return {
      project,
      facts: {
        now,
        timezone:
          rule.trigger.kind === 'schedule'
            ? rule.trigger.timezone
            : Intl.DateTimeFormat().resolvedOptions().timeZone,
        activeTurns: deps.activeTurns(),
        quotaRemainingPct: quota,
        ...(project ? { projectId: project.projectId, projectName: project.name } : {}),
        ...(branch ? { branch } : {}),
        ...(repository ? { dirty: repository.files.length > 0 } : {}),
        ...(files ? { files } : {}),
        ...(harnessId ? { harnessId } : {}),
        ...(context.toolName ? { toolName: context.toolName } : {}),
      },
      values: {
        'trigger.type': context.trigger,
        timestamp: new Date(now).toISOString(),
        ...(project ? { 'project.name': project.name, 'project.path': project.rootPath } : {}),
        ...(branch ? { 'git.branch': branch } : {}),
        ...(repository?.headSha ? { 'git.headSha': repository.headSha } : {}),
        ...(context.threadId ? { 'session.id': context.threadId } : {}),
        ...(title ? { 'session.title': title } : {}),
      },
    };
  }

  private pausedBy(): AutomationList['pausedBy'] {
    return this.devPaused ? 'dev_instance' : this.userPaused ? 'user' : null;
  }

  private row(id: string): AutomationRow {
    const row = this.rows.find(({ rule }) => rule.id === id);
    if (!row) throw new AppError('not_found');
    return row;
  }

  private op<T = unknown>(method: string, input: unknown): Promise<T> {
    return this.deps.worker.automationOp<T>(method, input);
  }

  private async load(): Promise<void> {
    this.rows = await this.op<AutomationRow[]>('list', {});
  }

  private async reload(): Promise<void> {
    await this.load();
    this.deps.onChanged(this.list());
  }

  private async changed(): Promise<void> {
    await this.reload();
    if (this.pausedBy() === null) void this.runner.check();
  }
}
