import {
  type AutomationList,
  type AutomationOrigin,
  type AutomationRule,
  type AutomationRuleDraft,
  type AutomationRun,
  automationDraftOf,
  type ConditionTrace,
  MAX_AUTOMATION_DEPTH,
  MAX_AUTOMATIONS,
  type ProjectRecord,
} from '@usagii/shared';
import { AppError } from '../app/router';
import type { AutomationRow, BeginRunResult } from '../db/automation-store';
import type { AutomationExecutor } from './automation-executor';
import { type ConditionFacts, evaluateConditions, matchesTool } from './condition-evaluator';
import type { ExecutionResult } from './outcome';
import { AutomationScheduleRunner, planNext, type ScheduleClock } from './schedule-runner';
import { lookAround, type RepositoryState, type TriggerContext } from './surroundings';
import type { TemplateValues } from './template';

/** The rules as they are saved. The app channel adds names. */
export interface AutomationRules {
  readonly automations: AutomationRule[];
  readonly pausedBy: AutomationList['pausedBy'];
}

export interface AutomationServiceDeps {
  readonly worker: { automationOp<T>(method: string, input?: unknown): Promise<T> };
  readonly clock: ScheduleClock;
  readonly executor: Pick<AutomationExecutor, 'execute'>;
  readonly activeTurns: () => number;
  /** Lowest remaining percentage among readings already held. Must not ask a vendor. */
  readonly quotaRemainingPct: () => Promise<ConditionFacts['quotaRemainingPct']>;
  readonly project: (projectId: string) => Promise<ProjectRecord | null>;
  /** Writes the names behind ids into a rule that is about to be saved. */
  readonly snapshot: (rule: AutomationRuleDraft) => Promise<AutomationRuleDraft>;
  readonly repository: (project: ProjectRecord) => Promise<RepositoryState | null>;
  readonly threadTitle: (threadId: string) => Promise<string | undefined>;
  /** The user's own switch, kept between starts. */
  readonly paused: { get(): Promise<boolean>; set(paused: boolean): Promise<void> };
  /** A second copy of the app: starts paused, so a rule doesn't run twice. */
  readonly devInstance: boolean;
  onChanged(rules: AutomationRules): void;
  onRun(run: AutomationRun): void;
  /** After a run in a project, before anything else starts there. */
  onSettled?(project: ProjectRecord): Promise<void>;
}

export interface FireResult {
  readonly passed: boolean;
  readonly conditions: ConditionTrace[];
  readonly run: AutomationRun | null;
}

interface LiveRun {
  readonly abort: AbortController;
  readonly done: Promise<AutomationRun>;
  readonly projectId: string | null;
  readonly origin: AutomationOrigin;
  threadId?: string;
}

/** Shutdown doesn't wait longer than this for runs to stop. */
const STOP_WAIT_MS = 5_000;

const NOTHING: FireResult = { passed: false, conditions: [], run: null };

/**
 * @primitive AutomationService
 * @invariants
 * - The only writer of rules and runs. Rules are held in memory after `start`, and every change is announced.
 * - What an automation caused (`automated`, or a thread with an `AutomationOrigin`), and Git changes in a project
 *   where one is working, only meets guards: `blocking` commands, which start no chat.
 * - A guard always runs, next to others of its rule if need be, and refuses when it fails or takes too long.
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

  list(): AutomationRules {
    return { automations: this.rows.map(({ rule }) => rule), pausedBy: this.pausedBy() };
  }

  /** After the computer slept, timers can be late. */
  wake(): void {
    void this.runner.check();
  }

  async save(draft: AutomationRuleDraft, id?: string): Promise<AutomationRule> {
    const rule = await this.deps.snapshot(draft);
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
    return this.save({ ...automationDraftOf(this.row(id).rule), enabled }, id);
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

  /** Rules a trigger sets off. Cheap, because it is asked for every tool call. */
  matching(trigger: string, toolNames?: readonly string[]): AutomationRule[] {
    if (this.stopped || this.pausedBy() !== null) return [];
    return this.rows.flatMap(({ rule }) => {
      const on = rule.trigger;
      if (!rule.enabled || on.kind === 'schedule') return [];
      if (on.kind === 'event') return on.event === trigger ? [rule] : [];
      if (on.hook !== trigger) return [];
      return !on.toolMatcher || !toolNames || matchesTool(on.toolMatcher, toolNames) ? [rule] : [];
    });
  }

  /** Whether an automation works in this thread right now. */
  ownsThread(threadId: string): boolean {
    return this.originIn(threadId) !== null;
  }

  originIn(threadId: string): AutomationOrigin | null {
    return [...this.live.values()].find((run) => run.threadId === threadId)?.origin ?? null;
  }

  /** Runs a blocking rule to its end. The text says why it refuses; null lets the step go on. */
  async guard(id: string, context: TriggerContext): Promise<string | null> {
    const existing = this.rows.find(({ rule }) => rule.id === id);
    if (!existing) return null;
    const { name } = existing.rule;
    let started: { result: FireResult; done?: Promise<AutomationRun> };
    try {
      started = await this.fireWithHandle(id, context, false);
    } catch (error: unknown) {
      if (error instanceof AppError && error.code === 'not_found') return null;
      throw error;
    }
    const ended = await started.done;
    if (ended?.status !== 'failed') return null;
    return `The automation "${name}" refused this (${ended.reason ?? 'failed'}). ${ended.output ?? ''}`.trim();
  }

  /** Checks a rule's conditions and, unless `dryRun`, starts it. Returns as soon as it runs. */
  async fire(id: string, context: TriggerContext, dryRun = false): Promise<FireResult> {
    return (await this.fireWithHandle(id, context, dryRun)).result;
  }

  private async fireWithHandle(
    id: string,
    context: TriggerContext,
    dryRun: boolean,
  ): Promise<{ readonly result: FireResult; readonly done?: Promise<AutomationRun> }> {
    const { rule } = this.row(id);
    const guards = 'blocking' in rule.action && rule.action.blocking === true;
    const { projectScope } = rule.target;
    const elsewhere =
      rule.trigger.kind !== 'schedule' &&
      projectScope.type === 'pinned' &&
      context.trigger !== 'manual' &&
      // The app starts in no project, so the rule's own one is meant.
      !context.trigger.startsWith('app.') &&
      context.project?.projectId !== projectScope.projectId;
    if (elsewhere || (!guards && this.causedByAutomation(context))) return { result: NOTHING };
    if (context.trigger !== 'manual' && (this.pausedBy() !== null || this.stopped)) {
      return { result: NOTHING };
    }
    if (context.threadId && !guards) {
      const origin = await this.op<AutomationOrigin | null>('getOrigin', {
        threadId: context.threadId,
      });
      if (origin && origin.depth >= MAX_AUTOMATION_DEPTH) return { result: NOTHING };
    }
    const { facts, values, project } = await lookAround(this.deps, rule, context);
    const { passed, trace: conditions } = evaluateConditions(rule.conditions, facts);
    if (dryRun) return { result: { passed, conditions, run: null } };
    const current = this.rows.find((item) => item.rule.id === id);
    if (!current || (context.trigger !== 'manual' && (this.stopped || this.pausedBy() !== null))) {
      return { result: NOTHING };
    }
    const run: AutomationRun = {
      id: crypto.randomUUID(),
      automationId: id,
      trigger: context.trigger,
      status: 'running',
      conditions,
      threadId: null,
      reason: null,
      output: null,
      target: null,
      startedAt: this.deps.clock.now(),
      finishedAt: null,
    };
    if (projectScope.type === 'pinned' && !project) {
      return {
        result: { passed: false, conditions, run: await this.skip(run, 'project_not_found') },
      };
    }
    if (!passed) return { result: { passed, conditions, run: await this.skip(run, 'conditions') } };
    const begun = await this.op<BeginRunResult>('beginRun', {
      run,
      policy: guards ? 'always' : current.rule.concurrencyPolicy,
    });
    if (!this.rows.some((item) => item.rule.id === id)) return { result: NOTHING };
    if (begun.decision === 'skip') {
      return { result: { passed, conditions, run: await this.skip(run, 'still_running') } };
    }
    if (begun.decision === 'queued') {
      for (const old of begun.replaced) {
        this.queued.delete(old.id);
        this.deps.onRun(old);
      }
      this.queued.set(run.id, context);
      const waiting: AutomationRun = { ...run, status: 'queued' };
      this.deps.onRun(waiting);
      return { result: { passed, conditions, run: waiting } };
    }
    for (const old of begun.cancel) this.live.get(old)?.abort.abort();
    await this.changed();
    if (this.stopped || !this.rows.some((item) => item.rule.id === id)) {
      await this.skip(run, this.stopped ? 'interrupted' : 'deleted');
      return { result: NOTHING };
    }
    const done = this.launch(current.rule, run, context, project, values);
    return { result: { passed, conditions, run }, done };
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

  private causedByAutomation({ automated, trigger, project }: TriggerContext): boolean {
    if (automated) return true;
    return (
      trigger.startsWith('git.') &&
      project !== undefined &&
      [...this.live.values()].some(({ projectId }) => projectId === project.projectId)
    );
  }

  private launch(
    rule: AutomationRule,
    begun: AutomationRun,
    context: TriggerContext,
    project: ProjectRecord | null,
    values: TemplateValues,
  ): Promise<AutomationRun> {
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
    const origin = { automationId: rule.id, runId: run.id, depth: MAX_AUTOMATION_DEPTH };
    const live: Omit<LiveRun, 'done'> = { abort, origin, projectId: project?.projectId ?? null };
    this.deps.onRun(run);
    const finish = async (result: ExecutionResult): Promise<AutomationRun> => {
      update({ ...result, finishedAt: this.deps.clock.now() });
      await writes;
      if (project && !this.stopped) await this.deps.onSettled?.(project).catch(() => undefined);
      this.live.delete(run.id);
      if (!this.stopped) await this.startQueued(rule.id);
      return run;
    };
    const done = this.deps.executor
      .execute({
        name: rule.name,
        action: rule.action,
        target: rule.target,
        origin,
        project,
        ...(context.threadId ? { activeThreadId: context.threadId } : {}),
        values,
        signal: abort.signal,
        onThread: (threadId) => {
          live.threadId = threadId;
          update({ threadId });
        },
        onTarget: (target) => update({ target }),
        onWaiting: (waiting) => update({ status: waiting ? 'waiting' : 'running' }),
      })
      .then(finish)
      .catch(async (error: unknown) => {
        this.live.delete(run.id);
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`automations: ${rule.id} did not finish: ${reason}`);
        const failedRun: AutomationRun = {
          ...run,
          status: 'failed',
          reason,
          finishedAt: this.deps.clock.now(),
        };
        await this.op('putRun', failedRun).catch(() => undefined);
        this.deps.onRun(failedRun);
        return failedRun;
      });
    this.live.set(run.id, Object.assign(live, { done }));
    return done;
  }

  private async startQueued(automationId: string): Promise<void> {
    if (this.stopped || this.pausedBy() !== null) return;
    if (!this.rows.find((item) => item.rule.id === automationId)?.rule.enabled) return;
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
      const { values, project } = await lookAround(this.deps, current.rule, context);
      const after = this.rows.find((item) => item.rule.id === automationId);
      if (!after) return;
      if (this.stopped || this.pausedBy() !== null || !after.rule.enabled) {
        await this.skip(run, this.stopped ? 'interrupted' : 'paused');
        return;
      }
      await this.changed();
      void this.launch(after.rule, run, context, project, values);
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
